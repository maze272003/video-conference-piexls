// Sidebar: navigation contract (§2.6), rail collapse keeps the canvas resolution correct,
// member search filtering, sidebar scroll probe, and the DOM typography compliance check.
import { check, summary, resetChecks, launch, waitFor, APP } from "../lib.mjs";

const clickText = (page, sel, text) => page.evaluate((sel, text) => {
  const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.trim().includes(text));
  b?.click();
  return !!b;
}, sel, text);
const typeIn = async (page, sel, text) => { await page.waitForSelector(sel, { timeout: 15000 }); await page.type(sel, text); };
// same scroll probe as layout.mjs: can the container reach its bottom (and no x-overflow)?
const probe = (page, selector) => page.evaluate((sel) => {
  const el = document.querySelector(sel);
  if (!el) return { missing: true };
  const before = el.scrollTop;
  const max = el.scrollHeight - el.clientHeight;
  el.scrollTop = max;
  const reached = el.scrollTop > 5 ? "scrolls" : (max <= 2 ? "short" : "STUCK");
  el.scrollTop = before;
  return { reached, max };
}, selector);

const register = async (browser, email) => {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1366, height: 768 });
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".join-card", { timeout: 10000 });
  await clickText(page, "button.link", "Sign in");
  await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].find((b) => b.textContent.trim() === "Create account")?.click());
  await typeIn(page, 'input[type="email"]', email);
  await typeIn(page, 'input[type="password"]', "longenough-1");
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelectorAll(".recovery-codes li").length > 0), { timeout: 15000, what: "recovery codes" });
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Welcome to Your Virtual Office"), { timeout: 20000, what: "wizard" });
  await typeIn(page, 'input[maxlength="60"]', "Sidebar Org");
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "wizard step 2" });
  await clickText(page, "button", "Continue to organization setup");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
  await typeIn(page, 'input[maxlength="60"]', "Core");
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
  await clickText(page, "button", "Skip for now");
  await waitFor(() => page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
  return { ctx, page };
};

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;
    const owner = await register(browser, "sdb" + stamp + "@example.com");
    const page = owner.page;

    // create one org-wide workspace (no team needed), then enter it (the office the sidebar will navigate around)
    await clickText(page, "button", "Create workspace");
    await typeIn(page, "input[maxlength='60']", "HQ");
    await page.evaluate(() => {
      const selects = [...document.querySelectorAll(".dept-form select")];
      const access = selects[selects.length - 1];
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
      setter.call(access, "org");
      access.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await clickText(page, "form.dept-form button.primary", "Set");
    await waitFor(() => page.evaluate(() => document.querySelector(".org-page")?.textContent.includes("HQ")), { timeout: 10000, what: "workspace listed" });
    await clickText(page, "button", "Enter workspace");
    await waitFor(() => page.evaluate(() => document.querySelector(".office-sidebar") !== null), { timeout: 30000, what: "office + sidebar" });
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "socket open" });

    // typography compliance: the DOM must use the sans stack, not Pixelify Sans
    const bodyFont = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
    check("sidebar: body font is the sans stack (not Pixelify)", /Pixelify/i.test(bodyFont) === false, bodyFont);
    const btnFont = await page.evaluate(() => {
      const b = document.querySelector(".office-sidebar button");
      return b ? getComputedStyle(b).fontFamily : "";
    });
    check("sidebar: sidebar buttons are sans", /Pixelify/i.test(btnFont) === false, btnFont);

    // rail collapse: the canvas must re-resize to the new host size (no stale resolution)
    const sizes0 = await page.evaluate(() => {
      const v = window.__tilework.view;
      return { canvas: v.app.screen.width, host: document.querySelector(".stage").clientWidth };
    });
    await clickText(page, ".office-sidebar .rail-toggle", "Collapse sidebar");
    await new Promise((r) => setTimeout(r, 400));
    const sizes1 = await page.evaluate(() => {
      const v = window.__tilework.view;
      return { canvas: v.app.screen.width, host: document.querySelector(".stage").clientWidth };
    });
    check("sidebar: collapsing the rail widens the canvas", sizes1.canvas > sizes0.canvas, JSON.stringify({ sizes0, sizes1 }));
    check("sidebar: canvas resolution matches the host after collapse", Math.abs(sizes1.canvas - sizes1.host) <= 2, JSON.stringify(sizes1));
    await clickText(page, ".office-sidebar .rail-toggle", "Expand sidebar");
    await new Promise((r) => setTimeout(r, 400));

    // navigation contract: office -> dashboard -> refocus holds -> Back -> office -> Forward
    check("sidebar: office dashboard link present", await clickText(page, ".office-sidebar button", "Office dashboard"), "");
    await waitFor(() => page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard renders" });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await new Promise((r) => setTimeout(r, 600));
    check("sidebar: a focus refresh does not yank the dashboard back to the office",
      await page.evaluate(() => document.querySelector(".org-page") !== null), "");
    await page.goBack();
    await waitFor(() => page.evaluate(() => document.querySelector(".stage") !== null && document.querySelector(".org-page") === null), { timeout: 10000, what: "Back returns to the office" });
    await page.goForward();
    await waitFor(() => page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "Forward re-opens the dashboard" });

    // Enter from the dashboard returns to the office (dashNav key cleared before reload).
    // The workspace list loads asynchronously; wait for the button, not just the page shell.
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Enter workspace"), { timeout: 15000 });
    check("sidebar: enter button present", true, "");
    await clickText(page, "button", "Enter workspace");
    await waitFor(() => page.evaluate(() => document.querySelector(".office-sidebar") !== null && document.querySelector(".org-page") === null), { timeout: 30000, what: "Enter returns to the office" });

    // member search: expand MEMBERS, filter to nothing, expect the no-results note.
    // TRAP (regression critic M2): this matcher is dead code today — the section button's
    // textContent begins with the "▾" disclosure glyph, so startsWith("Members") never
    // matches, the ?.click() is a no-op and the members section is simply expanded by
    // default. Converting the ▾/▸ text glyphs to aria-hidden icons would REVIVE the
    // matcher, click the already-expanded section closed, and time out the .sb-search
    // wait below. If that conversion happens, match the label span or click only when
    // the section is collapsed.
    await page.evaluate(() => [...document.querySelectorAll(".office-sidebar .sb-sec-btn")].find((b) => b.textContent.trim().startsWith("Members"))?.click());
    await page.waitForSelector(".sb-search", { timeout: 5000 });
    await typeIn(page, ".sb-search", "zzzz-nobody");
    await waitFor(() => page.evaluate(() => document.querySelector(".sb-scroll")?.textContent.includes("No members match")), { timeout: 5000, what: "search no-results" });
    check("sidebar: member search filters to the no-results note", true, "");

    // scroll probe: the nav column owns its scroll and must not be STUCK
    const scroll = await probe(page, ".sb-scroll");
    check("sidebar: the nav column scrolls (or is short), never STUCK", scroll.reached !== "STUCK", JSON.stringify(scroll));

    // rooms in the CURRENT OFFICE section
    await page.evaluate(() => [...document.querySelectorAll(".office-sidebar .sb-sec-btn")].find((b) => b.textContent.includes("Current office"))?.click());
    const currentRooms = await page.evaluate(() => document.querySelectorAll(".office-sidebar .sb-section:first-child .sb-item").length);
    check("sidebar: CURRENT OFFICE lists the live rooms", currentRooms > 0, String(currentRooms));

    // security (review F1): a same-tab account switch must never paint the old account's
    // directory. Account B is registered through the API for determinism (same endpoints
    // the wizard drives), then lands in its own office with a cold load.
    const bctx = await browser.createBrowserContext();
    const bpage = await bctx.newPage();
    await bpage.setViewport({ width: 1366, height: 768 });
    await bpage.goto(APP + "/", { waitUntil: "domcontentloaded" });
    const email2 = "sdb2" + stamp + "@example.com";
    const api = async (method, path, body) => bpage.evaluate(async ({ method, path, body }) => {
      const r = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      let j = null;
      try { j = await r.json(); } catch { /* empty body */ }
      return { status: r.status, j };
    }, { method, path, body });
    const reg = await api("POST", "/api/auth/register", { name: "User B", email: email2, password: "longenough-1" });
    check("sidebar: account B registered", reg.status === 200, JSON.stringify(reg).slice(0, 120));
    const login = await api("POST", "/api/auth/login", { email: email2, password: "longenough-1" });
    check("sidebar: account B logged in", login.status === 200, String(login.status));
    const org = await api("POST", "/api/orgs", { name: "Other Org" });
    check("sidebar: org B created", org.status === 200, JSON.stringify(org).slice(0, 120));
    const slugB = org.j?.slug ?? "";
    await api("POST", `/api/orgs/${slugB}/onboarding/complete`, {});
    await api("POST", `/api/orgs/${slugB}/workspaces`, { name: "HQ2", access: "org" });
    const entered = await api("POST", `/api/orgs/${slugB}/workspaces/hq2/enter`, {});
    check("sidebar: account B entered its office", entered.status === 200, String(entered.status));
    await bpage.goto(APP + "/", { waitUntil: "domcontentloaded" });
    await waitFor(() => bpage.evaluate(() => document.querySelector(".office-sidebar") !== null), { timeout: 30000, what: "org B office" });
    await waitFor(() => bpage.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "org B socket" });
    const neverOld = () => bpage.evaluate(() => {
      const sb = document.querySelector(".office-sidebar");
      return sb === null || (!sb.textContent.includes("Sidebar Org") && !sb.textContent.includes("HQ") || sb.textContent.includes("HQ2"));
    });
    check("sidebar: account switch never paints the old account's directory (frame 1)", await neverOld(), "");
    await new Promise((r) => setTimeout(r, 400));
    check("sidebar: account switch never paints the old account's directory (settled)", await neverOld(), "");
    await bpage.close(); await bctx.close();

    await page.close(); await owner.ctx.close();
  } finally {
    try { await browser.close(); } catch { /* teardown */ }
  }
  return summary();
}
