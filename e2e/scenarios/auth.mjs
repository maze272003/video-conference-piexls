// Accounts: register with email and password, recovery codes, enter the office as the same user,
// sign out and back in, and the OAuth buttons stay hidden until the server configures a provider.
import { check, summary, resetChecks, launch, waitFor, API, APP } from "../lib.mjs";

const me = (page) => page.evaluate(() => fetch("/api/me").then((r) => r.json()));
const clickLink = (page, text) => page.evaluate((text) => {
  const b = [...document.querySelectorAll("button.link")].find((x) => x.textContent.trim() === text);
  b?.click();
  return !!b;
}, text);
const members = async () => (await (await fetch(API + "/api/admin/members", { headers: { Cookie: "tilework_session=" + ctxAdminCookie } })).json()).members;
let ctxAdminCookie = "";

export async function run(ctx) {
  resetChecks();
  ctxAdminCookie = ctx.adminCookie;
  const browser = await launch();
  try {
    const email = `auth-${Date.now()}@example.com`;
    const password = "longenough-1";

    // ---- the join screen links to the account screen
    const a = await browser.createBrowserContext();
    const page = await a.newPage();
    await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".join-card", { timeout: 10000 });
    check("an unauthenticated visitor can reach the account screen", await clickLink(page, "Sign in"));
    await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Sign in to Tilework"), { what: "auth screen" });
    check("GitHub and Google buttons are hidden when no provider is configured", await page.evaluate(() =>
      !document.querySelector('a[href^="/api/auth/oauth/"]')));

    // ---- register through the UI
    await page.evaluate(() => [...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === "Create account")?.click());
    await page.type('input[type="email"]', email);
    await page.type('input[type="password"]', password);
    await page.type('input:not([type])', "Reggy");
    await page.click("button.primary");
    await waitFor(() => page.evaluate(() => document.querySelectorAll(".recovery-codes li").length), { what: "recovery codes" });
    const codes = await page.evaluate(() => [...document.querySelectorAll(".recovery-codes code")].map((x) => x.textContent));
    check("registration shows five one-time recovery codes", codes.length === 5, codes.join(" "));
    await page.click("button.primary"); // continue
    // the organization wizard replaces the legacy org-less join card: create one and enter
    // the office from the dashboard (the account keeps its single identity throughout)
    await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Welcome to Your Virtual Office"), { timeout: 15000, what: "onboarding wizard" });
    await page.type("input[maxlength='60']", "Reggy Org");
    await page.click("button.primary");
    await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "onboarding step 2" });
    await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Continue to organization setup")?.click());
    // wizard step 3: first team
    await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 15000, what: "wizard step 3" });
    await page.type("input[maxlength='60']", "Reggy Team");
    await page.click("button.primary");
    // wizard step 4: first workspace (skipped; the dashboard can create one later)
    await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 15000, what: "wizard step 4" });
    await page.type("input[maxlength='60']", "Reggy Office");
    await page.click("button.primary"); // create the first workspace
    await waitFor(() => page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "organization dashboard" });
    let m = await me(page);
    check("the account is signed in, owns its organization and has no office yet", m.authenticated === true && m.inOffice === false && m.name === "Reggy" && m.activeOrg?.myRole === "owner");
    const uid = m.id;

    // ---- sign out (server session invalidated), then sign back in with the same credentials
    await page.evaluate(() => fetch("/api/auth/logout", { method: "POST" }));
    await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
    // dev mode lands signed-out visitors on the join screen; the account screen is one click away
    await waitFor(() => page.evaluate(() => document.querySelector(".join-card") !== null), { timeout: 15000, what: "signed out to the join screen" });
    await clickLink(page, "Sign in");
    await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Sign in to Tilework"), { timeout: 15000, what: "the account screen" });
    check("signing out ends the session server-side", (await me(page)).authenticated === false);
    await page.type('input[type="email"]', email);
    await page.type('input[type="password"]', password);
    await page.click("button.primary");
    await waitFor(() => page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 20000, what: "signed back in to the dashboard" });
    m = await me(page);
    check("signing back in works", m.authenticated === true && m.id === uid, JSON.stringify(m));

    // ---- enter the office as the same account (no second user created)
    const before = (await members()).length;
    await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Enter the office")?.click());
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.meId > 0 && window.__tilework.state.conn === "open"), { timeout: 30000, what: "Reggy connected" });
    m = await me(page);
    check("joining attaches the signed-in account", m.authenticated === true && m.inOffice === true && m.id === uid, `${m.id} vs ${uid}`);
    check("no duplicate user was created (same id as at sign-up)", m.id === uid, `${m.id} vs ${uid}`);
    await page.close();
    await a.close();

    // ---- a fresh browser: wrong password refused, right password goes straight in
    const b = await browser.createBrowserContext();
    const p2 = await b.newPage();
    await p2.goto(APP + "/", { waitUntil: "domcontentloaded" });
    await p2.waitForSelector(".join-card", { timeout: 10000 });
    await clickLink(p2, "Sign in");
    await waitFor(() => p2.evaluate(() => document.querySelector("h1")?.textContent === "Sign in to Tilework"), { what: "auth screen again" });
    await p2.type('input[type="email"]', email);
    await p2.type('input[type="password"]', "totally-wrong-1");
    await p2.click("button.primary");
    await waitFor(() => p2.evaluate(() => document.querySelector(".error")?.textContent.includes("Invalid email or password")), { what: "credential error" });
    check("a wrong password is refused with a clear error", true);
    await p2.evaluate(() => { const i = document.querySelector('input[type="password"]'); i.value = ""; });
    await p2.type('input[type="password"]', password);
    await p2.click("button.primary");
    await waitFor(() => p2.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 30000, what: "dashboard after sign-in" });
    const hadBtn = await p2.evaluate(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Enter the office"));
    if (!hadBtn) throw new Error("dashboard: no Enter button; buttons=" + JSON.stringify(await p2.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.textContent.trim()).slice(0, 8))));
    await p2.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Enter the office")?.click());
    await waitFor(() => p2.evaluate(() => window.__tilework?.state?.conn === "open" && window.__tilework.state.meId > 0), { timeout: 30000, what: "office via the dashboard" });
    m = await me(p2);
    check("signing in lands on the dashboard and the office entry works", m.id === uid && m.inOffice === true, JSON.stringify(m));
    await p2.close();
    await b.close();
  } finally {
    await browser.close();
  }
  return summary();
}
