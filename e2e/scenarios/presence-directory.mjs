// Phase 8: organization presence + room directory, end-to-end. The owner creates a
// workspace + room, enters it; the second member sees the owner Online-now with the
// workspace name, and the room directory shows live occupancy; a foreign org sees 404.
import { check, summary, resetChecks, launch, waitFor, API, APP } from "../lib.mjs";

const H = (cookie) => ({ "Content-Type": "application/json", Cookie: "tilework_session=" + cookie });
const clickText = (page, sel, text) => page.evaluate((sel, text) => {
  const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(text));
  b?.click();
  return !!b;
}, sel, text);
const typeIn = async (page, sel, text) => { await page.waitForSelector(sel, { timeout: 15000 }); await page.type(sel, text); };
const openRegisterForm = async (page) => {
  for (let i = 0; i < 6; i++) {
    const ready = await page.evaluate(() => document.querySelector('[role=tab][aria-selected=true]')?.textContent.trim() === "Create account");
    if (ready) return;
    await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.trim() === "Create account")?.click());
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error("the create-account form never appeared");
};
async function register(browser, email) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".join-card", { timeout: 10000 });
  await clickText(page, "button.link", "Sign in");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Sign in to Tilework"), { what: "account screen" });
  await openRegisterForm(page);
  await typeIn(page, 'input[type="email"]', email);
  await typeIn(page, 'input[type="password"]', "longenough-1");
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelectorAll(".recovery-codes li").length > 0), { timeout: 15000, what: "recovery codes" });
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Welcome to Your Virtual Office"), { timeout: 20000, what: "wizard" });
  const cookie = (await page.cookies()).find((c) => c.name === "tilework_session")?.value ?? "";
  return { ctx, page, cookie };
}

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;

    // owner org + workspace + room, then the owner enters the office (goes online)
    const owner = await register(browser, "owner" + stamp + "@example.com");
    await typeIn(owner.page, 'input[maxlength="60"]', "Presence Org " + stamp);
    await owner.page.click("button.primary");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
    await clickText(owner.page, "button", "Continue to organization setup");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
    await typeIn(owner.page, 'input[maxlength="60"]', "Core Team");
    await owner.page.click("button.primary");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
    await clickText(owner.page, "button", "Skip for now");
    await waitFor(() => owner.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
    const me = await owner.page.evaluate(() => fetch("/api/me").then((r) => r.json()));
    const org = me.activeOrg.slug;
    const ws = await fetch(API + "/api/orgs/" + org + "/workspaces", { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ name: "Main Office", access: "org" }) }).then((r) => r.json());

    // before entering: zero online
    const empty = await fetch(API + "/api/orgs/" + org + "/presence", { headers: H(owner.cookie) }).then((r) => r.json());
    check("presence is empty before anybody enters", (empty.count ?? 1) === 0, JSON.stringify(empty));

    // owner enters the office (dashboard Enter button) -> online with the workspace name
    // the workspace was created after the dashboard rendered: reload so the entry buttons appear
    await owner.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => owner.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "dashboard reload" });
    // whichever entry surface the dashboard offers (office card or workspace row)
    await waitFor(() => owner.page.evaluate(() => [...document.querySelectorAll("button")].some((b) => /Enter (the office|workspace)/.test(b.textContent))), { timeout: 15000, what: "enter button" });
    await owner.page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /Enter (the office|workspace)/.test(b.textContent))?.click());
    await waitFor(() => owner.page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "office connected" });
    let pres = null;
    await waitFor(async () => {
      pres = await fetch(API + "/api/orgs/" + org + "/presence", { headers: H(owner.cookie) }).then((r) => r.json());
      return (pres.count ?? 0) >= 1;
    }, { timeout: 15000, what: "presence online" });
    check("the online member is listed at workspace granularity", pres.online?.[0]?.workspace === "Main Office" && !!pres.online?.[0]?.name, JSON.stringify(pres.online?.[0] ?? null));

    // room directory: permissions for every room, and live occupancy once the owner
    // physically stands inside the first room (the world owns the truth)
    const { walkTo } = await import("../lib.mjs");
    const rooms0 = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms`, { headers: H(owner.cookie) }).then((r) => r.json());
    check("the room directory returns rooms with permissions", (rooms0.rooms ?? []).length > 0 && rooms0.rooms[0].myPerms !== undefined, JSON.stringify((rooms0.rooms ?? [])[0] ?? null).slice(0, 140));
    const firstRoom = (rooms0.rooms ?? [])[0];
    const roomDetail = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${firstRoom.id}`, { headers: H(owner.cookie) }).then((r) => r.json()).catch(() => null);
    const area = roomDetail?.room ?? firstRoom;
    void area;
    // walk into the room's area via the map's first room coordinates from the directory's
    // sibling endpoint is not available here; use the minimap-free approach: teleport is
    // not exposed, so walk to the office's first meeting room by its known starter layout
    await walkTo(owner, 47 * 16 + 8, 3 * 16 + 8);
    let withOcc = null;
    await waitFor(async () => {
      withOcc = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms`, { headers: H(owner.cookie) }).then((r) => r.json());
      return (withOcc.rooms ?? []).some((rm) => (rm.occupancy ?? 0) > 0);
    }, { timeout: 20000, what: "room occupancy rises" });
    check("standing in a room raises its live occupancy", (withOcc.rooms ?? []).some((rm) => (rm.occupancy ?? 0) > 0), JSON.stringify(withOcc.rooms ?? []).slice(0, 160));

    // a second member sees the owner in Online-now; a foreign org gets 404
    const mia = await register(browser, "mia" + stamp + "@example.com");
    const inv = await fetch(API + "/api/orgs/" + org + "/invitations", { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ type: "org", role: "member" }) }).then((r) => r.json());
    await mia.page.goto(APP + "/?invite=" + inv.url.split("invite=")[1], { waitUntil: "domcontentloaded" });
    await waitFor(() => mia.page.evaluate(() => document.querySelector(".invite-banner button") !== null), { timeout: 15000, what: "invite banner" });
    await mia.page.click(".invite-banner button.primary");
    await waitFor(() => mia.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "mia joined" });
    const miaView = await fetch(API + "/api/orgs/" + org + "/presence", { headers: H(mia.cookie) }).then((r) => r.json());
    check("a member sees the organization presence", (miaView.count ?? 0) >= 1, JSON.stringify(miaView.count));

    // foreign org isolation: stranger org -> 404
    const stranger = await register(browser, "stranger" + stamp + "@example.com");
    const foreign = await fetch(API + "/api/orgs/" + org + "/presence", { headers: H(stranger.cookie) });
    check("a foreign organization member gets 404 for presence", foreign.status === 404, String(foreign.status));

    // a hard disconnect (closing the browser context) drops the member after the
    // 10 s reconnect grace; navigating within the SPA intentionally keeps the ws open
    await owner.ctx.close();
    await waitFor(async () => {
      const p2 = await fetch(API + "/api/orgs/" + org + "/presence", { headers: H(mia.cookie) }).then((r) => r.json());
      return (p2.count ?? 1) === 0;
    }, { timeout: 25000, what: "presence clears after leaving" }); // 10 s reconnect grace + margin
    check("leaving the office clears presence after the reconnect grace", true);

    // the dashboard section renders for mia (online-now with count badge)
    await mia.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => mia.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "mia dashboard" });
    check("the Online-now section renders", await mia.page.evaluate(() => [...document.querySelectorAll("h2")].some((h) => h.textContent === "Online now")));

    await mia.page.close(); await stranger.page.close();
    await mia.ctx.close(); await stranger.ctx.close();
  } finally {
    await browser.close();
  }
  return summary();
}
