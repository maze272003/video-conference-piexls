#!/usr/bin/env node
// Local development stack: LiveKit (dev mode) + Go server + Vite.
// Cross-platform one-command replacement for scripts/dev.sh (npm run dev).
// NOT for production: uses the well-known LiveKit dev key pair.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, createWriteStream } from "node:fs";
import process from "node:process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const run = join(root, ".run");
const binDir = join(root, "bin");
mkdirSync(run, { recursive: true });
mkdirSync(binDir, { recursive: true });
mkdirSync(join(root, "server", "data"), { recursive: true });

const log = (...a) => console.log("[dev]", ...a);
const isWin = process.platform === "win32";

function run0(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: isWin, ...opts });
  if (r.status !== 0) {
    console.error(`[dev] command failed: ${cmd} ${args.join(" ")}`);
    process.exit(1);
  }
  return r;
}

function which(name) {
  const r = spawnSync(isWin ? "where" : "which", [name], { shell: isWin, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim().split(/\r?\n/)[0] : null;
}

// ---------------------------------------------------------------- livekit
async function ensureLivekit() {
  const found = which("livekit-server");
  if (found) return found;
  const local = join(run, "livekit", isWin ? "livekit-server.exe" : "livekit-server");
  if (existsSync(local)) return local;

  const os = isWin ? "windows" : "linux";
  const cpu = process.arch === "arm64" ? "arm64" : "amd64";
  log(`livekit-server not found; downloading latest release for ${os}/${cpu}...`);
  const rel = await fetch("https://api.github.com/repos/livekit/livekit/releases/latest").then((r) => r.json());
  const asset = rel.assets.find((a) => a.name.includes(`${os}_${cpu}`));
  if (!asset) throw new Error(`no LiveKit ${os}/${cpu} asset in ${rel.tag_name}`);

  const dest = join(run, "livekit");
  mkdirSync(dest, { recursive: true });
  const archive = join(dest, asset.name);
  await writeFile(archive, Buffer.from(await (await fetch(asset.browser_download_url)).arrayBuffer()));
  if (asset.name.endsWith(".zip")) {
    spawnSync("powershell", ["-NoProfile", "-Command", `Expand-Archive -Force '${archive}' '${dest}'`], { stdio: "inherit" });
  } else {
    spawnSync("tar", ["-xzf", archive, "-C", dest], { stdio: "inherit" });
  }
  if (!existsSync(local)) throw new Error(`downloaded archive did not contain ${local}`);
  log(`livekit ${rel.tag_name} installed at ${local}`);
  return local;
}

// ---------------------------------------------------------------- pnpm
// The web workspace uses pnpm. Windows: pnpm's shim is broken when installed
// via npx, so prefer corepack (bundled with Node), then a global install.
function pnpmCmd() {
  if (which("pnpm")) return { cmd: "pnpm", args: [] };
  if (which("corepack")) return { cmd: "corepack", args: ["pnpm"] };
  log("pnpm/corepack not found; falling back to npx -y pnpm");
  return { cmd: "npx", args: ["-y", "pnpm"] };
}

// ---------------------------------------------------------------- children
const children = [];
function start(name, cmd, args, { env = {}, cwd } = {}) {
  // With shell:true on Windows, quote executables whose path contains spaces
  // (e.g. node from "C:\Program Files"), or cmd.exe splits them.
  const exe = isWin && /\s/.test(cmd) ? `"${cmd}"` : cmd;
  const file = join(run, `${name}.log`);
  const out = createWriteStream(file, { flags: "w" });
  const p = spawn(exe, args, {
    cwd: cwd ?? root,
    shell: isWin,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const tag = (buf) =>
    buf.toString().split(/\r?\n/).filter(Boolean).map((l) => `[${name}] ${l}\n`);
  p.stdout.on("data", (b) => { process.stdout.write(tag(b).join("")); out.write(b); });
  p.stderr.on("data", (b) => { process.stderr.write(tag(b).join("")); out.write(b); });
  p.on("exit", (code) => log(`${name} exited with code ${code}`));
  children.push(p);
  return p;
}

function killAll() {
  for (const p of children) {
    if (p.exitCode !== null) continue;
    if (isWin) spawnSync("taskkill", ["/pid", String(p.pid), "/T", "/F"]);
    else p.kill("SIGTERM");
  }
}
process.on("SIGINT", () => { log("shutting down"); killAll(); process.exit(0); });
process.on("SIGTERM", () => { killAll(); process.exit(0); });

// ---------------------------------------------------------------- main
const livekit = await ensureLivekit();
run0("go", ["build", "-o", isWin ? join(binDir, "tilework.exe") : join(binDir, "tilework"), "./cmd/tilework"], {
  cwd: join(root, "server"),
});

const pnpm = pnpmCmd();
if (!existsSync(join(root, "web", "node_modules"))) {
  log("installing web dependencies...");
  run0(pnpm.cmd, [...pnpm.args, "install"], { cwd: join(root, "web") });
}

start("livekit", livekit, ["--dev", "--bind", "127.0.0.1"]);
start("server", isWin ? join(binDir, "tilework.exe") : join(binDir, "tilework"), [], {
  env: {
    TILEWORK_ENV: "dev",
    TILEWORK_ADDR: "127.0.0.1:8080",
    TILEWORK_DB: process.env.TILEWORK_DB || join("server", "data", "dev.db"),
    TILEWORK_ALLOWED_ORIGINS: "localhost:*,127.0.0.1:*",
    LIVEKIT_URL: "ws://127.0.0.1:7880",
    LIVEKIT_API_KEY: "devkey",
    LIVEKIT_API_SECRET: "secret",
  },
});
// Run vite through node directly: avoids broken .bin shims on Windows.
start("vite", process.execPath, [join("node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1"], {
  cwd: join(root, "web"),
});

console.log(`
Tilework dev stack:
  app      http://127.0.0.1:5173
  server   http://127.0.0.1:8080  (metrics: /metrics)
  livekit  ws://127.0.0.1:7880
logs in .run/. Ctrl-C to stop.`);
