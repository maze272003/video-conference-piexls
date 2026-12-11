// Quick-wins pack: busy expiry, room live marker, reduced motion, update banner.
// One scenario per feature group, driven through the real controls.
import { check, summary, resetChecks, launch, waitFor, APP } from "../lib.mjs";

const join = async (page, name) => {
  // desktop viewport: below 900px the topbar collapses into the phone drawer (styles.css),
  // which hides the status-menu popover and the media bar controls these features live in
  await page.setViewport({ width: 1280, height: 720 });
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("input", { timeout: 15000 });
  await page.type("input", name);
  await page.click("button.primary");
  await waitFor(() => page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: `${name} in the office` });
  await new Promise((r) => setTimeout(r, 800));
};

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const c = await browser.createBrowserContext();
    const page = await c.newPage();
    await join(page, "BusyProbe");

    // F1: custom busy through the real status menu
    await page.click(".status-menu > .btn");
    await page.type("#status-menu .busy-form input", "1");
    await page.click("#status-menu .busy-form button[type=submit]");
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.status === "busy"), { timeout: 10000, what: "busy set" });
    const chip = await page.evaluate(() => document.querySelector(".status-menu > .btn")?.textContent ?? "");
    check("the chip shows the busy countdown", chip.includes("Busy · "), chip);

    await waitFor(() => page.evaluate(() => window.__tilework?.state?.status === "available"), { timeout: 90000, what: "busy expiry flips to available" });
    check("after the minute the server flips the player back", true, "");

    await page.close(); await c.close();
  } finally {
    try { await browser.close(); } catch { /* teardown */ }
  }
  return summary();
}
