import fs from "node:fs";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import net from "node:net";
const root = path.resolve(process.cwd(), "..");
const PORT = "18096";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portOpen = (p) => new Promise((res) => { const s = net.connect(p, "127.0.0.1"); s.on("connect", () => { s.destroy(); res(true); }); s.on("error", () => res(false)); });
execFileSync("go", ["build", "-o", "../bin/tilework-dbg.exe", "./cmd/tilework"], { cwd: path.join(root, "server"), stdio: "inherit" });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbg-"));
const log = fs.createWriteStream(path.join(dir, "srv.log"));
const srv = spawn(path.join(root, "bin", "tilework-dbg.exe"), [], {
  env: { ...process.env, TILEWORK_ENV: "dev", TILEWORK_ADDR: `127.0.0.1:${PORT}`, TILEWORK_DB: path.join(dir, "t.db"), TILEWORK_ALLOWED_ORIGINS: `127.0.0.1:${PORT}`, LIVEKIT_URL: "ws://127.0.0.1:7880", LIVEKIT_API_KEY: "devkey", LIVEKIT_API_SECRET: "secret" },
  stdio: ["ignore", "pipe", "pipe"],
});
srv.stdout.pipe(log); srv.stderr.pipe(log);
for (let i = 0; i < 50 && !(await portOpen(Number(PORT))); i++) await sleep(100);
const API = `http://127.0.0.1:${PORT}`;
const reg = await fetch(API + "/api/auth/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "o@example.com", password: "longenough-1", name: "O" }) });
const cookie = reg.headers.get("set-cookie").split(";")[0].split("=")[1];
const H = { "Content-Type": "application/json", Cookie: "tilework_session=" + cookie };
const org = await (await fetch(API + "/api/orgs", { method: "POST", headers: H, body: JSON.stringify({ name: "Beta" }) })).json();
await fetch(API + "/api/orgs/" + org.slug + "/workspaces", { method: "POST", headers: H, body: JSON.stringify({ name: "Frontend Office", access: "org" }) });
await fetch(API + "/api/orgs/" + org.slug + "/workspaces", { headers: { Cookie: "tilework_session=" + cookie } });
await sleep(400);
srv.kill();
setTimeout(() => { process.exit(0); }, 200);
