// Mobile responsiveness audit (gauntlet brief: .gauntlet/mobile-playwright.md). Playwright
// drives the app with real mobile emulation — isMobile + hasTouch, so `pointer: coarse`
// matches and the touch pad renders (the puppeteer/CDP scenarios cannot emulate that).
// Every surface reached through its real controls at phone sizes (390x844 and 320x568) is
// audited for: horizontal overflow, controls unreachable (off-viewport with no scroller
// able to reveal them), touch targets under 24x24 CSS px (WCAG 2.5.8 floor), overlapping
// tap targets, and buttons that clip their own label. Findings land in
// .gauntlet/mobile-findings.json and screenshots in .gauntlet/captures-mobile/.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { check, summary, resetChecks, waitFor, APP } from "../lib.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const findingsPath = path.join(root, ".gauntlet", "mobile-findings.json");
const shots = path.join(root, ".gauntlet", "captures-mobile");
fs.mkdirSync(shots, { recursive: true });

const BENIGN = /DataChannel error on (lossy|reliable): User-Initiated Abort|publisher data channel '(DATA_TRACK_)?(LOSSY|RELIABLE)' closed unexpectedly|error reading from signal stream/i;

/** In-page audit. Returns a violation list; empty means the surface passes. Exported for probes. */
export async function collect(page, scope) {
  return page.evaluate((scopeSel) => {
    const INTERACTIVE = "button, a[href], a.dept-row, input, select, textarea, [role=button], [role=tab], [role=menuitem], [role=switch], [role=option]";
    const vw = innerWidth, vh = innerHeight, tol = 2;
    const rootEl = (scopeSel && document.querySelector(scopeSel)) || document;
    const visible = (el) => {
      if (!el.getClientRects().length) return false;
      const cs = getComputedStyle(el);
      return cs.visibility !== "hidden" && cs.display !== "none" && cs.pointerEvents !== "none";
    };
    const label = (el) => {
      const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).join(".") : "";
      const name = (el.getAttribute("aria-label") || el.getAttribute("title") || (el.textContent || "").trim()).slice(0, 26);
      return (el.tagName.toLowerCase() + cls + "[" + name + "]").slice(0, 100);
    };
    const rect = (el) => { const r = el.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; };
    const scrollerFor = (el, axis) => {
      for (let n = el.parentElement; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        const scrolls = axis === "x" ? n.scrollWidth > n.clientWidth + 1 : n.scrollHeight > n.clientHeight + 1;
        if (scrolls && /(auto|scroll|overlay)/.test(axis === "x" ? cs.overflowX : cs.overflowY)) return true;
      }
      const de = document.scrollingElement;
      return !!de && (axis === "x" ? de.scrollWidth : de.scrollHeight) > (axis === "x" ? de.clientWidth : de.clientHeight) + 1;
    };
    const out = [];
    const els = [...rootEl.querySelectorAll(INTERACTIVE)].filter(visible);
    for (const el of els) {
      const r = rect(el);
      if (r.w < 1 || r.h < 1) continue;
      // a control that hangs off the screen is fine only if scrolling can reveal it
      if (r.x < -tol || r.y < -tol || r.x + r.w > vw + tol || r.y + r.h > vh + tol) {
        let reachable = false;
        if (scrollerFor(el, r.x < -tol || r.x + r.w > vw + tol ? "x" : "y")) {
          el.scrollIntoView({ block: "nearest", inline: "nearest" });
          const r2 = rect(el);
          reachable = r2.x >= -tol && r2.y >= -tol && r2.x + r2.w <= vw + tol && r2.y + r2.h <= vh + tol;
        }
        if (!reachable) out.push({ kind: "unreachable", el: label(el), rect: r });
      }
      // WCAG 2.5.8 floor: 24x24 CSS px under coarse pointer
      if (Math.min(r.w, r.h) < 23.5) out.push({ kind: "small-target", el: label(el), rect: r });
      // a button must not clip its own label (ellipsis on purpose is allowed)
      if ((el.tagName === "BUTTON" || el.tagName === "A") && getComputedStyle(el).textOverflow !== "ellipsis" && (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2))
        out.push({ kind: "clipped-label", el: label(el), rect: r, content: el.scrollWidth + "x" + el.scrollHeight, box: el.clientWidth + "x" + el.clientHeight });
    }
    // two tap targets must not overlap (a control fully behind another is an overlay, not a conflict)
    for (let i = 0; i < els.length; i++) {
      for (let j = i + 1; j < els.length; j++) {
        const a = els[i], b = els[j];
        if (a.contains(b) || b.contains(a)) continue;
        const ra = rect(a), rb = rect(b);
        if (Math.min(ra.w, ra.h) < 1 || Math.min(rb.w, rb.h) < 1) continue;
        const ix = Math.min(ra.x + ra.w, rb.x + rb.w) - Math.max(ra.x, rb.x);
        const iy = Math.min(ra.y + ra.h, rb.y + rb.h) - Math.max(ra.y, rb.y);
        if (ix > 4 && iy > 4) {
          const inter = ix * iy, smaller = Math.min(ra.w * ra.h, rb.w * rb.h);
          if (inter < smaller * 0.95) out.push({ kind: "overlap", els: [label(a), label(b)], rects: [ra, rb] });
        }
      }
    }
    // a container that scrolls horizontally on a phone is unresponsive design; tables keep
    // 2D scroll per WCAG 1.4.10 — but only the table's own nearest scrolling ancestor is
    // exempt, not every container that happens to have a table somewhere in its subtree
    const tableScrollers = new Set();
    for (const t of (scopeSel ? rootEl : document).querySelectorAll("table")) {
      for (let n = t.parentElement; n; n = n.parentElement) {
        const csn = getComputedStyle(n);
        if (/(auto|scroll|overlay)/.test(csn.overflowX) || /(auto|scroll|overlay)/.test(csn.overflowY)) { tableScrollers.add(n); break; }
      }
    }
    for (const el of (scopeSel ? rootEl : document).querySelectorAll("*")) {
      const cs = getComputedStyle(el);
      if (/(auto|scroll)/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 1 && !tableScrollers.has(el))
        out.push({ kind: "h-scroll", el: label(el) + " scrolls x (" + (el.scrollWidth - el.clientWidth) + "px)", rect: rect(el) });
    }
    return out;
  }, scope ?? null);
}

const allFindings = [];
async function audit(page, vp, surface, scope) {
  // determinism: measure only once the webfont has settled — during the fallback→Pixelify
  // swap the wider fallback metrics made surfaces overflow 11-17px on some runs only
  await page.evaluate(() => document.fonts.ready).catch(() => {});
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const violations = overflow > 1 ? [{ kind: "h-overflow", el: "document", rect: { w: overflow } }, ...(await collect(page, scope))] : await collect(page, scope);
  allFindings.push({ surface, viewport: vp.name, overflow, violations });
  // screenshots are evidence for reviewers; a failed capture must never kill the audit
  for (let i = 0; i < 2; i++) {
    try { await page.screenshot({ path: path.join(shots, `${vp.name}-${surface.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`) }); break; } catch (e) { if (i === 1) console.log("     screenshot failed: " + e.message.split("\n")[0]); }
  }
  check(`${vp.name}: ${surface} has no overflow and no unreachable/small/overlapping/clipped controls`, violations.length === 0,
    violations.slice(0, 4).map((v) => v.kind + " " + (v.el ?? v.els?.join(" vs "))).join(" | "));
  if (violations.length) console.log("     " + violations.map((v) => `${v.kind}: ${v.el ?? v.els?.join(" vs ")} ${JSON.stringify(v.rect ?? v.rects ?? "")}`).slice(0, 2400).join("\n     "));
}

const click = (page, sel, text) => {
  const loc = text === undefined ? page.locator(sel).first() : page.locator(sel, { hasText: text }).first();
  return loc.click();
};

/** Close a dialog through its real affordances: Escape first, then a tap on the scrim.
 *  waitForFunction polls inside the page; lib.mjs's waitFor swallows every exception, so a
 *  transient evaluate error surfaced as a misleading "modal never closed" timeout. */
async function closeModal(page) {
  await page.keyboard.press("Escape").catch(() => {});
  try { await page.waitForFunction(() => !document.querySelector(".modal"), null, { timeout: 2500 }); return "escape"; } catch { /* fall through */ }
  await page.mouse.click(4, 4).catch(() => {});
  await page.waitForFunction(() => !document.querySelector(".modal"), null, { timeout: 4000 });
  return "scrim";
}

/** Playwright port of lib.mjs's walkTo/steer (which passes three evaluate args — puppeteer
 *  syntax Playwright rejects): BFS over the map's solid grid, then hold the real direction
 *  input waypoint by waypoint, the control loop running inside the page on rAF. */
async function walkTo(u, tx, ty, { timeout = 60000 } = {}) {
  const grid = await u.page.evaluate(() => ({ w: window.__tilework.view.map.w, h: window.__tilework.view.map.h, solid: window.__tilework.view.map.solid, deny: [...window.__tilework.view.deny] }));
  const T = 16;
  const p0 = await u.page.evaluate(() => window.__tilework.view.position());
  const start = [Math.floor(p0.x / T), Math.floor(p0.y / T)];
  const goal = [Math.floor(tx / T), Math.floor(ty / T)];
  const key = (x, y) => y * grid.w + x;
  const prev = new Map([[key(...start), null]]);
  const q = [start];
  while (q.length) {
    const [x, y] = q.shift();
    if (x === goal[0] && y === goal[1]) break;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= grid.w || ny >= grid.h || grid.solid[ny][nx] === "1" || prev.has(key(nx, ny))) continue;
      prev.set(key(nx, ny), [x, y]);
      q.push([nx, ny]);
    }
  }
  if (!prev.has(key(...goal))) throw new Error("no path");
  const path = [];
  for (let c = goal; c; c = prev.get(key(...c))) path.unshift(c);
  const t0 = Date.now();
  for (const [cx, cy] of path.slice(1)) {
    await steer(u, cx * T + 8, cy * T + 8, Math.max(1000, timeout - (Date.now() - t0)), "walk timeout to " + [cx, cy] + " (" + u.name + ")");
  }
  // land exactly at the requested pixel inside the goal tile
  await steer(u, tx, ty, 5000, "landing timeout (" + u.name + ")").catch(() => {});
  await u.page.evaluate(() => window.__tilework.view.setDirection(0, 0));
}

async function steer(u, wx, wy, timeoutMs, what) {
  const r = await u.page.evaluate(({ wx, wy, timeoutMs }) => new Promise((resolve) => {
    const v = window.__tilework.view;
    const speed = 72; // world.Config.Speed, px/s
    const t0 = performance.now();
    let last = t0;
    const frame = (now) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      const tol = Math.max(1.5, speed * dt * 0.5);
      const p = v.position();
      const dx = Math.abs(wx - p.x) > tol ? Math.sign(wx - p.x) : 0;
      const dy = Math.abs(wy - p.y) > tol ? Math.sign(wy - p.y) : 0;
      if (!dx && !dy) { v.setDirection(0, 0); resolve({ ok: true }); return; }
      if (now - t0 > timeoutMs) {
        resolve({ ok: false, hidden: document.hidden, conn: window.__tilework.state.conn, pos: p, fps: v.stats.fps });
        return;
      }
      v.setDirection(dx, dy);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }), { wx, wy, timeoutMs });
  if (!r.ok) throw new Error(what + " " + JSON.stringify(r));
}

/** The office as the bootstrap admin, through real controls, at one phone viewport. */
async function officeAudit(ctx, browser, vp, { walk }) {
  const bc = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, isMobile: true, hasTouch: true });
  await bc.addCookies([{ name: "tilework_session", value: ctx.adminCookie, url: APP, httpOnly: true, sameSite: "Lax" }]);
  const page = await bc.newPage();
  const logs = [];
  let done = false; // the context teardown must not count as an unexpected page death
  page.on("crash", () => logs.push("renderer crashed"));
  page.on("close", () => { if (!done) logs.push("page closed"); });
  page.on("console", (m) => { if (m.type() === "error" && !BENIGN.test(m.text())) logs.push(m.text()); });
  page.on("pageerror", (e) => logs.push("pageerror: " + e.message));
  // one broken surface must not hide the findings of the others; failures carry a page dump
  const diag = () => page.evaluate(() => ({
    modals: [...document.querySelectorAll(".modal")].map((m) => m.getAttribute("aria-label")).slice(0, 3),
    drawerOpen: !!document.querySelector("#tb-drawer.open"),
    nt: !!document.querySelector(".nt-panel"),
    active: (document.activeElement?.className || document.activeElement?.tagName || "?").toString().slice(0, 26),
    conn: window.__tilework?.state?.conn ?? "?",
  })).catch((e) => ({ gone: String(e).split("\n")[0].slice(0, 80) }));
  const step = async (name, fn) => {
    try { await fn(); } catch (e) { check(`${vp.name}: ${name} (driving)`, false, String(e.message ?? e).split("\n")[0].slice(0, 150) + " :: " + JSON.stringify(await diag())); }
  };
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await waitFor(() => page.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "office connected (" + vp.name + ")" });
  const coarse = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
  check(`${vp.name}: mobile emulation reports a coarse pointer`, coarse, "");
  check(`${vp.name}: the on-screen touch pad renders for touch input`, await page.evaluate(() => document.querySelectorAll(".touchpad button").length === 5), "");

  await audit(page, vp, "office (map only)");
  // The people-panel audit must be real: this round's phone run passed it with an empty
  // roster (no other member was online, so no row's Locate/Message/More buttons existed
  // to measure — the ux critic caught the vacuous pass). Join a second member through
  // the guest form and keep them online for every office surface below.
  const peerBc = await browser.newContext({ viewport: { width: 390, height: 700 } });
  const peer = await peerBc.newPage();
  await peer.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await peer.waitForSelector("input");
  await peer.fill("input", "Peer " + (Date.now() % 1000));
  await peer.click("button.primary");
  await waitFor(() => peer.evaluate(() => window.__tilework?.state?.conn === "open"), { timeout: 30000, what: "peer connected (" + vp.name + ")" });
  await step("people panel", async () => {
    await click(page, ".tabs button[role=tab] >> nth=0");
    await waitFor(() => page.locator(".panel").count(), { what: "people panel" });
    await audit(page, vp, "people panel");
  });
  await step("chat panel", async () => {
    await click(page, ".tabs button[role=tab] >> nth=1");
    await waitFor(() => page.locator(".chat").count(), { what: "chat panel" });
    await audit(page, vp, "chat panel");
    await click(page, ".tabs button[role=tab] >> nth=1"); // toggles the panel closed
  });

  await step("the ☰ drawer", async () => {
    await click(page, ".tb-menu");
    await waitFor(() => page.locator("#tb-drawer.open").count(), { what: "drawer open" });
    await audit(page, vp, "the ☰ drawer", "#tb-drawer");
    // the drawer's status picker is always expanded: stacked status rows + the note form
    await audit(page, vp, "the status picker inside the drawer", "#tb-drawer .drawer-status");
    await click(page, ".tb-menu[aria-expanded=true]");
  });

  await step("the organization switcher menu", async () => {
    // phones: the switcher lives in the nav drawer's header (the topbar one is hidden)
    await click(page, ".tb-nav");
    await waitFor(() => page.evaluate(() => !!document.querySelector(".office-sidebar.open")), { what: "nav drawer open" });
    await click(page, ".org-switcher-btn");
    await waitFor(() => page.locator(".org-menu").count(), { what: "org switcher menu" });
    await audit(page, vp, "the organization switcher menu", ".org-menu");
    await page.keyboard.press("Escape"); // the drawer itself closes on Escape (§2.6 contract)
    await waitFor(() => page.evaluate(() => !document.querySelector(".office-sidebar.open")), { what: "nav drawer closed" });
  });

  await step("the notification panel", async () => {
    await click(page, ".nt-bell button");
    await waitFor(() => page.locator(".nt-panel").count(), { what: "notification panel" });
    await audit(page, vp, "the notification panel", ".nt-panel");
    await click(page, ".nt-bell button"); // toggle closed (no Escape handling)
  });

  await step("the reaction row", async () => {
    await click(page, ".reaction-toggle");
    await waitFor(() => page.locator(".reaction-row").count(), { what: "reaction row" });
    await audit(page, vp, "the reaction row", ".social-controls");
    await click(page, ".reaction-toggle[aria-expanded=true]");
  });

  await step("the settings dialog", async () => {
    await click(page, ".bar .round.ghost");
    await waitFor(() => page.locator(".modal").count(), { what: "settings dialog" });
    await audit(page, vp, "the settings dialog", ".scrim");
    const how = await closeModal(page);
    if (how !== "escape") console.log(`     note: settings closed via ${how} (Escape did not close it)`);
  });

  await step("the keyboard shortcuts dialog", async () => {
    await click(page, ".tb-menu");
    await click(page, "#tb-drawer button", "keyboard shortcuts");
    await waitFor(() => page.locator(".modal").count(), { what: "shortcuts dialog" });
    await audit(page, vp, "the keyboard shortcuts dialog", ".scrim");
    await closeModal(page);
  });

  await step("the media consent dialog", async () => {
    await click(page, ".bar .primary");
    await waitFor(() => page.locator(".modal").count(), { what: "media dialog" });
    await audit(page, vp, "the media consent dialog", ".scrim");
    await closeModal(page);
  });

  await step("the admin dialog", async () => {
    await click(page, ".tb-menu");
    await click(page, "#tb-drawer button", "Admin");
    await waitFor(() => page.locator(".modal .admin-table").count(), { what: "admin dialog" });
    await audit(page, vp, "the admin dialog (members)", ".scrim");
    await click(page, ".modal [role=tab]", "Invites");
    await waitFor(() => page.locator(".modal .admin-form").count(), { what: "invites tab" });
    await audit(page, vp, "the admin dialog (invites form)", ".scrim");
    await click(page, ".modal .admin-form button", "Create invite link");
    await waitFor(() => page.locator(".modal .admin-table").count(), { what: "invite row" });
    await audit(page, vp, "the admin dialog (invites list)", ".scrim");
    await click(page, ".modal [role=tab]", "Activity");
    await waitFor(() => page.locator(".modal .audit li").count(), { what: "activity" });
    await audit(page, vp, "the admin dialog (activity)", ".scrim");
    await closeModal(page);
  });

  if (!walk) { done = true; await peerBc.close(); await bc.close(); return logs; }

  const u = { page, name: "Admin" };
  await step("the interactive note dialog", async () => {
    await walkTo(u, 4 * 16 + 8, 6 * 16 + 8);
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.nearby?.t === "note"), { what: "nearby note" });
    await page.keyboard.press("x");
    await waitFor(() => page.locator(".object-note").count(), { what: "note dialog" });
    await audit(page, vp, "the interactive note dialog", ".scrim");
    await closeModal(page);
  });

  await step("the whiteboard dialog", async () => {
    // Stand ON the board tile, not the tile below it: the tile below leaves only 8 px
    // of the server's 20 px use-reach (the board box ends at y=256, the tile centre is
    // y=264), and the client's stopping coast — it predicts its own motion while the
    // in-flight input keeps the authoritative position moving up to ~14 px past the
    // release — could push the resting position past the reach while the stale
    // prediction still showed the hint, so the press was silently dropped (the
    // 2026-12-02 green run hit exactly that). On the board tile the distance is 0 in
    // every coast direction, and the server now also tolerates the coast
    // (TestUseToleratesTheStoppingCoast).
    await walkTo(u, 49 * 16 + 8, 15 * 16 + 8);
    await waitFor(() => page.evaluate(() => window.__tilework?.state?.nearby?.t === "whiteboard"), { what: "nearby whiteboard" });
    await page.keyboard.press("x");
    await waitFor(() => page.locator("canvas.whiteboard").count(), { what: "whiteboard" });
    await audit(page, vp, "the whiteboard dialog", ".scrim");
    await closeModal(page);
    await page.waitForFunction(() => !document.querySelector("canvas.whiteboard"), null, { timeout: 8000 });
  });

  await step("the map editor", async () => {
    await click(page, ".tb-menu");
    await click(page, "#tb-drawer button", "Edit office");
    await waitFor(() => page.locator(".editor").count(), { what: "map editor" });
    await audit(page, vp, "the map editor", ".editor");
    await click(page, ".editor button.btn", /close/i);
    await page.waitForFunction(() => !document.querySelector(".editor"), null, { timeout: 8000 });
  });
  done = true;
  await peerBc.close();
  await bc.close();
  return logs;
}

/** Anonymous surfaces: the guest join card and the account screen with both tabs. */
async function anonAudit(browser, vp) {
  const bc = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, isMobile: true, hasTouch: true });
  const page = await bc.newPage();
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await audit(page, vp, "the join screen");
  // exactly one Sign-in control in the join card's tab order: this round shipped two
  // identical "Sign in" links (the keyboard order reached it twice around the name
  // field) — the ux critic caught it; guard it so the duplicate cannot return
  const signIns = await page.evaluate(() =>
    [...document.querySelectorAll(".join-card button, .join-card a")]
      .filter((el) => ((el.getAttribute("aria-label") || el.textContent || "")).trim() === "Sign in").length);
  check(`${vp.name}: the join card offers exactly one Sign-in control`, signIns === 1, signIns + " found");
  // zero vertical scroll on the join page at phone heights too: the <=360px shim keeps
  // Enter reachable (the critic measured 8px of scroll at 320x568; the scroller is .join
  // itself, so measure it, not the document)
  const joinScroll = await page.evaluate(() => {
    const j = document.querySelector(".join");
    return Math.max(
      (document.scrollingElement?.scrollHeight ?? 0) - (document.scrollingElement?.clientHeight ?? 0),
      j ? j.scrollHeight - j.clientHeight : 0,
    );
  });
  check(`${vp.name}: the join screen fits without vertical scroll`, joinScroll <= 0, joinScroll + " px of scroll");
  await click(page, "button.link", "Sign in");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Sign in to Tilework"), { what: "account screen" });
  await audit(page, vp, "the sign-in screen");
  await click(page, "[role=tab]", "Create account");
  await waitFor(() => page.evaluate(() => document.querySelector('[role=tab][aria-selected=true]')?.textContent.trim() === "Create account"), { what: "create tab" });
  await audit(page, vp, "the create-account screen");
  await bc.close();
}

/** Registered owner: onboarding wizard steps, dashboard (+ invite form), team page. 390 only. */
async function orgAudit(browser, vp) {
  const stamp = Date.now() % 100000;
  const bc = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, isMobile: true, hasTouch: true });
  const page = await bc.newPage();
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".join-card", { timeout: 15000 });
  await click(page, "button.link", "Sign in");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Sign in to Tilework"), { what: "account screen" });
  for (let i = 0; i < 6; i++) {
    if (await page.evaluate(() => document.querySelector('[role=tab][aria-selected=true]')?.textContent.trim() === "Create account")) break;
    await click(page, "[role=tab]", "Create account");
    await page.waitForTimeout(300);
  }
  await page.fill('input[type="email"]', "mob" + stamp + "@example.com");
  await page.fill('input[type="password"]', "longenough-1");
  await click(page, "button.primary");
  await waitFor(() => page.evaluate(() => document.querySelectorAll(".recovery-codes li").length > 0), { timeout: 15000, what: "recovery codes" });
  await audit(page, vp, "the recovery codes screen");
  await click(page, "button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Welcome to Your Virtual Office"), { timeout: 20000, what: "wizard" });
  await audit(page, vp, "the wizard (step 1, organization)");
  // the tightest viewport gets a legal worst-case 58-character name: the dashboard must
  // still not overflow or clip it into an unreachable state
  const orgName = vp.w <= 360 ? "The Longest Organization Name That Must Fit A Phone" : "Mobile Org " + stamp;
  await page.fill('input[maxlength="60"]', orgName);
  await click(page, "button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready"), { timeout: 15000, what: "step 2" });
  await audit(page, vp, "the wizard (step 2)");
  await click(page, "button", "Continue to organization setup");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your organization is ready!"), { timeout: 10000, what: "step 3" });
  await audit(page, vp, "the wizard (step 3, team)");
  await page.fill('input[maxlength="60"]', "Core");
  await click(page, "button.primary");
  await waitFor(() => page.evaluate(() => document.querySelector("h1")?.textContent === "Your team is ready!"), { timeout: 10000, what: "step 4" });
  await audit(page, vp, "the wizard (step 4, workspace)");
  await click(page, "button", "Skip for now");
  await waitFor(() => page.evaluate(() => document.querySelector(".org-page") !== null), { timeout: 10000, what: "dashboard" });
  await audit(page, vp, "the organization dashboard");

  if (await page.locator(".org-page button.primary", { hasText: "invite" }).count()) {
    await click(page, ".org-page button.primary", "invite");
    await waitFor(() => page.locator(".modal .dept-form").count(), { what: "invite form" });
    await audit(page, vp, "the dashboard invite form", ".scrim");
    await click(page, ".dept-form button.btn", /close/i);
    await waitFor(() => page.evaluate(() => !document.querySelector(".modal")), { what: "invite dialog closed" });
  }
  if (await page.locator("a.dept-row").count()) {
    await click(page, "a.dept-row >> nth=0");
    // the team link is a hard navigation to /organizations/<org>/teams/<team>
    await waitFor(() => page.evaluate(() => !document.querySelector(".org-page") || location.pathname.includes("/teams/")), { what: "team page" });
    await audit(page, vp, "the team page");
  }
  await bc.close();
}

export async function run(ctx) {
  resetChecks();
  // lib.mjs adds the same flags under CI=1: GitHub's Ubuntu runners forbid the Chrome sandbox
  const args = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required", "--no-first-run", "--enable-unsafe-swiftshader"];
  if (process.env.CI) args.push("--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage");
  const browser = await chromium.launch({ headless: true, args });
  const errLogs = [];
  try {
    const phone = { name: "phone-390", w: 390, h: 844 };
    const small = { name: "phone-320", w: 320, h: 568 };
    // one viewport crashing must not hide the findings of the others
    const phase = async (label, fn) => { try { const r = await fn(); if (Array.isArray(r)) errLogs.push(...r); } catch (e) { check(`${label}: audit phase completed`, false, String(e.message ?? e).split("\n")[0]); } };
    await phase("phone-390 office", () => officeAudit(ctx, browser, phone, { walk: true }));
    await phase("phone-390 anonymous", () => anonAudit(browser, phone));
    await phase("phone-390 org", () => orgAudit(browser, phone));
    await phase("phone-320 office", () => officeAudit(ctx, browser, small, { walk: true }));
    await phase("phone-320 anonymous", () => anonAudit(browser, small));
    await phase("phone-320 org", () => orgAudit(browser, small)); // worst case: 58-char org name
    check("no page errors during the audit", errLogs.length === 0, errLogs.join(" | ").slice(0, 200));
  } finally {
    fs.writeFileSync(findingsPath, JSON.stringify(allFindings, null, 2));
    await browser.close();
  }
  return summary();
}
