// Presence: waving across the office, raised hands, status notes, dancing, the minimap and the touch pad.
import { check, resetChecks, summary, launch, joinAs, waitFor, walkTo, pos, sleep } from "../lib.mjs";

const read = (u, fn, ...args) => u.page.evaluate(fn, ...args);
const click = (u, text, selector = "button") => u.page.evaluate((text, selector) => {
  const b = [...document.querySelectorAll(selector)].find((x) => x.textContent.trim() === text || x.getAttribute("aria-label") === text);
  b?.click(); return !!b;
}, text, selector);
const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
const toast = (u) => read(u, () => document.querySelector(".toast")?.textContent ?? "");
// The row's "..." overflow menu is a real control surface: a real click on the visible
// button must open a real, visible menu (aria-expanded, rendered) before any item is
// used, and Escape must close it again. The old flow clicked the hidden menuitem
// programmatically, which passed even when the menu could never open.
const moreSel = (name) => `.people .acts button[aria-label="More actions for ${name}"]`;
const menuIsOpen = (u, name) => read(u, (n) => {
  const m = [...document.querySelectorAll(".people .row-menu.open")].find((x) => x.getAttribute("aria-label") === `More actions for ${n}`);
  const b = [...document.querySelectorAll(".people .acts button")].find((x) => x.getAttribute("aria-label") === `More actions for ${n}`);
  return !!m && b?.getAttribute("aria-expanded") === "true" && m.offsetParent !== null;
}, name);
const waveThroughMenu = async (u, name) => {
  await u.page.click(moreSel(name));
  await waitFor(() => menuIsOpen(u, name), { what: "row overflow menu opens" });
  await click(u, "Wave at " + name, ".people button");
  await waitFor(() => read(u, () => !document.querySelector(".people .row-menu.open")), { what: "menu closed by its action" });
};

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const sfx = Date.now() % 10000;
    const a = await joinAs(browser, "Waver" + sfx);
    const b = await joinAs(browser, "Desk" + sfx);
    await walkTo(a, 8 * 16 + 8, 28 * 16 + 8); // social area
    await walkTo(b, 9 * 16 + 8, 6 * 16 + 8); // reception, behind a wall and out of a's area of interest

    // ---- wave, answered by walking over (through the row's overflow menu) ----
    await a.page.click(moreSel(b.name));
    await waitFor(() => menuIsOpen(a, b.name), { what: "row overflow menu opens" });
    check("the row's overflow menu really opens (visible, expanded) before its items are used", true);
    await a.page.keyboard.press("Escape");
    await waitFor(() => read(a, () => !document.querySelector(".people .row-menu.open")), { what: "menu dismissed by Escape" });
    check("Escape dismisses the row's overflow menu", true);
    await waveThroughMenu(a, b.name);
    check("choosing an action from the menu closes it again", true);
    await waitFor(() => read(b, () => !!document.querySelector(".wave-card")), { what: "wave card" });
    check("a wave reaches somebody anywhere in the office", (await read(b, () => document.querySelector(".wave-card").textContent)).includes(a.name));
    await waitFor(async () => (await toast(a)).includes("You waved at"), { what: "wave confirmation" });
    check("the sender is told the wave arrived", true);
    await click(b, "Walk to them", ".wave-card button");
    await waitFor(async () => dist(await pos(a), await pos(b)) < 40 && !(await read(b, () => window.__tilework.view.guided)), { timeout: 30000, what: "walk back to the waver" });
    check("Walk to them runs to the person who waved", true);
    await read(b, () => window.__tilework.session.setStatus("busy"));
    await sleep(2200); // wave cooldown
    await waveThroughMenu(a, b.name);
    await waitFor(async () => (await toast(a)).includes("busy"), { what: "busy answer" });
    check("busy people are not disturbed and the sender learns why", !(await read(b, () => !!document.querySelector(".wave-card"))));
    await read(b, () => window.__tilework.session.setStatus("available"));

    // ---- raised hand (H) and a status note, seen by the other person ----
    await a.page.keyboard.press("h");
    await waitFor(() => read(b, (id) => window.__tilework.state.roster.get(id)?.h === 1 && !!window.__tilework.view.ents.get(id)?.hand, a.id), { what: "hand raised" });
    check("H raises a hand that others see over the avatar and in the roster", true);
    await a.page.keyboard.press("h");
    await waitFor(() => read(b, (id) => !window.__tilework.state.roster.get(id)?.h && !window.__tilework.view.ents.get(id)?.hand, a.id), { what: "hand lowered" });
    check("pressing H again lowers it", true);
    // two quick presses (before the server's echo) are a raise and a lower, not two raises
    await a.page.keyboard.press("h");
    await a.page.keyboard.press("h");
    await sleep(1500);
    check("H pressed twice quickly leaves the hand down", await read(b, (id) => !window.__tilework.state.roster.get(id)?.h, a.id) && await read(a, () => !window.__tilework.state.roster.get(window.__tilework.state.meId)?.h));
    // the on-screen hand button does the same as H
    await a.page.click('.reaction-row button[aria-label^="Raise hand"]');
    await waitFor(() => read(b, (id) => window.__tilework.state.roster.get(id)?.h === 1, a.id), { what: "hand raised by the button" });
    await waitFor(() => a.page.$('.reaction-row button[aria-label^="Lower hand"][aria-pressed="true"]'), { what: "button shows the raised hand" });
    await a.page.click('.reaction-row button[aria-label^="Lower hand"]');
    await waitFor(() => read(b, (id) => !window.__tilework.state.roster.get(id)?.h, a.id), { what: "hand lowered by the button" });
    check("the hand button raises and lowers the hand for others", true);
    // The status menu sits in the topbar's action cluster above 900px and collapses into
    // the ☰ drawer below it (phase 12 responsiveness): at the CI viewport the drawer owns
    // the status controls and the topbar trigger has no box, so a click on the hidden
    // trigger dies. Open the menu through its real control at the current viewport.
    const wide = await read(a, () => window.innerWidth > 900);
    if (wide) {
      await a.page.click(".status-menu > .btn");
    } else {
      await a.page.click(".tb-menu");
      await waitFor(() => a.page.$(".tb-drawer.open .note-form"), { what: "drawer status form" });
    }
    await a.page.type(".note-form input", "Deep work until 4");
    await a.page.click(".note-form button[type=submit]");
    if (!wide) await a.page.click(".tb-menu"); // close the drawer again for the steps below
    await waitFor(() => read(b, (n) => [...document.querySelectorAll(".people .note")].some((el) => el.textContent === n), "Deep work until 4"), { what: "note in people panel" });
    check("a status note set in the status menu shows in everyone's people panel", true);

    // ---- dance (Z) ----
    await a.page.keyboard.press("z");
    await waitFor(() => read(b, (id) => window.__tilework.view.ents.get(id)?.danceUntil > performance.now(), a.id), { what: "dance seen" });
    check("Z makes the avatar dance for the people nearby", true);

    // ---- minimap ----
    await waitFor(() => read(a, () => !!document.querySelector(".minimap canvas") && window.__tilework.state.areaCounts.some((n) => n > 0)), { what: "minimap with counts" });
    const counts = await read(a, () => window.__tilework.state.areaCounts);
    check("the minimap shows head counts per area from the server", counts.reduce((x, y) => x + y, 0) >= 2, JSON.stringify(counts));
    const start = await pos(a);
    // tile (18, 30): same open row as before, but clear of the map-toggle button that sits on
    // the minimap's bottom-left corner (it owns clicks there by design)
    const box = await read(a, () => { const r = document.querySelector(".minimap canvas").getBoundingClientRect(); const m = window.__tilework.view.currentMap(); return { x: r.left + (18.5 * 16) * (r.width / (m.w * 16)), y: r.top + (30.5 * 16) * (r.width / (m.w * 16)) }; });
    await a.page.mouse.click(box.x, box.y);
    await waitFor(async () => { const p = await pos(a); return Math.floor(p.x / 16) === 18 && Math.floor(p.y / 16) === 30; }, { timeout: 20000, what: "minimap walk" });
    check("clicking the minimap runs there", dist(start, await pos(a)) > 16);
    await a.page.keyboard.press("m");

    // ---- keyboard help and an administrator announcement ----
    await a.page.keyboard.press("?");
    await waitFor(() => a.page.$("table.keys"), { what: "shortcuts dialog" });
    await a.page.keyboard.press("Escape");
    check("? opens the keyboard shortcuts and Escape closes them", await read(a, () => !document.querySelector("table.keys")));
    const admin = await joinAs(browser, "Admin", { cookie: ctx.adminCookie });
    await waitFor(() => click(admin, "Admin"), { what: "admin button" });
    await waitFor(() => click(admin, "Announce", '[role="tab"]'), { what: "announce tab" });
    await admin.page.type("#announce-text", "Standup in the Horizon room in 5 minutes");
    await click(admin, "Announce", "form button");
    await waitFor(() => read(a, () => document.querySelector(".announce")?.textContent.includes("Standup in the Horizon room")), { what: "banner for a" });
    await waitFor(() => read(b, () => document.querySelector(".announce")?.textContent.includes("Standup in the Horizon room")), { what: "banner for b" });
    check("an administrator's announcement shows as a banner to everybody online", true);
    await click(a, "Dismiss announcement");
    check("the banner can be dismissed", await read(a, () => !document.querySelector(".announce")));
    const log = await read(admin, () => fetch("/api/admin/audit").then((r) => r.text()));
    check("the activity log records the announcement without its text", log.includes('"announce"') && !log.includes("Standup"));
    await admin.page.keyboard.press("Escape");
    // "m" hides the minimap canvas (the section stays mounted for the show/hide toggle)
    await waitFor(() => a.page.evaluate(() => { const c = document.querySelector(".minimap canvas"); return !!c && (c.classList.contains("hidden") || getComputedStyle(c).display === "none"); }), { what: "M hides the minimap" });
    check("M hides the minimap", true);
    await a.page.keyboard.press("m");

    // ---- touch pad on a phone-sized touch screen ----
    const pctx = await browser.createBrowserContext();
    const phone = await pctx.newPage();
    await phone.emulate({ viewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36" });
    await phone.goto(process.env.TILEWORK_APP + "/", { waitUntil: "domcontentloaded" });
    await phone.waitForSelector("input");
    await phone.type("input", "Phone" + sfx);
    await phone.click("button.primary");
    await waitFor(() => phone.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "phone connected" });
    const pad = await waitFor(() => phone.$(".touchpad .tp-right"), { what: "touch pad" });
    const p0 = await phone.evaluate(() => window.__tilework.view.position());
    const r = await pad.boundingBox();
    await phone.touchscreen.touchStart(r.x + r.width / 2, r.y + r.height / 2);
    await sleep(700);
    await phone.touchscreen.touchEnd();
    await sleep(200);
    const p1 = await phone.evaluate(() => window.__tilework.view.position());
    check("on a touch screen the on-screen pad walks the avatar", p1.x - p0.x > 10, (p1.x - p0.x).toFixed(1) + " px");
    await pctx.close();

    check("no console errors", a.logs.length + b.logs.length === 0, [...a.logs, ...b.logs].join(" | ").slice(0, 300));
  } catch (e) {
    check("scenario completed", false, e.message);
  } finally {
    await browser.close();
  }
  return summary();
}
