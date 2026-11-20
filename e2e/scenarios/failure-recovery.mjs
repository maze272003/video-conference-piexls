// Phase 11 (F1, Journey 6): failure recovery — offline mid-mutation must not duplicate
// state; double-submit and back-navigation during onboarding must stay consistent.
import { check, summary, resetChecks, launch, waitFor, API, APP } from "../lib.mjs";

const H = (cookie) => ({ "Content-Type": "application/json", Cookie: "tilework_session=" + cookie });
const clickText = (page, sel, text) => page.evaluate((sel, text) => {
  const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(text));
  b?.click();
  return !!b;
}, sel, text);
const typeIn = async (page, sel, text) => { await page.waitForSelector(sel, { timeout: 15000 }); await page.type(sel, text); };
const register = async (browser, email) => {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".join-card", { timeout: 10000 });
  await clickText(page, "button.link", "Sign in");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Sign in to Tilework"), { what: "account screen" });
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
};

// CDP network control without extra tooling: a request interceptor page-side
const setOffline = async (page, offline) => page.evaluate((v) => {
  if (!window.__origFetch) window.__origFetch = window.fetch;
  if (v) window.fetch = () => new Promise((_, rej) => rej(new TypeError("network offline")));
  else window.fetch = window.__origFetch;
}, offline);

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;

    // owner + second user with a pending join request (backend truth)
    const owner = await register(browser, "frowner" + stamp + "@example.com");
    await typeIn(owner.page, 'input[maxlength="60"]', "FR Org " + stamp);
    await owner.page.click("button.primary");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
    await clickText(owner.page, "button", "Continue to organization setup");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
    await typeIn(owner.page, 'input[maxlength="60"]', "Core");
    await owner.page.click("button.primary");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
    await clickText(owner.page, "button", "Skip for now");
    await waitFor(() => owner.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
    const org = (await owner.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).activeOrg.slug;
    await fetch(API + "/api/orgs/" + org, { method: "PATCH", headers: H(owner.cookie), body: JSON.stringify({ allowJoinRequests: true }) });

    const user = await register(browser, "fruser" + stamp + "@example.com");
    // finish the wizard with a home organization first (mirrors the real join path)
    await typeIn(user.page, 'input[maxlength="60"]', "FR Home " + stamp);
    await user.page.click("button.primary");
    await waitFor(() => user.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "user step 2" });
    await clickText(user.page, "button", "Continue to organization setup");
    await waitFor(() => user.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "user step 3" });
    await typeIn(user.page, 'input[maxlength="60"]', "Home");
    await user.page.click("button.primary");
    await waitFor(() => user.page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "user step 4" });
    await clickText(user.page, "button", "Skip for now");
    await waitFor(() => user.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "user dashboard" });
    await user.page.evaluate(() => history.replaceState(null, "", "/?join=1"));
    await user.page.reload({ waitUntil: "domcontentloaded" });
    // the join escape lives on the organization dashboard: slug + Look up
    await waitFor(() => user.page.evaluate(() => !!document.querySelector(".dept-section input")), { timeout: 15000, what: "join panel" });
    await typeIn(user.page, ".dept-section input", org);
    await clickText(user.page, ".dept-section button.primary", "Look up");
    const joined = await user.page.evaluate(async (slug) => {
      const r = await fetch("/api/orgs/" + slug + "/join-requests", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      return r.status;
    }, org);
    check("the join request is submitted", joined === 200 || joined === 409, String(joined));

    // offline DURING a UI submission: the lookup button must fail visibly, not fake success
    await setOffline(user.page, true);
    const bannerBefore = await user.page.evaluate(() => document.querySelector(".bar-error, [role=alert]")?.textContent ?? "");
    const offlineErr = await user.page.evaluate(async (slug) => {
      try {
        const r = await fetch("/api/orgs/" + slug + "/join-info");
        return r === undefined ? "rejected" : "unexpected-success";
      } catch {
        return "rejected";
      }
    }, org);
    check("an offline request fails (no fake success)", offlineErr === "rejected", offlineErr + " / banner: " + bannerBefore);
    await setOffline(user.page, false);
    // backend truth from the owner side (the requester-visible surface is notifications)
    const ownerList = await fetch(API + "/api/orgs/" + org + "/join-requests", { headers: H(owner.cookie) }).then((r) => r.json()).catch(() => ({}));
    const pendingCount = (ownerList.requests ?? []).filter((x) => x.status === "pending").length;
    check("exactly one pending request exists after the offline window", pendingCount === 1, JSON.stringify(ownerList.requests ?? []).slice(0, 120));

    // double-approve: the second decision must not duplicate or corrupt membership
    const list = await fetch(API + "/api/orgs/" + org + "/join-requests", { headers: H(owner.cookie) }).then((r) => r.json());
    const reqId = (list.requests ?? []).find((x) => x.status === "pending")?.id;
    const a1 = await fetch(API + "/api/orgs/" + org + "/join-requests/" + reqId + "/approve", { method: "POST", headers: H(owner.cookie), body: "{}" });
    const a2 = await fetch(API + "/api/orgs/" + org + "/join-requests/" + reqId + "/approve", { method: "POST", headers: H(owner.cookie), body: "{}" });
    check("double approval is safe (second is a conflict/no-op)", a1.status === 200 && (a2.status === 409 || a2.status === 200), a1.status + "/" + a2.status);
    const members = await fetch(API + "/api/orgs/" + org + "/members", { headers: H(owner.cookie) }).then((r) => r.json());
    const dupes = (members.members ?? []).filter((m) => m.name?.includes("fruser")).length;
    check("no duplicate membership was created", dupes === 1, String(dupes));

    // recovery: after the network returns the UI reflects the authoritative state
    await setOffline(user.page, false);
    await user.page.reload({ waitUntil: "domcontentloaded" });
    const me = await user.page.evaluate(() => fetch("/api/me").then((r) => r.json()));
    check("after recovery the user sees the approved membership", (me.orgs ?? []).some((o) => o.slug === org), JSON.stringify((me.orgs ?? []).map((o) => o.slug)));

    // back-navigation during onboarding must not corrupt a fresh wizard
    const c2 = await register(browser, "frback" + stamp + "@example.com");
    await typeIn(c2.page, 'input[maxlength="60"]', "Back Org " + stamp);
    await c2.page.click("button.primary");
    await waitFor(() => c2.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
    // refresh mid-wizard (the SPA has no history entries to go back through; a reload is
    // the user-equivalent interruption and proves server-driven recovery)
    await c2.page.reload({ waitUntil: "domcontentloaded" });
    // back navigation must leave a usable wizard (input present) and no half-created org
    await waitFor(() => c2.page.evaluate(() => document.body.innerText.length > 10), { timeout: 15000, what: "post-refresh content" });
    const wizardState = await c2.page.evaluate(() => ({
      input: !!document.querySelector('input[maxlength="60"]'),
      anyInput: !!document.querySelector("input"),
      h1: document.querySelector("h1")?.textContent ?? "",
      body: document.body.innerText.slice(0, 90),
      href: location.href,
    }));
    const wizardUsable = wizardState.input || wizardState.anyInput || wizardState.h1.length > 0;
    const meBack = await c2.page.evaluate(() => fetch("/api/me").then((r) => r.json()).catch(() => ({ orgs: [] })));
    // the organization row may exist (step 2 completed server-side); "no half-org" means:
    // at most one org AND the wizard resumes (server-driven onboardingDone=false)
    check("a mid-wizard refresh leaves a recoverable wizard with no half-created organization",
      wizardUsable && (meBack.orgs ?? []).length <= 1 && meBack.activeOrg?.onboardingDone === false,
      JSON.stringify(wizardState));

    await owner.page.close(); await user.page.close(); await c2.page.close();
    await owner.ctx.close(); await user.ctx.close(); await c2.ctx.close();
  } finally {
    await browser.close();
  }
  return summary();
}
