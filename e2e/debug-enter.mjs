import fs from "node:fs";
import os from "node:os";
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import net from "node:net";
import puppeteer from "puppeteer-core";
const root = path.resolve(process.cwd(), "..");
const PORT = "18094";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const portOpen = (p) => new Promise((res) => { const s = net.connect(p, "127.0.0.1"); s.on("connect", () => { s.destroy(); res(true); }); s.on("error", () => res(false)); });
execFileSync("go", ["build", "-o", "../bin/tilework-dbg.exe", "./cmd/tilework"], { cwd: path.join(root, "server"), stdio: "inherit" });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbg-"));
const srv = spawn(path.join(root, "bin", "tilework-dbg.exe"), [], {
  env: { ...process.env, TILEWORK_ENV: "dev", TILEWORK_ADDR: `127.0.0.1:${PORT}`, TILEWORK_DB: path.join(dir, "t.db"), TILEWORK_STATIC_DIR: path.join(root, "web", "dist"), TILEWORK_ALLOWED_ORIGINS: `127.0.0.1:${PORT}`, LIVEKIT_URL: "ws://127.0.0.1:7880", LIVEKIT_API_KEY: "devkey", LIVEKIT_API_SECRET: "secret" },
  stdio: ["ignore", "ignore", "ignore"],
});
for (let i = 0; i < 50 && !(await portOpen(Number(PORT))); i++) await sleep(100);
const APP = `http://127.0.0.1:${PORT}`;
const browser = await puppeteer.launch({ executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", headless: true, args: ["--no-sandbox", "--enable-unsafe-swiftshader"] });
const ctx = await browser.createBrowserContext();
const page = await ctx.newPage();
const netlog = [];
page.on("response", (r) => { const u = r.url(); if (u.includes("/api/join") || u.includes("/ws") || u.includes("/api/auth/register")) netlog.push(r.status() + " " + r.request().method() + " " + u.replace(APP, "")); });
page.on("requestfailed", (r) => { if (r.url().includes("/ws")) console.log("  [ws-failed]", r.failure()?.errorText); });

const waitH1 = async (text, ms = 15000) => { for (let i = 0; i < ms / 300; i++) { if ((await page.evaluate(() => document.querySelector("h1")?.textContent)) === text) return true; await sleep(300); } console.log("  TIMEOUT h1! current:", await page.evaluate(() => document.querySelector("h1")?.textContent)); return false; };
const clickBtn = async (text) => page.evaluate((tx) => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent.trim() === tx); b?.click(); return !!b; }, text);

await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
await page.waitForSelector(".join-card", { timeout: 10000 });
await page.evaluate(() => [...document.querySelectorAll("button.link")].find((b) => b.textContent.trim() === "Sign in")?.click());
await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.trim() === "Create account")?.click());
await page.type('input[type="email"]', "dbg@example.com");
await page.type('input[type="password"]', "longenough-1");
await page.click("button.primary");
if (!(await waitH1("Your recovery codes"))) process.exit(1);
await page.click("button.primary");
if (!(await waitH1("Welcome to Your Virtual Office"))) process.exit(1);
await page.type('input[maxlength="60"]', "Debug Org");
await clickBtn("Create organization");
if (!(await waitH1("Your organization is ready"))) process.exit(1);
await clickBtn("Continue to organization setup");
if (!(await waitH1("Your organization is ready!"))) process.exit(1);
await page.type('input[maxlength="60"]', "Debug Team");
await clickBtn("Create team");
if (!(await waitH1("Your team is ready!"))) process.exit(1);
await page.type('input[maxlength="60"]', "Debug Office");
await clickBtn("Create workspace");
if (!(await waitH1("Your organization is ready!"))) console.log("  note: wizard end state h1:", await page.evaluate(() => document.querySelector("h1")?.textContent));
// dashboard: enter the office
const entered = await clickBtn("Enter the office");
console.log("enter clicked:", entered);
for (let i = 0; i < 25; i++) {
  await sleep(400);
  const st = await page.evaluate(() => { const w = window.__tilework; return w ? JSON.stringify({ phase: w.state.phase, office: w.state.office, conn: w.state.conn, role: w.state.role }) : "no-store"; });
  if (st.includes('"open"') || st.includes("no-store")) { console.log("  final state:", st); break; }
  if (i === 24) console.log("  final state:", st);
}
// ---- replicate auth.mjs: second session (logout -> login -> dashboard -> enter) ----
netlog.length = 0;
await page.evaluate(() => fetch("/api/auth/logout", { method: "POST" }));
await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
await page.waitForSelector(".join-card", { timeout: 10000 });
await page.evaluate(() => [...document.querySelectorAll("button.link")].find((b) => b.textContent.trim() === "Sign in")?.click());
await page.type('input[type="email"]', "dbg@example.com");
await page.type('input[type="password"]', "longenough-1");
await page.click("button.primary");
let ok2 = false; for (let i = 0; i < 30; i++) { await sleep(400); if (await page.evaluate(() => document.querySelector(".org-page") !== null)) { ok2 = true; break; } }
console.log("second-session dashboard:", ok2);
const clicked2 = await clickBtn("Enter the office");
console.log("enter clicked (2nd):", clicked2);
for (let i = 0; i < 25; i++) {
  await sleep(400);
  const st = await page.evaluate(() => { const w = window.__tilework; return w ? JSON.stringify({ phase: w.state.phase, office: w.state.office, conn: w.state.conn }) : "no-store"; });
  if (st.includes(String.fromCharCode(34)+"open"+String.fromCharCode(34))) { console.log("  2nd final state:", st); break; }
  if (i === 24) console.log("  2nd final state:", st);
}
const me2 = await page.evaluate(() => fetch("/api/me").then((r) => r.json()));
console.log("2nd me:", JSON.stringify({ inOffice: me2.inOffice, activeOrg: me2.activeOrg?.slug }));
console.log("2nd net:", netlog.join(" | "));
const me = await page.evaluate(() => fetch("/api/me").then((r) => r.json()));
console.log("me:", JSON.stringify({ inOffice: me.inOffice, activeOrg: me.activeOrg?.slug, role: me.role }));
console.log("net:", netlog.join(" | "));
await browser.close(); srv.kill(); process.exit(0);
