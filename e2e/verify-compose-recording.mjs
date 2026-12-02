// One-off verification: meeting recording against an already running Docker Compose
// stack (real LiveKit + real egress, no fake SFU). Modeled on scenarios/recording.mjs
// but start/stop go through the real dialog controls. Not part of the default suite.
//   TILEWORK_APP=http://127.0.0.1:8080 TILEWORK_API=http://127.0.0.1:8080 TILEWORK_SHARED_OFFICE=1 node verify-compose-recording.mjs
import { check, summary, resetChecks, launch, waitFor, walkTo, sleep, API, APP } from "./lib.mjs";

const H = (cookie, extra = {}) => ({ "Content-Type": "application/json", Cookie: "tilework_session=" + cookie, ...extra });
const clickText = (page, sel, text) => page.evaluate((sel, text) => {
  const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(text) || x.getAttribute("aria-label")?.includes(text));
  b?.click();
  return !!b;
}, sel, text);
const typeIn = async (page, sel, text) => { await page.waitForSelector(sel, { timeout: 15000 }); await page.type(sel, text); };

async function register(browser, email) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".join-card", { timeout: 10000 });
  await clickText(page, "button.link", "Sign in");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent.startsWith("Sign in")), { what: "account screen" });
  for (let i = 0; i < 6; i++) {
    const ready = await page.evaluate(() => document.querySelector('[role=tab][aria-selected=true]')?.textContent.trim() === "Create account");
    if (ready) break;
    await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.trim() === "Create account")?.click());
    await new Promise((r) => setTimeout(r, 400));
  }
  await typeIn(page, 'input[type="email"]', email);
  await typeIn(page, 'input[type="password"]', "longenough-1");
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelectorAll(".recovery-codes li").length > 0), { timeout: 15000, what: "recovery codes" });
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Welcome to Your Virtual Office"), { timeout: 20000, what: "wizard" });
  const cookie = (await page.cookies()).find((c) => c.name === "tilework_session")?.value ?? "";
  return { ctx, page, cookie };
}

async function skipWizard(page, name) {
  await typeIn(page, 'input[maxlength="60"]', name);
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => [...document.querySelectorAll("h1")].some((h) => h.textContent.includes("organization is ready"))), { timeout: 15000, what: "org step" });
  for (let i = 0; i < 3; i++) {
    const clicked = await clickText(page, "button", "Continue to organization setup");
    if (clicked) break;
    await new Promise((r) => setTimeout(r, 400));
  }
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent.includes("organization is ready!")), { timeout: 10000, what: "step 3" });
  await typeIn(page, 'input[maxlength="60"]', "Core Team");
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent.includes("team is ready")), { timeout: 10000, what: "team step" });
  await clickText(page, "button", "Skip for now");
  await waitFor(() => page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
}

export async function run() {
  resetChecks();
  const browser = await launch([], { waitEmpty: false });
  try {
    const stamp = Date.now() % 100000;
    const owner = await register(browser, "compose-rec-" + stamp + "@example.com");
    await skipWizard(owner.page, "Compose Rec " + stamp);
    const me = await owner.page.evaluate(() => fetch("/api/me").then((r) => r.json()));
    const org = me.activeOrg.slug;
    const ws = await fetch(API + "/api/orgs/" + org + "/workspaces", { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ name: "Main Office", access: "org" }) }).then((r) => r.json());
    check("workspace created", !!ws.slug, JSON.stringify(ws).slice(0, 120));

    const base = `/api/orgs/${org}/workspaces/${ws.slug}/rooms/aurora`;

    // enter + walk into the Aurora room so the room group (live meeting) forms
    const ent = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/enter`, { method: "POST", headers: H(owner.cookie) });
    if (ent.status !== 200) throw new Error("enter workspace: " + ent.status);
    await owner.page.goto(APP + "/", { waitUntil: "domcontentloaded" });
    await waitFor(() => owner.page.evaluate(() => window.__tilework?.state?.phase === "play"), { timeout: 25000, what: "office enter" });
    await owner.page.evaluate(() => window.__tilework.session.setConsent(true));
    await walkTo(owner, 47 * 16 + 8, 3 * 16 + 8);
    await waitFor(() => owner.page.evaluate(() => window.__tilework?.state?.conv?.kind === "r"), { timeout: 25000, what: "room group" });
    check("owner is in the Aurora room group", true);

    // open the recordings dialog and start through the real control
    const opened = await clickText(owner.page, "button.chip", "Recordings for");
    check("the recordings dialog opens from the dock", opened);
    await waitFor(() => owner.page.evaluate(() => document.querySelector('[role=dialog]')?.getAttribute("aria-label")?.includes("Recordings") ?? false), { what: "dialog" });
    let clicked = await clickText(owner.page, "button.primary", "Start recording");
    check("Start recording clicked in the dialog", clicked);
    await waitFor(() => owner.page.evaluate(() => !!window.__tilework?.state?.rec), { timeout: 30000, what: "rec state" });
    const recState = await owner.page.evaluate(() => ({ rec: window.__tilework.state.rec, pill: !!document.querySelector(".rec-pill") }));
    const rec = recState.rec;
    check("the recording is running and the indicator renders", rec?.id > 0 && recState.pill, JSON.stringify(recState));
    const dialogError = await owner.page.evaluate(() => document.querySelector(".rec-actions")?.parentElement?.querySelector(".error")?.textContent ?? "");
    check("no error surfaced in the dialog", dialogError === "", JSON.stringify(dialogError));

    // record ~20 s of real (fake-device) audio: a stop that lands before the egress
    // pipeline is ready aborts the egress with 412 and no file — real meetings last
    await sleep(20000);

    // stop through the dialog
    await clickText(owner.page, "button.primary", "Stop");
    await new Promise((r) => setTimeout(r, 800));
    console.log("# after stop click:", JSON.stringify(await owner.page.evaluate(() => ({
      rec: window.__tilework?.state?.rec ?? null,
      dialogError: document.querySelector('[role=dialog] .error')?.textContent ?? "",
      stopButton: document.querySelector('[role=dialog] .rec-actions button.primary')?.textContent ?? "",
    }))));
    await waitFor(() => owner.page.evaluate(() => !window.__tilework?.state?.rec), { timeout: 20000, what: "rec state cleared" });
    let row = null;
    await waitFor(async () => {
      const j = await fetch(API + base + "/recordings", { headers: H(owner.cookie) }).then((r) => r.json());
      row = (j.recordings ?? []).find((x) => x.id === rec.id);
      return row?.status === "completed";
    }, { timeout: 90000, every: 2000, what: "real egress finalizes the recording" });
    check("the recording finalizes as completed with a file", row?.sizeBytes > 0, JSON.stringify(row));
    const media = await owner.page.evaluate(async (u) => {
      const r = await fetch(u);
      const range = await fetch(u, { headers: { Range: "bytes=0-3" } });
      return { code: r.status, type: r.headers.get("content-type") ?? "", len: (await r.arrayBuffer()).byteLength, partial: range.status };
    }, API + `${base}/recordings/${rec.id}/media`);
    check("playback streams the MP4 with Range support", media.code === 200 && media.type === "audio/mp4" && media.len > 0 && media.partial === 206, JSON.stringify(media));
    return summary();
  } finally {
    await browser.close();
  }
}

run().then((ok) => process.exit(ok ? 0 : 1)).catch((e) => { console.error("ERROR", e.message); process.exit(2); });
