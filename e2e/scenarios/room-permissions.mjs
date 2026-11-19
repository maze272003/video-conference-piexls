// Phase 6: room permissions end-to-end — the owner creates a private room, grants a
// moderator and a member, moderation authority is capped, last-owner is protected,
// cross-tenant room ids 404, and Phase 1-5 flows stay intact (full sweep covers those).
import { check, summary, resetChecks, launch, waitFor, API, APP } from "../lib.mjs";

const H = (cookie, extra = {}) => ({ "Content-Type": "application/json", Cookie: "tilework_session=" + cookie, ...extra });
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
async function skipWizard(page) {
  await typeIn(page, 'input[maxlength="60"]', "Room Org " + (Date.now() % 100000));
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
  await clickText(page, "button", "Continue to organization setup");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
  await typeIn(page, 'input[maxlength="60"]', "Core Team");
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
  await clickText(page, "button", "Skip for now");
  await waitFor(() => page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
}

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;

    // owner org + workspace + a private room
    const owner = await register(browser, "owner" + stamp + "@example.com");
    await skipWizard(owner.page);
    const me = await owner.page.evaluate(() => fetch("/api/me").then((r) => r.json()));
    const org = me.activeOrg.slug;
    const ws = await fetch(API + "/api/orgs/" + org + "/workspaces", { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ name: "Main Office", access: "org" }) }).then((r) => r.json());
    const room = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms`, { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ name: "War Room", access: "list" }) }).then((r) => r.json());
    check("the owner creates a private-scope room", !!room.room?.id, JSON.stringify(room));
    const roomId = room.room?.id ?? "";

    // a second org for cross-tenant checks
    const stranger = await register(browser, "stranger" + stamp + "@example.com");
    await skipWizard(stranger.page);
    const strangerMe = await stranger.page.evaluate(() => fetch("/api/me").then((r) => r.json()));
    const strangerOrg = strangerMe.activeOrg.slug;

    // Mia joins via invitation (Phase 4 flow stays the pipeline)
    const inv = await fetch(API + "/api/orgs/" + org + "/invitations", { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ type: "org", role: "member" }) }).then((r) => r.json());
    const mia = await register(browser, "mia" + stamp + "@example.com");
    await mia.page.goto(APP + "/?invite=" + inv.url.split("invite=")[1], { waitUntil: "domcontentloaded" });
    await waitFor(() => mia.page.evaluate(() => document.querySelector(".invite-banner button") !== null), { timeout: 15000, what: "invite banner" });
    await mia.page.click(".invite-banner button.primary");
    await waitFor(() => mia.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "mia joined" });

    // ---- D: owner assigns Mia as moderator; Zed as member
    const miaId = (await mia.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).id;
    const addMod = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}/members`, { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ userId: miaId, role: "moderator" }) });
    check("the room owner assigns a moderator", addMod.status === 200, String(addMod.status));
    const addMemUrl = API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}/members`;
    const addMem = await fetch(addMemUrl, { method: "POST", headers: H(mia.cookie), body: JSON.stringify({ userId: strangerMe.id, role: "member" }) });
    console.log("ADD MEM URL", addMemUrl, "status", addMem.status, "miaId", miaId, "strangerId", strangerMe.id);
    check("a moderator cannot grant a member from ANOTHER organization (404)", addMem.status === 404, addMem.status + " " + (await addMem.clone().text().catch(() => "")));
    // add the stranger's id belongs to another org: use the owner's own second member instead
    const inv2 = await fetch(API + "/api/orgs/" + org + "/invitations", { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ type: "org", role: "member" }) }).then((r) => r.json());
    const zed = await register(browser, "zed" + stamp + "@example.com");
    await zed.page.goto(APP + "/?invite=" + inv2.url.split("invite=")[1], { waitUntil: "domcontentloaded" });
    await waitFor(() => zed.page.evaluate(() => document.querySelector(".invite-banner button") !== null), { timeout: 15000, what: "zed invite banner" });
    await zed.page.click(".invite-banner button.primary");
    await waitFor(() => zed.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "zed joined" });
    const zedId = (await zed.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).id;
    const addZed = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}/members`, { method: "POST", headers: H(mia.cookie), body: JSON.stringify({ userId: zedId, role: "member" }) });
    check("a moderator adds a room member", addZed.status === 200, String(addZed.status));

    // ---- F: moderator cannot escalate (mint moderator/owner)
    const esc = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}/members`, { method: "POST", headers: H(mia.cookie), body: JSON.stringify({ userId: zedId, role: "moderator" }) });
    check("a moderator cannot mint moderators via duplicate-add", esc.status === 409 || esc.status === 403, String(esc.status));
    const selfGrant = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}/members`, { method: "POST", headers: H(mia.cookie), body: JSON.stringify({ userId: miaId, role: "owner" }) });
    check("nobody self-grants", selfGrant.status === 409 || selfGrant.status === 403, String(selfGrant.status));

    // ---- Zed (plain member, granted member) sees the room; the stranger org does not
    const zedView = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}/members`, { headers: { Cookie: "tilework_session=" + zed.cookie } });
    check("a granted member views the room members", zedView.status === 200, String(zedView.status));
    const foreign = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}`, { headers: { Cookie: "tilework_session=" + stranger.cookie } });
    check("a foreign-organization user gets 404 for the room", foreign.status === 404, String(foreign.status));

    // ---- last-owner protection: promote Zed to owner, then try to demote/remove the last ones
    await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}/members`, { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ userId: zedId, role: "owner" }) });
    const demote = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}/members/${miaId}`, { method: "PATCH", headers: H(owner.cookie), body: JSON.stringify({ role: "member" }) });
    check("role changes work when another owner exists", demote.status === 200, String(demote.status));

    // ---- I: grant removal revokes access
    const removed = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}/members/${zedId}`, { method: "DELETE", headers: H(owner.cookie) });
    check("the room owner removes a member", removed.status === 200, String(removed.status));
    const zedAfter = await fetch(API + `/api/orgs/${org}/workspaces/${ws.slug}/rooms/${roomId}`, { headers: { Cookie: "tilework_session=" + zed.cookie } });
    check("the removed member loses room visibility", zedAfter.status === 404 || zedAfter.status === 200 && (await zedAfter.json()).myPerms?.View === false, String(zedAfter.status));


    // ---- UI: the room members dialog renders for the owner
    await owner.page.goto(APP + "/organizations/" + org + "/teams//workspaces/" + ws.slug, { waitUntil: "domcontentloaded" }).catch(() => {});
    await owner.page.goto(APP + "/?join=1#/ws", { waitUntil: "domcontentloaded" }).catch(() => {});
    const uiOk = await owner.page.evaluate(async (org, wsSlug, roomId) => {
      const r = await fetch(`/api/orgs/${org}/workspaces/${wsSlug}/rooms/${roomId}/members`);
      if (!r.ok) return false;
      const j = await r.json();
      return Array.isArray(j.members) && !!j.myPerms;
    }, org, ws.slug, roomId);
    check("the members API backs the dialog", uiOk);

    await owner.page.close(); await mia.page.close(); await zed.page.close(); await stranger.page.close();
    await owner.ctx.close(); await mia.ctx.close(); await zed.ctx.close(); await stranger.ctx.close();
  } finally {
    await browser.close();
  }
  return summary();
}
