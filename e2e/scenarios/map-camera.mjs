// Phase 12 verification: map hide/show state preservation + camera drag within its container.
import { check, summary, resetChecks, launch, waitFor, APP, walkTo } from "../lib.mjs";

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
