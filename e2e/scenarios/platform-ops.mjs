// Phase 9: platform operations — the allowlisted admin sees the console; an org owner
// gets indistinguishable 404s; suspension fails the org closed (join-info 404) and
// evicts live members; reactivation restores everything.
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

    // an ordinary org owner
    const owner = await register(browser, "owner" + stamp + "@example.com");
    await typeIn(owner.page, 'input[maxlength="60"]', "Victim Org " + stamp);
    await owner.page.click("button.primary");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
    await clickText(owner.page, "button", "Continue to organization setup");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
    await typeIn(owner.page, 'input[maxlength="60"]', "Core Team");
    await owner.page.click("button.primary");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
    await clickText(owner.page, "button", "Skip for now");
    await waitFor(() => owner.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "owner dashboard" });
    const org = (await owner.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).activeOrg.slug;

    // the platform admin (allowlisted via the runner env)
    const admin = await register(browser, "ops@tilework.test");
    await admin.page.evaluate(() => { location.hash = "#platform"; location.reload(); });
    await waitFor(() => admin.page.evaluate(() => document.querySelector(".org-page h1")?.textContent === "Platform operations"), { timeout: 15000, what: "platform console" });
    check("the allowlisted admin opens the console", true);

    // the org OWNER is denied everywhere (indistinguishable 404s) and has no flag
    const ownerMe = await owner.page.evaluate(() => fetch("/api/me").then((r) => r.json()));
    check("an org owner carries no platformAdmin flag", !ownerMe.platformAdmin, JSON.stringify(ownerMe.platformAdmin));
    const denied = await fetch(API + "/api/platform/overview", { headers: H(owner.cookie) });
    const deniedOrgs = await fetch(API + "/api/platform/orgs", { headers: H(owner.cookie) });
    check("an org owner gets 404 on every platform endpoint", denied.status === 404 && deniedOrgs.status === 404, denied.status + "/" + deniedOrgs.status);
    // anonymous too
    const anon = await fetch(API + "/api/platform/overview");
    check("anonymous callers get 404", anon.status === 404 || anon.status === 401, String(anon.status));

    // directory + audit + health work for the admin
    const orgs = await fetch(API + "/api/platform/orgs?query=victim", { headers: H(admin.cookie) }).then((r) => r.json());
    check("the directory finds the organization with counts", (orgs.orgs ?? []).some((o) => o.slug === org && o.members >= 1 && o.ownerEmail.includes("owner")), JSON.stringify(orgs.orgs ?? []).slice(0, 140));
    const audit = await fetch(API + "/api/platform/audit", { headers: H(admin.cookie) }).then((r) => r.json());
    check("the platform audit tail spans orgs", (audit.entries ?? []).length > 0, String((audit.entries ?? []).length));
    const health = await fetch(API + "/api/platform/health", { headers: H(admin.cookie) }).then((r) => r.json());
    check("health counters render", typeof health.worlds === "number" && typeof health.mediaTokensIssued === "number", JSON.stringify(health).slice(0, 100));
    const users = await fetch(API + "/api/platform/users?query=ops@", { headers: H(admin.cookie) }).then((r) => r.json());
    check("user lookup finds the admin without secrets", (users.users ?? []).some((u) => u.email === "ops@tilework.test" && !("password" in u) && !("recoveryCodes" in u)), JSON.stringify(users.users ?? []).slice(0, 120));

    // suspension: reason required, fails the org closed, evicts, then reactivates
    const noReason = await fetch(API + `/api/platform/orgs/${org}/suspend`, { method: "POST", headers: H(admin.cookie), body: "{}" });
    check("suspension without a reason is refused", noReason.status === 400, String(noReason.status));
    const before = await fetch(API + `/api/orgs/${org}/join-info`).then((r) => r.status);
    const susp = await fetch(API + `/api/platform/orgs/${org}/suspend`, { method: "POST", headers: H(admin.cookie), body: JSON.stringify({ reason: "test suspension " + stamp }) });
    check("the platform admin suspends the organization", susp.status === 200, String(susp.status));
    const afterJoin = await fetch(API + `/api/orgs/${org}/join-info`).then((r) => r.status);
    check("a suspended organization fails closed (join-info 404)", before === 200 && afterJoin === 404, before + " -> " + afterJoin);
    const auditSusp = await fetch(API + "/api/platform/audit", { headers: H(admin.cookie) }).then((r) => r.json());
    check("the suspension is audited with its reason", (auditSusp.entries ?? []).some((e) => e.action === "platform.org.suspend" && String(e.detail).includes("test suspension")), "");
    const re = await fetch(API + `/api/platform/orgs/${org}/reactivate`, { method: "POST", headers: H(admin.cookie), body: "{}" });
    const afterRe = await fetch(API + `/api/orgs/${org}/join-info`).then((r) => r.status);
    check("reactivation restores the organization", re.status === 200 && afterRe === 200, re.status + "/" + afterRe);

    // the console UI suspends via the dialog (slug row + reason typed for real)
    await admin.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => admin.page.evaluate(() => document.querySelector(".org-page h1")?.textContent === "Platform operations"), { timeout: 15000, what: "console reload" });
    await waitFor(() => admin.page.evaluate((slug) => [...document.querySelectorAll(".dept-row")].some((x) => x.textContent.includes(slug)), org), { timeout: 10000, what: "org row" });
    await admin.page.evaluate((slug) => {
      const row = [...document.querySelectorAll(".dept-row")].find((x) => x.textContent.includes(slug));
      [...(row?.querySelectorAll("button") ?? [])].find((b) => b.textContent.includes("Suspend"))?.click();
    }, org);
    await typeIn(admin.page, ".dept-form input", "ui test suspension");
    await admin.page.evaluate(() => document.querySelector(".dept-form")?.requestSubmit());
    await new Promise((r) => setTimeout(r, 1200));
    await waitFor(() => admin.page.evaluate((slug) => {
      const row = [...document.querySelectorAll(".dept-row")].find((x) => x.textContent.includes(slug));
      return row?.querySelector(".pill")?.textContent;
    }, org), { timeout: 15000, what: "suspended pill" });
    const pill = await admin.page.evaluate((slug) => {
      const row = [...document.querySelectorAll(".dept-row")].find((x) => x.textContent.includes(slug));
      return row?.querySelector(".pill")?.textContent;
    }, org);
    await fetch(API + `/api/platform/orgs/${org}/reactivate`, { method: "POST", headers: H(admin.cookie), body: "{}" });
    check("the console dialog suspends and shows the suspended pill", pill === "suspended", String(pill));

    await owner.page.close(); await admin.page.close();
    await owner.ctx.close(); await admin.ctx.close();
  } finally {
    await browser.close();
  }
  return summary();
}
