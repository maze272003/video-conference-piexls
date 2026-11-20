// quick verification: the three new sign-out surfaces exist and the shared action works
import { check, summary, resetChecks, launch, waitFor, APP } from "../lib.mjs";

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
const register = async (browser, email) => {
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
};

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;
    const u = await register(browser, "so" + stamp + "@example.com");
    // the wizard exposes a way out for the wrong-account case
    check("the onboarding wizard exposes Sign out", await u.page.evaluate(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Sign out")), "");
    // finish the wizard and enter the default office
    await typeIn(u.page, 'input[maxlength="60"]', "SoOrg " + stamp);
    await u.page.click("button.primary");
    await waitFor(() => u.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
    await clickText(u.page, "button", "Continue to organization setup");
    await waitFor(() => u.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
    await typeIn(u.page, 'input[maxlength="60"]', "Core");
    await u.page.click("button.primary");
    await waitFor(() => u.page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
    await clickText(u.page, "button", "Skip for now");
    await waitFor(() => u.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
    // the wizard's Skip-for-now leaves the org office-less; create a workspace then enter it
    const orgSlug = (await u.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).activeOrg.slug;
    await fetch(APP.replace(/:\d+$/, "") + ":18080/api/orgs/" + orgSlug + "/workspaces", { method: "POST", headers: { "Content-Type": "application/json", Cookie: "tilework_session=" + u.cookie }, body: JSON.stringify({ name: "Main Office", access: "org" }) }).catch(() => {});
    await u.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => u.page.evaluate(() => [...document.querySelectorAll("button")].some((b) => /Enter/.test(b.textContent))), { timeout: 20000, what: "enter button" });
    await u.page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /^Enter/.test(b.textContent.trim()))?.click());
    await waitFor(() => u.page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "office connected" });

    // office: settings dialog carries the sign-out button
    await u.page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /settings|gear/i.test(b.getAttribute("aria-label") ?? b.textContent ?? ""))?.click());
    await new Promise((r) => setTimeout(r, 800));
    await u.page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /settings/i.test(b.getAttribute("aria-label") ?? b.title ?? ""))?.click());
    await waitFor(() => u.page.$(".modal"), { timeout: 10000, what: "settings dialog" });
    const settingsInfo = await u.page.evaluate(() => {
      const dlg = document.querySelector("[role=dialog], .modal");
      const btns = dlg ? [...dlg.querySelectorAll("button")].map((b) => b.textContent.trim()) : [];
      return { dialog: !!dlg, hasSignout: btns.includes("Sign out"), btns: btns.slice(0, 12) };
    });
    check("the settings dialog exposes Sign out", settingsInfo.dialog && settingsInfo.hasSignout, JSON.stringify(settingsInfo.btns));
    await u.page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));

    // org switcher: the dropdown ends with a Sign out menu item
    await u.page.evaluate(() => document.querySelector(".org-switcher-btn")?.click());
    const menuHasSignout = await u.page.evaluate(() => [...document.querySelectorAll(".org-menu .org-row")].some((b) => b.textContent.trim() === "Sign out"));
    check("the org switcher menu exposes Sign out", menuHasSignout, "");
    // and it works end to end
    await u.page.evaluate(() => [...document.querySelectorAll(".org-menu .org-row")].find((b) => b.textContent.trim() === "Sign out")?.click());
    await waitFor(() => u.page.evaluate(() => window.__tilework === undefined || !document.querySelector(".office")), { timeout: 15000, what: "signed out" });
    const me = await u.page.evaluate(() => fetch("/api/me").then((r) => r.json()).catch(() => ({})));
    check("clicking Sign out ends the session server-side", me.authenticated === false, JSON.stringify(me.authenticated));
  } finally {
    await browser.close();
  }
  return summary();
}
