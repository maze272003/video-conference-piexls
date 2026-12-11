// Self-contained acceptance runner: fresh SQLite DB, production-style static serving,
// real Chrome (fake camera/mic) and a real LiveKit server. Usage: node run.mjs [scenario ...]
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// TILEWORK_EXTERNAL_URL=http://127.0.0.1:8080 runs the scenarios against an already running stack (for example
// the Docker Compose one). Scenarios that restart the server or spawn the local binary are skipped there.
const EXTERNAL = process.env.TILEWORK_EXTERNAL_URL ?? "";
const PORT = process.env.TILEWORK_TEST_PORT ?? "18080";
// The runner's SFU gets a configurable port: on a shared machine something else may own
// the dev LiveKit ports (7880 HTTP, 7881 ICE/TCP, 7882 ICE/UDP — for example a
// Docker-mapped stack), and the suite must not fight it for ports or reconcile against
// a foreign SFU. LIVEKIT_PORT=17880 moves the whole set to 17880-17882.
const LK_PORT = Number(process.env.LIVEKIT_PORT || 7880);
process.env.TILEWORK_APP = process.env.TILEWORK_API = EXTERNAL || `http://127.0.0.1:${PORT}`;
// The e2e binary gets its own name on Windows: bin/tilework.exe may be running (and locked
// by the OS) while the suite rebuilds, for example the stack started by scripts/dev.sh.
const exe = path.join(root, "bin", "tilework" + (process.platform === "win32" ? "-e2e.exe" : ""));
process.env.TILEWORK_LK_HTTP ??= `http://127.0.0.1:${LK_PORT}`;

// media-smoke is not in the default list: it needs TILEWORK_FAKE_SFU=1 (its own server mode,
// "TILEWORK_FAKE_SFU=1 node run.mjs media-smoke"); in the default suite the server hands out
// the real LiveKit URL and its "clearly fake" checks would always fail.
const all = ["auth", "signout", "layout", "sidebar", "media-opt", "onboarding", "membership-sync", "invitation-navigation", "failure-recovery", "responsive", "responsive-mobile", "map-camera", "platform-ops", "presence-directory", "room-permissions", "join-requests-notifications", "proximity", "consent", "rooms", "meeting-layer", "access", "editor", "social", "admin", "a11y", "security", "resilience", "features", "spotlight", "movement", "presence", "offices", "quick-wins", "idle"];
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : EXTERNAL ? ["proximity", "consent", "rooms"] : all;

const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portOpen = (p) => new Promise((res) => { const s = net.connect(p, "127.0.0.1"); s.on("connect", () => { s.destroy(); res(true); }); s.on("error", () => res(false)); });

if (!process.env.SKIP_BUILD && !EXTERNAL) {
  console.log("# building web + server");
  // Windows: pnpm is a .cmd shim, which Node cannot execute without a shell.
  execFileSync("pnpm", ["build"], { cwd: path.join(root, "web"), stdio: "inherit", shell: process.platform === "win32" });
  execFileSync("go", ["build", "-o", exe, "./cmd/tilework"], { cwd: path.join(root, "server"), stdio: "inherit" });
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tilework-e2e-"));
console.log("# harness dir", dir);

if (!EXTERNAL && !(await portOpen(LK_PORT))) {
  // LiveKit reads the whole port set (HTTP, ICE/TCP, ICE/UDP) from this config file so
  // they all follow LIVEKIT_PORT; --dev would pin the ICE ports to 7881/7882 and collide
  // with whatever owns them. The keys match LIVEKIT_API_KEY/SECRET below. Keep its
  // output: the SFU log records who joined and who removed a participant — the
  // evidence when a media check misbehaves (was it the app server's reconciler or
  // LiveKit dropping a participant whose peer connection died?)
  const lkConfig = path.join(dir, "livekit.yaml");
  fs.writeFileSync(lkConfig, `port: ${LK_PORT}\nrtc:\n  tcp_port: ${LK_PORT + 1}\n  udp_port:\n    start: ${LK_PORT + 2}\n    end: ${LK_PORT + 2}\nkeys:\n  devkey: secret\nlogging:\n  level: debug\n`);
  console.log(`# starting livekit-server on ${LK_PORT}-${LK_PORT + 2} (config ${lkConfig})`);
  const lk = spawn("livekit-server", ["--config", lkConfig, "--bind", "127.0.0.1"], { stdio: ["ignore", fs.openSync(path.join(dir, "livekit.log"), "a"), fs.openSync(path.join(dir, "livekit.log"), "a")] });
  // media scenarios need the SFU; scenarios that do not (auth, admin) still run without it
  lk.on("error", (e) => console.log("# livekit-server unavailable (" + e.code + "): media scenarios will fail"));
  children.push(lk);
  for (let i = 0; i < 50 && !(await portOpen(LK_PORT)); i++) await sleep(200);
}
const ctx = { dir, exe, server: null, async startServer() {
  const child = spawn(exe, [], {
    env: { ...process.env, TILEWORK_ENV: "dev", TILEWORK_VERSION: "e2e", TILEWORK_ADDR: `127.0.0.1:${PORT}`, TILEWORK_DB: path.join(dir, "e2e.db"), TILEWORK_STATIC_DIR: path.join(root, "web/dist"),
      TILEWORK_ALLOWED_ORIGINS: `127.0.0.1:${PORT}`, LIVEKIT_URL: `ws://127.0.0.1:${LK_PORT}`, LIVEKIT_API_KEY: "devkey", LIVEKIT_API_SECRET: "secret",
      TILEWORK_JOIN_RATE: "5000", TILEWORK_AUTH_RATE: "5000", // journey tests, not limiter enforcement: 33 scenarios hammer auth from one IP
      // (exactly why TILEWORK_JOIN_RATE exists). Limiter semantics are unit/handler-tested.
      TILEWORK_FAKE_SFU: process.env.TILEWORK_FAKE_SFU ?? "0",
      TILEWORK_PLATFORM_ADMINS: process.env.TILEWORK_PLATFORM_ADMINS ?? "ops@tilework.test", TILEWORK_MEDIA_TOKEN_TTL_SECONDS: process.env.TILEWORK_MEDIA_TOKEN_TTL_SECONDS ?? "20", TILEWORK_MEDIA_RECONCILE_SECONDS: process.env.TILEWORK_MEDIA_RECONCILE_SECONDS ?? "3", TILEWORK_STDIN_STOP: "1" },
    // stdin must be a pipe: on Windows the graceful stop is "close stdin" (see stopServer)
    stdio: ["pipe", fs.openSync(path.join(dir, "server.log"), "a"), fs.openSync(path.join(dir, "server.log"), "a")],
  });
  ctx.server = child;
  for (let i = 0; i < 50 && !(await portOpen(Number(PORT))); i++) await sleep(100);
}, async stopServer() {
  if (!ctx.server) return;
  const c = ctx.server; ctx.server = null;
  // An exit event that fired before this listener is lost forever: a child that already
  // died (port fight, spawn failure with SKIP_BUILD, a mid-suite panic) would hang this
  // await forever, and the LiveKit child below only dies after it — the exact
  // environmental poison that killed the first full run. Resolve at once for a dead
  // child, and force-kill one that ignores the graceful stop.
  const done = new Promise((r) => { c.once("exit", r); if (c.exitCode !== null || c.signalCode) r(0); });
  // Windows has no deliverable signals: Node's kill("SIGTERM") is a hard terminate there,
  // so the server's graceful final flush (debounced whiteboards/notes) never ran and a
  // restart lost the last seconds of board content. The server shuts down gracefully when
  // its stdin closes (TILEWORK_STDIN_STOP=1) — the same path a Unix SIGTERM takes. Unix
  // keeps the real signal.
  if (process.platform === "win32") c.stdin.end(); else c.kill("SIGTERM");
  const force = setTimeout(() => { try { c.kill("SIGKILL"); } catch {} }, 15000);
  await done;
  clearTimeout(force);
} };
if (!EXTERNAL) await ctx.startServer();
console.log("# server logs:", path.join(dir, "server.log"));
console.log("# livekit log:", path.join(dir, "livekit.log"));

// One hung scenario must fail its own gate instead of hanging the whole suite (a shell
// timeout then kills the run with no summary at all). Default 5 min: generous for slow
// software-rendered CI browsers, short enough to fail loudly.
const SCENARIO_TIMEOUT = Number(process.env.TILEWORK_SCENARIO_TIMEOUT ?? 300000);
const withTimeout = (p, name) => {
  let timer;
  const timedOut = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`scenario ${name} exceeded ${Math.round(SCENARIO_TIMEOUT / 1000)}s (TILEWORK_SCENARIO_TIMEOUT is ms)`)), SCENARIO_TIMEOUT);
    timer.unref?.();
  });
  return Promise.race([p, timedOut]).finally(() => clearTimeout(timer));
};

let ok = true;
const failed = [];
try {
  // Bootstrap the office admin (the first member of an office becomes admin).
  const r = await fetch(process.env.TILEWORK_API + "/api/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Admin", avatar: { sk: 2, hs: 2, hc: 0, sh: 6, pa: 0 } }) });
  const cookie = r.headers.get("set-cookie").split(";")[0].split("=")[1];
  ctx.adminCookie = cookie;
  ctx.adminId = (await r.json()).id;
} catch (e) {
  console.error("bootstrap failed — no scenario can run:", e);
  ok = false;
}
for (const name of wanted) {
  console.log(`\n== ${name} ==`);
  const t0 = Date.now();
  try {
    const mod = await import(`./scenarios/${name}.mjs`);
    const passed = await withTimeout(mod.run(ctx), name);
    if (!passed) failed.push(name);
    ok = ok && passed;
  } catch (e) {
    console.error(`scenario ${name} threw:`, e);
    failed.push(`${name} (threw: ${String(e?.message ?? e).slice(0, 160)})`);
    ok = false;
  }
  console.log(`   ${name}: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}
if (failed.length) console.log("\nFAILED SCENARIOS:\n  " + failed.join("\n  "));
await ctx.stopServer();
for (const c of children) c.kill("SIGTERM");
console.log(ok ? "\nALL SCENARIOS PASSED" : "\nSOME CHECKS FAILED");
process.exit(ok ? 0 : 1);
