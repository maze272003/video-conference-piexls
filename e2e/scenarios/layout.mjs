// Phase 12 cycle 1: measure real scroll/overflow behavior on every route at phone + desktop
// viewports. This is the defect-evidence run BEFORE any layout change.
import { check, summary, resetChecks, launch, waitFor, APP } from "../lib.mjs";

const clickText = (page, sel, text) => page.evaluate((sel, text) => {
  const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(text));
  b?.click();
  return !!b;
}, sel, text);
const typeIn = async (page, sel, text) => { await page.waitForSelector(sel, { timeout: 15000 }); await page.type(sel, text); };
const register = async (browser, email) => {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 844 });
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
// scrollability probe: can the page's scrolling element reach the bottom?
const probe = (page, selector) => page.evaluate((sel) => {
  const el = sel ? document.querySelector(sel) : null;
  const scroller = el ?? document.scrollingElement;
  const before = scroller.scrollTop;
  const max = scroller.scrollHeight - scroller.clientHeight;
  scroller.scrollTop = max;
  const reached = scroller.scrollTop > 5 ? "scrolls" : (max <= 2 ? "short" : "STUCK");
  scroller.scrollTop = before;
  const hOver = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  return { max, reached, hOver, sel: el ? sel : "document" };
}, selector ?? null);

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;
    const owner = await register(browser, "lay" + stamp + "@example.com");

    // wizard step 1 at phone width
    let r = await probe(owner.page, null);
    check("layout: wizard step 1 is scrollable at 390px", r.reached !== "STUCK", JSON.stringify(r));
    check("layout: wizard step 1 has no horizontal overflow", r.hOver <= 1, String(r.hOver));

    // complete the wizard: org + team, skip workspace
    await typeIn(owner.page, 'input[maxlength="60"]', "Layout Org " + stamp);
    await owner.page.click("button.primary");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
    r = await probe(owner.page, null);
    check("layout: wizard step 2 is scrollable at 390px", r.reached !== "STUCK", JSON.stringify(r));
    await clickText(owner.page, "button", "Continue to organization setup");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
    await typeIn(owner.page, 'input[maxlength="60"]', "Core");
    await owner.page.click("button.primary");
    await waitFor(() => owner.page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
    r = await probe(owner.page, null);
    check("layout: wizard step 4 is scrollable at 390px", r.reached !== "STUCK", JSON.stringify(r));
    await clickText(owner.page, "button", "Skip for now");
    await waitFor(() => owner.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });

    // dashboard at phone width: the defect report says this page cannot scroll
    r = await probe(owner.page, ".org-page");
    check("layout: the dashboard can scroll when content exceeds the viewport", r.reached !== "STUCK", JSON.stringify(r));
    check("layout: the dashboard has no horizontal overflow at 390px", r.hOver <= 1, String(r.hOver));
    // reachability: the bottom action (create department) is reachable by scrolling
    const deptReachable = await owner.page.evaluate(() => {
      const b = [...document.querySelectorAll("button")].find((x) => x.textContent.includes("Create department"));
      if (!b) return "missing";
      b.scrollIntoView({ block: "center" });
      const rect = b.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= window.innerHeight ? "visible" : "clipped";
    });
    check("layout: the bottom dashboard action is reachable", deptReachable === "visible", deptReachable);

    // desktop must behave identically
    await owner.page.setViewport({ width: 1440, height: 900 });
    r = await probe(owner.page, ".org-page");
    check("layout: the dashboard behaves the same at desktop", r.reached !== "STUCK" && r.hOver <= 1, JSON.stringify(r));

    await owner.page.close(); await owner.ctx.close();
  } finally {
    await browser.close();
  }
  return summary();
}
