// Drawer toggle verification: the ☰ button must open AND close the mobile drawer.
import { check, summary, resetChecks, launch, waitFor, APP } from "../lib.mjs";

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const c = await browser.createBrowserContext();
    const page = await c.newPage();
    await page.setViewport({ width: 390, height: 844 });
    await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("input", { timeout: 15000 });
    await page.type("input", "DrawerProbe");
    await page.click("button.primary");
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "office" });
    await new Promise((r) => setTimeout(r, 800));

    const isOpen = () => page.evaluate(() => document.getElementById("tb-drawer")?.classList.contains("open") ?? false);

    // initial state: closed
    const i0 = await isOpen();
    check("the drawer starts closed", i0 === false, String(i0));

    // open via the ☰ button (trusted click)
    await page.click(".tb-menu");
    await new Promise((r) => setTimeout(r, 300));
    const o1 = await isOpen();
    check("tapping ☰ opens the drawer", o1 === true, String(o1));

    // close via the same button
    await page.click(".tb-menu");
    await new Promise((r) => setTimeout(r, 300));
    const c1 = await isOpen();
    const tapThrough = await page.evaluate(() => {
      const menu = document.querySelector(".tb-menu");
      const r = menu.getBoundingClientRect();
      const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !!el && (el === menu || menu.contains(el));
    });
    check("with the drawer open the ☰ button stays the hit target (tap-through)", tapThrough, "");
    check("tapping ☰ again closes the drawer", c1 === false, String(c1));

    // reopen for a second close cycle (the reported device bug)
    await page.click(".tb-menu");
    await new Promise((r) => setTimeout(r, 300));
    const o2 = await isOpen();
    await page.click(".tb-menu");
    await new Promise((r) => setTimeout(r, 300));
    const c2 = await isOpen();
    check("a second open/close cycle works (the reported phone bug)", o2 === true && c2 === false, `open=${o2} closed=${c2}`);

    await page.close(); await c.close();
  } finally {
    try { await browser.close(); } catch { /* teardown */ }
  }
  return summary();
}
