// Phase 11 (I1): real invitation-link navigation — fresh tab, refresh mid-preview,
// back/forward, second tab, authentication retention (password identity), and the
// exhausted-link outcomes. Uses actual generated links, never reconstructed routes.
import { check, summary, resetChecks, launch, waitFor, API, APP } from "../lib.mjs";

const clickText = (page, sel, text) => page.evaluate((sel, text) => {
  const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(text));
  b?.click();
  return !!b;
}, sel, text);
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
async function finishWizard(page, orgName) {
  await typeIn(page, 'input[maxlength="60"]', orgName);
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

const H = (cookie) => ({ "Content-Type": "application/json", Cookie: "tilework_session=" + cookie });
const typeIn = async (page, sel, text) => { await page.waitForSelector(sel, { timeout: 15000 }); await page.type(sel, text); };

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;

    // owner org + invitation (link shown to the inviter in dev — the real URL, not a rebuild)
    const owner = await register(browser, "invowner" + stamp + "@example.com");
    await finishWizard(owner.page, "InvOrg " + stamp);
    const org = (await owner.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).activeOrg.slug;
    const inv = await fetch(API + "/api/orgs/" + org + "/invitations", { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ type: "org", role: "member" }) }).then((r) => r.json());
    check("the invitation produces a shareable link", !!inv.url && inv.url.includes("/?invite="), String(inv.url).slice(0, 60));
    const link = inv.url;

    // a fresh tab opens the link directly
    const c1 = await browser.createBrowserContext();
    const p1 = await c1.newPage();
    await p1.goto(APP + "/?invite=" + link.split("invite=")[1], { waitUntil: "domcontentloaded" });
    await waitFor(() => p1.evaluate(() => document.querySelector(".invite-banner") !== null || document.querySelector("h1") !== null), { timeout: 15000, what: "invite page" });
    await waitFor(() => p1.evaluate(() => !!document.querySelector(".invite-banner")), { timeout: 15000, what: "invite banner" });
    const banner1 = await p1.evaluate(() => document.querySelector(".invite-banner")?.textContent ?? "");
    check("the invitation preview shows the organization and role", /member|Member/.test(banner1) && banner1.length > 4, banner1.slice(0, 80));

    // refresh keeps the invitation context (token is in the URL)
    await p1.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => p1.evaluate(() => /member|Member/.test(document.querySelector(".invite-banner")?.textContent ?? "")), { timeout: 15000, what: "invite banner after reload" });
    const banner2 = await p1.evaluate(() => document.querySelector(".invite-banner")?.textContent ?? "");
    check("refresh preserves the invitation context", /member|Member/.test(banner2), banner2.slice(0, 80));

    // back/forward navigation keeps a usable state
    await p1.goto(APP + "/", { waitUntil: "domcontentloaded" });
    await p1.goBack({ waitUntil: "domcontentloaded" }).catch(() => {});
    const banner3 = await p1.evaluate(() => document.querySelector(".invite-banner")?.textContent ?? "");
    check("back navigation returns to the invitation", /member|Member/.test(banner3), banner3.slice(0, 80));

    // register through the link (password identity) — the token must survive auth
    await clickText(p1, "button.link", "Sign in").catch(() => {});
    await waitFor(() => p1.evaluate(() => !!document.querySelector('input[type="email"]')), { timeout: 10000, what: "auth form" });
    await openRegisterForm(p1);
    await typeIn(p1, 'input[type="email"]', "link" + stamp + "@example.com");
    await typeIn(p1, 'input[type="password"]', "longenough-1");
    await p1.click("button.primary");
    await waitFor(() => p1.evaluate(() => document.querySelectorAll(".recovery-codes li").length > 0), { timeout: 15000, what: "recovery codes" });
    await p1.click("button.primary");
    // the invite context survives registration: acceptance is offered or already applied
    const pageState = (page) => () => page.evaluate(() =>
      document.querySelector("p.error")?.textContent ? "error: " + document.querySelector("p.error").textContent
      : document.querySelector(".invite-banner")?.textContent ?? document.body.innerText.slice(0, 120));
    await waitFor(() => p1.evaluate(() => document.querySelector(".org-page") !== null || document.querySelector(".invite-banner button") !== null),
      { timeout: 20000, what: "post-registration destination", diag: pageState(p1) });
    // the banner may still be offering acceptance — accept it, as a user would
    const clicked = await p1.evaluate(() => { const b = document.querySelector(".invite-banner button.primary"); b?.click(); return !!b; });
    if (clicked) {
      await waitFor(() => p1.evaluate(() => document.querySelector(".org-page") !== null),
        { timeout: 20000, what: "acceptance lands in the organization", diag: pageState(p1) });
    } else {
      // no banner button: acceptance may already have been applied at registration (the
      // org page is up) — that is the passing case; a dead end fails with the page state.
      const settled = await p1.evaluate(() => document.querySelector(".org-page") !== null || document.querySelector(".invite-banner button") !== null);
      check("the banner offers acceptance after registration (or acceptance already applied)", settled, "no org page and no accept button");
    }
    const me1 = await p1.evaluate(() => fetch("/api/me").then((r) => r.json()));
    check("authentication retains the invitation and the membership lands", (me1.orgs ?? []).some((o) => o.slug === org), JSON.stringify((me1.orgs ?? []).map((o) => o.slug)));

    // the used link now reports a useful exhausted state
    const c2 = await browser.createBrowserContext();
    const p2 = await c2.newPage();
    await p2.goto(APP + "/?invite=" + link.split("invite=")[1], { waitUntil: "domcontentloaded" });
    await waitFor(() => p2.evaluate(() => document.body.innerText.length > 20), { timeout: 15000, what: "exhausted link page" });
    const exhausted = await p2.evaluate(() => document.body.innerText.slice(0, 200));
    check("an already-used link shows a useful result (not a silent error)", !/internal error|panic|500/.test(exhausted), exhausted.slice(0, 90));

    // a second invitation, revoked before opening
    const inv2 = await fetch(API + "/api/orgs/" + org + "/invitations", { method: "POST", headers: H(owner.cookie), body: JSON.stringify({ type: "org", role: "member" }) }).then((r) => r.json());
    const rev = await fetch(API + "/api/orgs/" + org + "/invitations/" + inv2.id, { method: "DELETE", headers: H(owner.cookie) });
    if (rev.status !== 200) { check("the revocation endpoint succeeds", false, String(rev.status)); return; }
    check("the revocation endpoint succeeds", true, String(rev.status));
    const c3 = await browser.createBrowserContext();
    const p3 = await c3.newPage();
    await p3.goto(APP + "/?invite=" + inv2.url.split("invite=")[1], { waitUntil: "domcontentloaded" });
    await waitFor(() => p3.evaluate(() => document.body.innerText.length > 10), { timeout: 15000, what: "revoked link page" });
    await new Promise((r) => setTimeout(r, 2500)); // let the lookup settle
    const outcome = await p3.evaluate(async (tok) => {
      const j = await fetch("/api/invitations/" + tok).then((r) => r.json()).catch(() => ({}));
      return { api: JSON.stringify(j), body: document.body.innerText.slice(0, 160), err: document.querySelector("p.error")?.textContent ?? "", phase: window.location.pathname };
    }, inv2.url.split("invite=")[1]);
    check("the revoked invitation lookup fails closed", /error/i.test(outcome.api), outcome.api.slice(0, 80));
    check("a revoked link shows an explicit revoked banner", /revoked/i.test(outcome.err), outcome.err.slice(0, 90));
    const me3 = await p3.evaluate(() => fetch("/api/me").then((r) => r.json()).catch(() => ({})));
    check("a revoked link grants no membership", !(me3.orgs ?? []).some((o) => o.slug === org), JSON.stringify((me3.orgs ?? []).map((o) => o.slug)));

    await p1.close(); await p2.close(); await p3.close();
    await c1.close(); await c2.close(); await c3.close();
    await owner.page.close();
  } finally {
    await browser.close();
  }
  return summary();
}
