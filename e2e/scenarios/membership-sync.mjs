// Phase 11 (Part D): membership synchronization journeys.
// M1 multi-org independence + switching · M2 approval while online · M3 offline approval
// + login persistence · M4 multi-tab convergence. The backend is authoritative; the
// scenario records what the FRONTEND actually does (no assumed product behavior).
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
async function skipWizard(page, orgName, teamName) {
  await typeIn(page, 'input[maxlength="60"]', orgName);
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
  await clickText(page, "button", "Continue to organization setup");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
  await typeIn(page, 'input[maxlength="60"]', teamName);
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
  await clickText(page, "button", "Skip for now");
  await waitFor(() => page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
}
const orgsOf = (page) => page.evaluate(() => fetch("/api/me").then((r) => r.json()).then((m) => m.orgs?.map((o) => o.slug) ?? []));
const switcherOrgs = async (page) => {
  // open the switcher menu and read its membership rows (the honest "can I see this org" surface)
  await page.evaluate(() => document.querySelector(".org-switcher-btn")?.click());
  const r = await page.evaluate(() => [...document.querySelectorAll(".org-menu .org-row")].map((b) => b.textContent.trim()));
  await page.evaluate(() => document.querySelector(".org-switcher-btn")?.click());
  return Array.isArray(r) ? r : [];
};

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;

    // Org A (owner Ana) and Org B (owner+member Cia, our existing multi-org candidate)
    const ana = await register(browser, "ana" + stamp + "@example.com");
    await skipWizard(ana.page, "Sync A " + stamp, "Team A");
    const orgA = (await ana.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).activeOrg.slug;
    const cia = await register(browser, "cia" + stamp + "@example.com");
    await skipWizard(cia.page, "Sync B " + stamp, "Team B");
    const orgB = (await cia.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).activeOrg.slug;
    // open org A for join requests (through the settings toggle, UI path)
    const toggleState = () => ana.page.evaluate((label) => {
      const sec = [...document.querySelectorAll(".dept-section")].find((x) => x.getAttribute("aria-label") === label);
      const cb = sec ? sec.querySelector("input[type=checkbox]") : null;
      return cb ? { present: true, checked: cb.checked } : { present: false, checked: false };
    }, "Organization settings");
    await waitFor(async () => (await toggleState()).present, { timeout: 15000, what: "settings toggle" });
    if (!(await toggleState()).checked) {
      await ana.page.evaluate((label) => {
        const sec = [...document.querySelectorAll(".dept-section")].find((x) => x.getAttribute("aria-label") === label);
        sec?.querySelector("input[type=checkbox]")?.click();
      }, "Organization settings");
      await waitFor(async () => (await toggleState()).checked, { timeout: 15000, what: "join requests opened" });
    }

    // ---- M2: Bo registers, requests to join A, stays ONLINE on the dashboard
    const bo = await register(browser, "bo" + stamp + "@example.com");
    await bo.page.evaluate(() => { location.href = "/?join=1"; });
    await waitFor(() => bo.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "bo dashboard" });
    await typeIn(bo.page, ".dept-section input", orgA);
    await clickText(bo.page, ".dept-section button.primary", "Look up");
    await waitFor(() => bo.page.evaluate(() => document.querySelector(".invite-banner") !== null), { timeout: 10000, what: "join info" });
    await clickText(bo.page, ".invite-banner button.primary", "Request to join");
    await waitFor(() => bo.page.evaluate(() => (document.querySelector('[role="status"]')?.textContent ?? "").includes("Request sent")), { timeout: 10000, what: "request sent" });

    // Ana approves (API, as the UI list is covered elsewhere)
    let reqs = null;
    await waitFor(async () => {
      reqs = await fetch(API + "/api/orgs/" + orgA + "/join-requests", { headers: H(ana.cookie) }).then((r) => r.json());
      return (reqs.requests ?? []).some((x) => x.status === "pending");
    }, { timeout: 15000, what: "pending request visible" });
    const reqId = reqs.requests.find((x) => x.status === "pending").id;
    const approval = await fetch(API + "/api/orgs/" + orgA + "/join-requests/" + reqId + "/approve", { method: "POST", headers: H(ana.cookie), body: "{}" });
    check("M2: the approval is transactional (200)", approval.status === 200, String(approval.status));

    // Bo is ONLINE: does the account state converge without a re-login?
    const beforeTabs = await switcherOrgs(bo.page);
    let converged = false;
    const t0 = Date.now();
    while (Date.now() - t0 < 45000) {
      // focus + notification-bell poll are the existing sync mechanisms
      await bo.page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
      await new Promise((r) => setTimeout(r, 2000));
      const orgs = await orgsOf(bo.page); // backend truth
      const ui = await switcherOrgs(bo.page);
      if (orgs.includes(orgA) && Array.isArray(ui) && ui.some((x) => x.includes("Sync A"))) { converged = true; break; }
    }
    const backendHasA = (await orgsOf(bo.page)).includes(orgA);
    check("M2: backend grants membership immediately", backendHasA, JSON.stringify(await orgsOf(bo.page)));
    check("M2: the online UI converges without re-login (switcher shows the new org)", converged,
      "switcher before=[" + beforeTabs.join(",") + "] after=[" + (await switcherOrgs(bo.page)).join(",") + "]");
    // Journey 4 fallback: even without convergence, navigation must re-derive state
    await bo.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => bo.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "bo reload" });
    let switchedAfterReload = false;
    const tr = Date.now();
    while (Date.now() - tr < 12000) {
      if ((await switcherOrgs(bo.page)).some((x) => x.includes("Sync A"))) { switchedAfterReload = true; break; }
      await new Promise((r) => setTimeout(r, 700));
    }
    check("M2: after refresh the dashboard reflects the membership", switchedAfterReload, (await switcherOrgs(bo.page)).join(","));

    // ---- M4: multi-tab convergence (a second tab opened before the approval settles)
    const tab2 = await bo.ctx.newPage();
    await tab2.goto(APP + "/", { waitUntil: "domcontentloaded" });
    await waitFor(() => tab2.evaluate(() => document.querySelector(".org-page") !== null || document.querySelector(".join-card") !== null), { timeout: 15000, what: "tab2 load" });
    let tab2Ok = false;
    const tt = Date.now();
    while (Date.now() - tt < 12000) {
      if ((await switcherOrgs(tab2)).some((x) => x.includes("Sync A"))) { tab2Ok = true; break; }
      await new Promise((r) => setTimeout(r, 700));
    }
    check("M4: a second tab sees the membership after load", tab2Ok, (await switcherOrgs(tab2)).join(","));
    await tab2.close();

    // ---- M3: logout/login persistence
    await bo.page.evaluate(() => fetch("/api/auth/logout", { method: "POST" }));
    await bo.page.goto(APP + "/", { waitUntil: "domcontentloaded" });
    await waitFor(() => bo.page.evaluate(() => document.querySelector(".join-card") !== null || document.querySelector("h1")?.textContent === "Sign in to Tilework"), { timeout: 15000, what: "logged out" });
    await clickText(bo.page, "button.link", "Sign in");
    await waitFor(() => bo.page.evaluate(() => document.querySelector("h1")?.textContent === "Sign in to Tilework"), { what: "sign-in screen" });
    await openRegisterForm(bo.page);
    await clickText(bo.page, '[role="tab"]', "Sign in");
    await typeIn(bo.page, 'input[type="email"]', "bo" + stamp + "@example.com");
    await typeIn(bo.page, 'input[type="password"]', "longenough-1");
    await bo.page.click("button.primary");
    await waitFor(() => bo.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 20000, what: "signed back in" });
    check("M3: membership survives logout/login", (await switcherOrgs(bo.page)).some((x) => x.includes("Sync A")), (await switcherOrgs(bo.page)).join(","));

    // ---- M1: existing user joins a SECOND organization (Cia via invitation link)
    const inv = await fetch(API + "/api/orgs/" + orgA + "/invitations", { method: "POST", headers: H(ana.cookie), body: JSON.stringify({ type: "org", role: "member" }) }).then((r) => r.json());
    await cia.page.goto(APP + "/?invite=" + inv.url.split("invite=")[1], { waitUntil: "domcontentloaded" });
    await waitFor(() => cia.page.evaluate(() => document.querySelector(".invite-banner button") !== null), { timeout: 15000, what: "invite banner" });
    await cia.page.click(".invite-banner button.primary");
    await waitFor(() => cia.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "cia accepted" });
    const ciaOrgs = await orgsOf(cia.page);
    check("M1: the existing user now belongs to both organizations", ciaOrgs.includes(orgA) && ciaOrgs.includes(orgB), JSON.stringify(ciaOrgs));
    check("M1: acceptance lands the user in the joined organization", (await cia.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).activeOrg.slug === orgA);
    // switch A -> B -> A; both dashboards correct, roles independent
    for (const [from, to] of [[orgA, orgB], [orgB, orgA]]) {
      await cia.page.evaluate((slug) => window.__tilework?.session?.switchOrg?.(slug), to).catch?.(() => {});
      await cia.page.evaluate(async (slug) => { await fetch("/api/orgs/" + slug + "/switch", { method: "POST" }); }, to).catch(() => {});
      await cia.page.reload({ waitUntil: "domcontentloaded" });
      await waitFor(() => cia.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 15000, what: "switch reload" });
      const active = (await cia.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).activeOrg.slug;
      check("M1: switch " + from + " → " + to + " lands correctly", active === to, active);
    }
    const roles = await cia.page.evaluate((a, b) => fetch("/api/me").then((r) => r.json()).then((m) => [m.orgs.find((o) => o.slug === a)?.myRole, m.orgs.find((o) => o.slug === b)?.myRole]), orgA, orgB);
    check("M1: roles stay independent (owner in B, member in A)", roles[0] === "member" && roles[1] === "owner", JSON.stringify(roles));

    await ana.page.close(); await bo.page.close(); await cia.page.close();
    await ana.ctx.close(); await bo.ctx.close(); await cia.ctx.close();
  } finally {
    await browser.close();
  }
  return summary();
}
