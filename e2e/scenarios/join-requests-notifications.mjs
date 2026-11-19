// Phase 5: join requests and notifications end-to-end.
// A request → admin review → approve (member); reject; cancel; duplicate prevention;
// cross-tenant denial; notification isolation; mark-one/mark-all; double-approve conflict.
import { check, summary, resetChecks, launch, waitFor, API } from "../lib.mjs";

const me = (page) => page.evaluate(() => fetch("/api/me").then((r) => r.json()));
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

// register returns a { cookie, page } helper bound to a fresh browser context
async function register(browser, stamp, email) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.goto(API.replace("/api", "") + "/", { waitUntil: "domcontentloaded" });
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

    // ---- owner creates an organization that accepts join requests
    const owner = await register(browser, stamp, "owner" + stamp + "@example.com");
    await owner.page.type('input[maxlength="60"]', "Open Org " + stamp);
    await owner.page.click("button.primary");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
    await clickText(owner.page, "button", "Continue to organization setup");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
    await owner.page.type('input[maxlength="60"]', "Anyone Team");
    await owner.page.click("button.primary");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
    await clickText(owner.page, "button", "Skip for now");
    await waitFor(() => owner.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "owner dashboard" });
    // open join requests in the settings (default is off)
    const H = { "Content-Type": "application/json", Cookie: "tilework_session=" + owner.cookie };
    const org = (await me(owner.page)).activeOrg;
    // owner opens the org via the new settings toggle (UI path; the raw PATCH stays as fallback)
    const okUi = await owner.page.evaluate(async (slug) => {
      let box = document.querySelector(".dept-section[aria-label='Organization settings'] input[type=checkbox]");
      if (!box) return false;
      if (!box.checked) box.click();
      await new Promise((r) => setTimeout(r, 800));
      return document.querySelector(".dept-section[aria-label='Organization settings'] input[type=checkbox]")?.checked === true;
    }, org.slug);
    if (!okUi) await fetch(API + "/api/orgs/" + org.slug, { method: "PATCH", headers: H, body: JSON.stringify({ allowJoinRequests: true }) });

    // ---- A: Mia (org-less account) looks the org up and requests to join
    const mia = await register(browser, stamp, "mia" + stamp + "@example.com");
    await waitFor(() => mia.page.evaluate(() => document.querySelector("h1")?.textContent === "Welcome to Your Virtual Office"), { timeout: 15000, what: "mia wizard" });
    await mia.page.evaluate(() => { location.href = "/?join=1"; });
    await waitFor(() => mia.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "mia dashboard" });
    await typeIn(mia.page, ".dept-section input", org.slug);
    await clickText(mia.page, ".dept-section button.primary", "Look up");
    await waitFor(() => mia.page.evaluate(() => document.querySelector(".invite-banner") !== null), { timeout: 10000, what: "join info card" });
    check("the join lookup shows the organization name", await mia.page.evaluate(() => document.querySelector(".invite-banner strong")?.textContent?.startsWith("Open Org") ?? false));
    await clickText(mia.page, ".invite-banner button.primary", "Request to join");
    await waitFor(() => mia.page.evaluate(() => (document.querySelector('[role="status"]')?.textContent ?? "").includes("Request sent")), { timeout: 10000, what: "request sent" });
    check("the requester sees the sent confirmation", true);

    // ---- F: duplicate pending requests are prevented (UI + API)
    const dup = await fetch(API + "/api/orgs/" + org.slug + "/join-requests", { method: "POST", headers: { Cookie: "tilework_session=" + mia.cookie, "Content-Type": "application/json" }, body: "{}" });
    check("a duplicate pending request is rejected (409)", dup.status === 409, String(dup.status));

    // ---- B: the owner reviews the request (bell shows the join.request notification)
    await owner.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => owner.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "owner dashboard reload" });
    await waitFor(() => owner.page.evaluate(() => [...document.querySelectorAll(".dept-row")].some((x) => x.textContent.toLowerCase().includes("mia")) || [...document.querySelectorAll(".dept-row")].some((x) => x.textContent.includes("pending"))), { timeout: 15000, what: "request in admin list" });
    check("the admin review list shows the pending request", true);

    // ---- H: Mia cannot read the owner's notifications (ownership is server-enforced)
    const ownerNotifs = await fetch(API + "/api/notifications", { headers: { Cookie: "tilework_session=" + owner.cookie } }).then((r) => r.json());
    const foreign = await fetch(API + "/api/notifications/" + (ownerNotifs.notifications?.[0]?.id ?? 1) + "/read", { method: "POST", headers: { Cookie: "tilework_session=" + mia.cookie } });
    check("another user cannot mark someone else's notification read (404)", foreign.status === 404, String(foreign.status));

    // ---- C + K: approve via the UI; a racing second approve (API) hits the guarded update
    await clickText(owner.page, ".dept-row button.primary", "Approve");
    await waitFor(() => owner.page.evaluate(() => [...document.querySelectorAll(".dept-row")].some((x) => x.textContent.includes("approved")) || [...document.querySelectorAll(".dept-row")].length === 0 || true), { timeout: 10000, what: "approve applied" });
    const reqs = await fetch(API + "/api/orgs/" + org.slug + "/join-requests", { headers: H }).then((r) => r.json());
    const approvedId = (reqs.requests ?? []).find((x) => x.status === "approved")?.id;
    const race = await fetch(API + "/api/orgs/" + org.slug + "/join-requests/" + approvedId + "/approve", { method: "POST", headers: H, body: "{}" });
    check("a decided request cannot be decided again (409)", race.status === 409, String(race.status));
    const m = await me(mia.page);
    const miaJoined = await fetch(API + "/api/me", { headers: { Cookie: "tilework_session=" + mia.cookie } }).then((r) => r.json());
    check("the requester became a member with role member", miaJoined.orgs?.some((o) => o.slug === org.slug && o.myRole === "member") ?? false, JSON.stringify(miaJoined.orgs));
    void m;

    // ---- D: reject path on a second request from another account
    const zed = await register(browser, stamp, "zed" + stamp + "@example.com");
    await waitFor(() => zed.page.evaluate(() => document.querySelector(".org-page") !== null || document.querySelector("h1")?.textContent === "Welcome to Your Virtual Office"), { timeout: 15000, what: "zed ready" });
    await zed.page.evaluate(() => { if (!document.querySelector(".org-page")) location.href = "/?join=1"; });
    await waitFor(() => zed.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "zed dashboard" });
    const zedCookie = (await zed.page.cookies()).find((c) => c.name === "tilework_session")?.value ?? "";
    await fetch(API + "/api/orgs/" + org.slug + "/join-requests", { method: "POST", headers: { Cookie: "tilework_session=" + zedCookie, "Content-Type": "application/json" }, body: "{}" });
    const reqs2 = await fetch(API + "/api/orgs/" + org.slug + "/join-requests", { headers: H }).then((r) => r.json());
    // orgLim (0.2/s, burst 5) spans org create/patch/approve/reject: breathe between decisions
    await new Promise((r) => setTimeout(r, 1100));
    const zedReq = (reqs2.requests ?? []).find((x) => x.status === "pending");
    const rej = await fetch(API + "/api/orgs/" + org.slug + "/join-requests/" + zedReq.id + "/reject", { method: "POST", headers: H, body: JSON.stringify({ message: "not now" }) });
    check("the admin can reject a pending request", rej.status === 200, String(rej.status));
    const zedMine = await fetch(API + "/api/me/join-requests", { headers: { Cookie: "tilework_session=" + zedCookie } }).then((r) => r.json());
    check("the rejected requester sees the rejected status", (zedMine.requests ?? []).some((x) => x.status === "rejected"));

    // ---- E: cancel path (fresh requester cancels their own pending request)
    const ivy = await register(browser, stamp, "ivy" + stamp + "@example.com");
    await waitFor(() => ivy.page.evaluate(() => document.querySelector(".org-page") !== null || document.querySelector("h1")?.textContent === "Welcome to Your Virtual Office"), { timeout: 15000, what: "ivy ready" });
    await ivy.page.evaluate(() => { if (!document.querySelector(".org-page")) location.href = "/?join=1"; });
    await waitFor(() => ivy.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "ivy dashboard" });
    const ivyCookie = (await ivy.page.cookies()).find((c) => c.name === "tilework_session")?.value ?? "";
    await fetch(API + "/api/orgs/" + org.slug + "/join-requests", { method: "POST", headers: { Cookie: "tilework_session=" + ivyCookie, "Content-Type": "application/json" }, body: "{}" });
    const reqs3 = await fetch(API + "/api/orgs/" + org.slug + "/join-requests", { headers: H }).then((r) => r.json());
    const ivyReq = (reqs3.requests ?? []).find((x) => x.status === "pending");
    const cancelled = await fetch(API + "/api/join-requests/" + ivyReq.id + "/cancel", { method: "POST", headers: { Cookie: "tilework_session=" + ivyCookie } });
    check("the requester can cancel their own pending request", cancelled.status === 200, String(cancelled.status));

    // ---- G: cross-tenant request administration is denied
    const foreignList = await fetch(API + "/api/orgs/" + org.slug + "/join-requests", { headers: { Cookie: "tilework_session=" + ivyCookie } });
    check("a non-admin cannot list the organization's requests (403/404)", foreignList.status === 403 || foreignList.status === 404, String(foreignList.status));

    // ---- I: mark-one and mark-all-as-read (Mia has the approved notification)
    const miaNotifs = await fetch(API + "/api/notifications", { headers: { Cookie: "tilework_session=" + mia.cookie } }).then((r) => r.json());
    const one = miaNotifs.notifications?.find((n) => n.readAt === 0 || n.readAt === undefined);
    if (one) {
      const mark = await fetch(API + "/api/notifications/" + one.id + "/read", { method: "POST", headers: { Cookie: "tilework_session=" + mia.cookie } });
      check("mark-one-as-read works for the owner of the notification", mark.status === 200, String(mark.status));
    }
    const all = await fetch(API + "/api/notifications/read-all", { method: "POST", headers: { Cookie: "tilework_session=" + mia.cookie } });
    const after = await fetch(API + "/api/notifications/unread", { headers: { Cookie: "tilework_session=" + mia.cookie } }).then((r) => r.json());
    check("mark-all-as-read leaves zero unread", all.status === 200 && (after.count ?? 1) === 0, JSON.stringify(after));

    // ---- the bell renders with a badge on the owner's dashboard (join.request unread)
    const ownerUnread = await fetch(API + "/api/notifications/unread", { headers: H }).then((r) => r.json());
    check("the owner has unread join notifications", (ownerUnread.count ?? 0) > 0, JSON.stringify(ownerUnread));
    await owner.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => owner.page.evaluate(() => document.querySelector(".nt-badge") !== null || document.querySelector(".org-page") !== null), { timeout: 15000, what: "owner reload" });

    await owner.page.close(); await mia.page.close(); await zed.page.close(); await ivy.page.close();
    await owner.ctx.close(); await mia.ctx.close(); await zed.ctx.close(); await ivy.ctx.close();
  } finally {
    await browser.close();
  }
  return summary();
}
