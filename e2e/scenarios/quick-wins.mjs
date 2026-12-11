// Quick-wins pack: busy expiry, room live marker, reduced motion, update banner.
// One scenario per feature group, driven through the real controls.
import { check, summary, resetChecks, launch, waitFor, walkTo, APP } from "../lib.mjs";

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

    // AC1: a busy preset row through the same real menu; the custom form below re-arms to
    // 1 minute, so the 15-minute preset never delays the expiry wait
    await page.click(".status-menu > .btn");
    await page.evaluate(() => [...document.querySelectorAll("#status-menu button")].find((b) => b.textContent?.includes("Busy for 15 min"))?.click());
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.status === "busy"), { timeout: 10000, what: "preset busy set" });
    const presetChip = await page.evaluate(() => document.querySelector(".status-menu > .btn")?.textContent ?? "");
    check("the preset row arms the chip (Busy for 15 min)", presetChip.includes("Busy · 15 min"), presetChip);

    // F1: custom busy through the real status menu
    await page.click(".status-menu > .btn");
    await page.type("#status-menu .busy-form input", "1");
    await page.click("#status-menu .busy-form button[type=submit]");
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.status === "busy"), { timeout: 10000, what: "busy set" });
    const chip = await page.evaluate(() => document.querySelector(".status-menu > .btn")?.textContent ?? "");
    check("the chip shows the busy countdown", chip.includes("Busy · "), chip);

    await waitFor(() => page.evaluate(() => window.__tilework?.state?.status === "available"), { timeout: 90000, what: "busy expiry flips to available" });
    check("after the minute the server flips the player back", true, "");

    // F2: two people in Aurora with consent share a call; the room row shows the live marker
    const c2 = await browser.createBrowserContext();
    const page2 = await c2.newPage();
    await join(page2, "LiveProbe");
    for (const p of [page, page2]) {
      await p.evaluate(() => window.__tilework.session.setConsent(true));
    }
    // The plan's direction-only walk cannot reach Aurora from the spawn (Aurora sits at
    // y 1-6, the spawn at y 7, and the pattern has no upward leg): navigate with the
    // suite's BFS walkTo over the real solid grid — the same route meeting-layer.mjs
    // drives for this room (tiles 47,3 / 48,4 are clear of the meeting table and chairs).
    const reach = async (u, tx, ty) => {
      try { await walkTo(u, tx, ty); } catch { /* reported by the check below */ }
      return u.page.evaluate(() => window.__tilework?.state?.currentArea === "Aurora room");
    };
    check("both walkers reach Aurora", await reach({ page, name: "BusyProbe" }, 47 * 16 + 8, 3 * 16 + 8)
      && await reach({ page: page2, name: "LiveProbe" }, 48 * 16 + 8, 4 * 16 + 8), "");
    await waitFor(() => page.evaluate(() => !!window.__tilework?.state?.conv), { timeout: 20000, what: "room call forms" });
    // the cc counts ride the at-most-every-2s on-change ac broadcast, so the marker gets
    // that cadence to land before the check reads the sidebar DOM
    const live = await waitFor(() => page.evaluate(() =>
      [...document.querySelectorAll(".sb-item .mb-meta")].some((el) => el.textContent?.includes("call live"))),
      { timeout: 8000, what: "the live marker reaches the sidebar" }).then(() => true).catch(() => false);
    check("the room row shows the live-call marker", live, "");
    // AC2: the accessible name must carry the room name AND the live state, not just the visible meta text
    const aria = await page.evaluate(() =>
      [...document.querySelectorAll(".sb-item")].find((b) => b.getAttribute("aria-label")?.includes("Aurora room"))?.getAttribute("aria-label") ?? "");
    check("the Aurora room row's accessible name says call live", aria.includes("Aurora room") && aria.includes("call live"), aria);

    await page2.evaluate(() => window.__tilework.session.setStatus("busy"));
    // room groups persist for a remaining occupant by design (prox.go dissolves only
    // non-room groups below two members, and the cc test expects the count to drop to 1):
    // the observer's own call ends when she leaves the call too
    await page.evaluate(() => window.__tilework.session.setStatus("busy"));
    await waitFor(() => page.evaluate(() => !window.__tilework?.state?.conv), { timeout: 20000, what: "call ends" });
    const liveGone = await waitFor(() => page.evaluate(() =>
      ![...document.querySelectorAll(".sb-item .mb-meta")].some((el) => el.textContent?.includes("call live"))),
      { timeout: 8000, what: "the live marker leaves the sidebar" }).then(() => true).catch(() => false);
    check("the marker clears when the call ends", liveGone, "");
    await page2.close(); await c2.close();

    // F3: reduced motion — the REAL settings dialog drives the attribute (ac1ebdd's
    // Accessibility row): the override must beat the emulated media query LIVE, without a
    // reload, and the choice must persist across a reload (AC3's persistence clause).
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await waitFor(() => page.evaluate(() => document.documentElement.dataset.motion === "reduced"), { timeout: 5000, what: "auto reduced" });
    // the suite's known-good settings-dialog pattern (signout/media-opt/a11y): click the
    // settings button, wait for the focus-trapped .modal
    await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /settings/i.test(b.getAttribute("aria-label") ?? b.title ?? ""))?.click());
    await waitFor(() => page.evaluate(() => !!document.querySelector(".modal")), { timeout: 10000, what: "settings dialog" });
    await page.select("#motion-select", "off");
    await waitFor(() => page.evaluate(() => document.documentElement.dataset.motion === "full"), { timeout: 5000, what: "off applies live" });
    check("the off override restores full motion", await page.evaluate(() =>
      document.documentElement.dataset.motion === "full" && window.matchMedia("(prefers-reduced-motion: reduce)").matches), "");
    await page.select("#motion-select", "on");
    await waitFor(() => page.evaluate(() => document.documentElement.dataset.motion === "reduced"), { timeout: 5000, what: "on applies live" });
    check("the reduced attribute is set", await page.evaluate(() => document.documentElement.dataset.motion === "reduced"), "");
    await page.keyboard.press("Escape"); // close the focus-trapped modal so it cannot eat later clicks
    await waitFor(() => page.evaluate(() => !document.querySelector(".modal")), { timeout: 5000, what: "settings dialog closed" });
    // AC3 persistence: one reload — the "on" choice survives as "reduced"
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "reload" });
    check("the on choice persists as reduced after reload", await page.evaluate(() => document.documentElement.dataset.motion === "reduced"), "");
    // The emote renders in the Pixi layer (view.showEmote), never a DOM toast: raise the UI
    // toast through its real control instead — the media bar's leave button toasts the
    // disabled hint (consent survived F2 in localStorage, so the button is up).
    await page.click("footer.bar button.round.danger");
    await waitFor(() => page.evaluate(() => !!document.querySelector(".toast")), { timeout: 10000, what: "a toast is up" });
    // .toast ships no keyframes of its own, so pin a known 10s animation on it and read the
    // cascade: the reduced blanket (0.01ms !important) must win over the inline value.
    const dur = await page.evaluate(() => {
      const el = document.querySelector(".toast");
      if (!el) return "missing";
      el.style.animation = "tw-e2e-probe 10s linear infinite";
      const d = getComputedStyle(el).animationDuration;
      el.style.animation = "";
      return d;
    });
    // Chrome normalizes the computed duration to seconds ("1e-05s" for 0.01ms): compare in ms
    const durMs = dur === "missing" ? NaN : parseFloat(dur) * (dur.includes("ms") ? 1 : 1000);
    check("a reduced-motion toast has zero animation", durMs < 1, dur);

    // F4: a client that has seen an old version sees the banner after joining
    const c3 = await browser.createBrowserContext();
    const page3 = await c3.newPage();
    await page3.evaluateOnNewDocument(() => localStorage.setItem("tilework.ver", "oldversion"));
    await join(page3, "UpdateProbe");
    await waitFor(() => page3.evaluate(() => window.__tilework?.state?.updateAvailable === true), { timeout: 10000, what: "update banner" });
    check("the banner renders in the UI", await page3.evaluate(() => !!document.querySelector(".update-banner")), "");
    await page3.evaluate(() => window.__tilework.session.dismissUpdate());
    check("dismiss clears and acknowledges the version", await page3.evaluate(() => window.__tilework?.state?.updateAvailable === false && localStorage.getItem("tilework.ver") === "e2e"), "");
    // a fresh browser (no stored version) never banners
    const c4 = await browser.createBrowserContext();
    const page4 = await c4.newPage();
    await join(page4, "FreshProbe");
    check("a first-seen version stores silently", await page4.evaluate(() => window.__tilework?.state?.updateAvailable === false && localStorage.getItem("tilework.ver") === "e2e"), "");
    await page3.close(); await page4.close(); await c3.close(); await c4.close();

    await page.close(); await c.close();
  } finally {
    try { await browser.close(); } catch { /* teardown */ }
  }
  return summary();
}
