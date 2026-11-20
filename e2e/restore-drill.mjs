// Phase 10 restore drill: prove a `tilework -backup` file is a complete, bootable
// database — create an org, back it up, restore into a fresh location, boot the binary
// against the restored file, and verify the org answers over HTTP.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const exe = path.join(root, "bin", "tilework.exe");
execFileSync("go", ["build", "-o", exe, "./cmd/tilework"], { cwd: path.join(root, "server"), stdio: "inherit" });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p10-"));
const PORT = 18099;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const open = (p) => new Promise((res) => { const s = net.connect(p, "127.0.0.1"); s.on("connect", () => { s.destroy(); res(true); }); s.on("error", () => res(false)); });

const boot = async (db, label) => {
  const srv = spawn(exe, [], {
    env: { ...process.env, TILEWORK_ENV: "dev", TILEWORK_ADDR: `127.0.0.1:${PORT}`, TILEWORK_DB: db, TILEWORK_ALLOWED_ORIGINS: `127.0.0.1:${PORT}`, LIVEKIT_URL: "ws://127.0.0.1:7880", LIVEKIT_API_KEY: "devkey", LIVEKIT_API_SECRET: "secret" },
    stdio: ["ignore", "ignore", "ignore"],
  });
  for (let i = 0; i < 50 && !(await open(PORT)); i++) await sleep(100);
  if (!(await open(PORT))) throw new Error(`${label}: server never came up`);
  return srv;
};

const t0 = Date.now();
const srv1 = await boot(path.join(dir, "live.db"), "primary");

// create an org with a known slug
const jar = [];
const reg = await fetch(`http://127.0.0.1:${PORT}/api/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "drill@example.com", password: "longenough-1", name: "Drill" }) });
jar.push(reg.headers.get("set-cookie").split(";")[0]);
const org = await (await fetch(`http://127.0.0.1:${PORT}/api/orgs`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: jar[0] }, body: JSON.stringify({ name: "Drill Org" }) })).json();
if (!org.slug) throw new Error("org creation failed: " + JSON.stringify(org));
console.log("primary org:", org.slug, "users:", org.members ?? "-");

// online backup while the server runs
const backupPath = path.join(dir, "backup.db");
execFileSync(exe, ["-backup", backupPath], { env: { ...process.env, TILEWORK_DB: path.join(dir, "live.db") } });
srv1.kill();
const backupBytes = fs.statSync(backupPath).size;

// restore = point the binary at the backup file; boot and verify
const tRestore = Date.now();
const srv2 = await boot(backupPath, "restored");
const health = await (await fetch(`http://127.0.0.1:${PORT}/healthz`)).text();
const info = await (await fetch(`http://127.0.0.1:${PORT}/api/orgs/${org.slug}/join-info`)).json();
const me = await (await fetch(`http://127.0.0.1:${PORT}/api/me`, { headers: { Cookie: jar[0] } })).json();
srv2.kill();

const verdict = health === "ok" && info.slug === org.slug && Array.isArray(me.orgs) && me.orgs.some((o) => o.slug === org.slug);
console.log("RESTORE DRILL:", verdict ? "PASS" : "FAIL",
  "| backup bytes:", backupBytes,
  "| org visible after restore:", info.slug === org.slug,
  "| member session data survived:", verdict,
  "| restore+boot ms:", Date.now() - tRestore,
  "| total drill ms:", Date.now() - t0);
process.exit(verdict ? 0 : 1);
