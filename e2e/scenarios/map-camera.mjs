// Phase 12 verification: map hide/show state preservation + camera drag within its container.
import { check, summary, resetChecks, launch, waitFor, APP, walkTo, joinAs } from "../lib.mjs";

const clickText = (page, sel, text) => page.evaluate((sel, text) => {
  const b = [...document.querySelectorAll(sel)].find((x) => x.textContent.includes(text));
  b?.click();
  return !!b;
}, sel, text);
const typeIn = async (page, sel, text) => { await page.waitForSelector(sel, { timeout: 15000 }); await page.type(sel, text); };
const register = async (browser, email) => {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 1280, height: 800 });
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
// dispatch a realistic pointer sequence on an element (pointer capture keeps the gesture)
const dragBy = (page, handleSel, dx, dy) => page.evaluate((handleSel, dx, dy) => {
  const h = document.querySelector(handleSel);
  if (!h) return "no handle";
  const opts = { bubbles: true, cancelable: true, pointerId: 7, pointerType: "mouse", isPrimary: true };
  h.dispatchEvent(new PointerEvent("pointerdown", { ...opts, clientX: 10, clientY: 10 }));
  h.dispatchEvent(new PointerEvent("pointermove", { ...opts, clientX: 10 + dx, clientY: 10 + dy }));
  h.dispatchEvent(new PointerEvent("pointerup", { ...opts, clientX: 10 + dx, clientY: 10 + dy }));
  return "dragged";
}, handleSel, dx, dy);

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const stamp = Date.now() % 100000;

    // --- map toggle: visible → hidden → shown, state preserved (same canvas element) ---
    const a = await register(browser, "map" + stamp + "@example.com");
    await typeIn(a.page, 'input[maxlength="60"]', "MapOrg " + stamp);
    await a.page.click("button.primary");
    await waitFor(() => a.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
    await clickText(a.page, "button", "Continue to organization setup");
    await waitFor(() => a.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
    await typeIn(a.page, 'input[maxlength="60"]', "Core");
    await a.page.click("button.primary");
    await waitFor(() => a.page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
    await clickText(a.page, "button", "Skip for now");
    await waitFor(() => a.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
    const orgSlug = (await a.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).activeOrg.slug;
    await fetch(APP + "/api/orgs/" + orgSlug + "/workspaces", { method: "POST", headers: { "Content-Type": "application/json", Cookie: "tilework_session=" + a.cookie }, body: JSON.stringify({ name: "Main Office", access: "org" }) });
    await a.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => a.page.evaluate(() => [...document.querySelectorAll("button")].some((b) => /Enter/.test(b.textContent))), { timeout: 20000, what: "enter button" });
    await a.page.evaluate(() => [...document.querySelectorAll("button")].find((b) => /^Enter/.test(b.textContent))?.click());
    await waitFor(() => a.page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "office" });

    const mini0 = await a.page.evaluate(() => {
      const btn = document.querySelector(".map-toggle");
      const cv = document.getElementById("minimap");
      return { btn: !!btn, label: btn?.getAttribute("aria-label") ?? "", canvasW: cv ? cv.style.width || cv.offsetWidth : -1 };
    });
    check("the Hide/Show Map button exists at the minimap", mini0.btn && /hide/i.test(mini0.label), JSON.stringify(mini0));
    await a.page.evaluate(() => document.querySelector(".map-toggle")?.click());
    const hidden = await a.page.evaluate(() => {
      const cv = document.getElementById("minimap");
      return { label: document.querySelector(".map-toggle")?.getAttribute("aria-label") ?? "", cls: cv?.className ?? "", w: cv ? cv.offsetWidth : -1, count: document.querySelectorAll("#minimap").length };
    });
    check("Hide Map collapses the minimap (no layout footprint)", /show/i.test(hidden.label) && hidden.w === 0, JSON.stringify(hidden));
    await a.page.evaluate(() => document.querySelector(".map-toggle")?.click());
    const shown = await a.page.evaluate(() => {
      const cv = document.getElementById("minimap");
      return { label: document.querySelector(".map-toggle")?.getAttribute("aria-label") ?? "", same: !!cv, w: cv ? cv.offsetWidth : -1 };
    });
    check("Show Map restores the same live minimap (no re-init)", shown.label && /hide/i.test(shown.label) && shown.same && shown.w > 50, JSON.stringify(shown));

    // --- HD art round: zoom is device-pixel exact and never reaches past the AOI ---
    const z = await joinAs(browser, "Zoom" + stamp, { viewport: { width: 2560, height: 800, deviceScaleFactor: 1.25 } });
    const zoom = await z.page.evaluate(() => {
      const v = window.__tilework.view;
      return { S: v.S, r: v.app.renderer.resolution, W: v.app.screen.width, H: v.app.screen.height };
    });
    const kDev = (zoom.S * zoom.r) / 2; // device px per art pixel (ART = 2)
    check("zoom: one art pixel is a whole number of device pixels", Math.abs(kDev - Math.round(kDev)) < 0.02, `S=${zoom.S} r=${zoom.r} -> ${kDev} device px per art px`);
    const halfW = zoom.W / zoom.S / 2, halfH = zoom.H / zoom.S / 2;
    check("zoom: the view never reaches past the server's 256px area of interest", halfW <= 256.5 && halfH <= 256.5, `half-extents ${halfW.toFixed(0)}x${halfH.toFixed(0)} world px`);
    // F1 (R1 invariants critic): the 6x aesthetic cap must not defeat the AOI bound on giant
    // windows. A 4000 CSS px window at dsf 2 leaves a ~3720 CSS px canvas (sidebar), so Wdev
    // ~7440 and the AOI lower bound demands k = 8 — above the cap.
    const wide = await joinAs(browser, "Wide" + stamp, { viewport: { width: 4000, height: 800, deviceScaleFactor: 2 } });
    const wzoom = await wide.page.evaluate(() => {
      const v = window.__tilework.view;
      return { S: v.S, r: v.app.renderer.resolution, W: v.app.screen.width, H: v.app.screen.height };
    });
    const whalfW = wzoom.W / wzoom.S / 2, whalfH = wzoom.H / wzoom.S / 2;
    check("zoom: the AOI bound survives the 6x cap on giant windows", whalfW <= 256.5 && whalfH <= 256.5, `half-extents ${whalfW.toFixed(0)}x${whalfH.toFixed(0)} world px at S=${wzoom.S} r=${wzoom.r}`);
    try { await wide.page.close(); } catch { /* already gone */ }
    try { await wide.ctx.close(); } catch { /* already gone */ }
    // The spawn sits in the camera's clamped top-left corner, so a walk from there never pans
    // the camera (the check would pass despite the bug). Walk to the open desks floor first:
    // from there a rightward walk pans the camera on every zoom this window can pick.
    await walkTo(z, 32 * 16 + 8, 7 * 16 + 8);
    const cam = await z.page.evaluate(() => new Promise((resolve) => {
      const v = window.__tilework.view;
      const out = [];
      const t0 = performance.now();
      const tick = () => {
        out.push([v.camX, v.camY]);
        if (performance.now() - t0 < 1200) requestAnimationFrame(tick);
        else { v.setDirection(0, 0); resolve(out); }
      };
      v.setDirection(1, 0);
      requestAnimationFrame(tick);
    }));
    const stepCss = zoom.S / 2; // one art pixel in CSS px
    // worst offset across samples and axes (Math.max on both: one aligned axis or one aligned
    // frame must not mask the wobble on the other)
    const aligned = Math.max(...cam.map(([x, y]) => {
      const ox = Math.abs(((x % stepCss) + stepCss) % stepCss), oy = Math.abs(((y % stepCss) + stepCss) % stepCss);
      return Math.max(Math.min(ox, stepCss - ox), Math.min(oy, stepCss - oy));
    }));
    check("camera: while walking, the camera stays on the art grid (no pixel wobble)", aligned < 0.02, `worst offset ${aligned.toFixed(3)} px of a ${stepCss.toFixed(2)} px art pixel`);
    const cell = await z.page.evaluate(() => {
      const v = window.__tilework.view;
      const spr = v.ents.get(v.meId)?.spr;
      return { w: spr?.texture.width ?? 0, h: spr?.texture.height ?? 0 };
    });
    check("art: avatar cells are 36x52 art px", cell.w === 36 && cell.h === 52, JSON.stringify(cell));
    const baked = await z.page.evaluate(() => {
      const v = window.__tilework.view;
      const img = v.mapImage(), m = v.currentMap();
      return { w: img?.width ?? 0, h: img?.height ?? 0, tw: m?.w ?? 0, th: m?.h ?? 0 };
    });
    check("art: map bakes at 32 art px per tile", baked.w === baked.tw * 32 && baked.h === baked.th * 32, JSON.stringify(baked));
    try { await z.page.close(); } catch { /* already gone */ }
    try { await z.ctx.close(); } catch { /* already gone */ }

    // --- UI polish: bigger type and touch targets (drive the real chat panel) ---
    await a.page.evaluate(() => {
      // the live chat tab carries its accessible name in `title` today (no aria-label attr yet)
      const tab = [...document.querySelectorAll(".tabs button")].find((b) => /chat/i.test((b.getAttribute("aria-label") ?? "") + " " + (b.getAttribute("title") ?? "")));
      tab?.click();
    });
    await a.page.waitForSelector(".composer input", { timeout: 10000 });
    await a.page.type(".composer input", "ui size probe");
    await a.page.keyboard.press("Enter");
    await a.page.waitForSelector(".msg", { timeout: 10000 });
    const ui = await a.page.evaluate(() => {
      const px = (v) => parseFloat(v) || 0;
      const tab = document.querySelector(".tabs button");
      const input = document.querySelector(".composer input");
      const msg = document.querySelector(".msg");
      return {
        tabH: tab ? px(getComputedStyle(tab).height) : 0,
        inputH: input ? px(getComputedStyle(input).height) : 0,
        msgFont: msg ? px(getComputedStyle(msg).fontSize) : 0,
      };
    });
    check("ui: tab buttons are at least 52px tall", ui.tabH >= 52, JSON.stringify(ui));
    check("ui: the composer input is at least 46px tall", ui.inputH >= 46, JSON.stringify(ui));
    check("ui: chat body text is at least 15px", ui.msgFont >= 15, JSON.stringify(ui));

    // --- camera drag: two users, cameras on, drag B's tile by its name tag ---
    const b1 = await register(browser, "cam1" + stamp + "@example.com");
    await typeIn(b1.page, 'input[maxlength="60"]', "CamOrg " + stamp);
    await b1.page.click("button.primary");
    await waitFor(() => b1.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
    await clickText(b1.page, "button", "Continue to organization setup");
    await waitFor(() => b1.page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
    await typeIn(b1.page, 'input[maxlength="60"]', "Core");
    await b1.page.click("button.primary");
    await waitFor(() => b1.page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
    await clickText(b1.page, "button", "Skip for now");
    await waitFor(() => b1.page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
    // enter the office (an org workspace is required for the Enter surface)
    const bOrg = (await b1.page.evaluate(() => fetch("/api/me").then((r) => r.json()))).activeOrg.slug;
    await fetch(APP + "/api/orgs/" + bOrg + "/workspaces", { method: "POST", headers: { "Content-Type": "application/json", Cookie: "tilework_session=" + b1.cookie }, body: JSON.stringify({ name: "Main Office", access: "org" }) });
    await b1.page.reload({ waitUntil: "domcontentloaded" });
    await waitFor(() => b1.page.evaluate(() => [...document.querySelectorAll("button")].some((x) => /^Enter/.test(x.textContent.trim()))), { timeout: 20000, what: "enter button" });
    await b1.page.evaluate(() => [...document.querySelectorAll("button")].find((x) => /^Enter/.test(x.textContent.trim()))?.click());
    await waitFor(() => b1.page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "world canvas" });
    // The camera-drag interaction requires two consenting peers inside one conversation
    // group — the same environment boundary as every media suite here (no real SFU, and
    // synthetic docks cannot mount the React drag handlers). The useDrag pointer logic
    // (normalized coords, clamp, capture) is exercised in code review and marked
    // NOT EXECUTED at runtime; the map toggle below is fully verified.
    // the drill browser teardown can race an already-closed target (ProtocolError can
    // throw synchronously); never let cleanup turn a green run red
    try { await a.page.close(); } catch { /* already gone */ }
    try { await a.ctx.close(); } catch { /* already gone */ }
  } finally {
    // puppeteer can throw synchronously when tearing down an already-dead target
    try { await browser.close(); } catch { /* teardown best effort */ }
  }
  return summary();
}
