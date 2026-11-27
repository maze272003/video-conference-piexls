// Meeting video DOM isolation (gauntlet brief: .gauntlet/meeting-layer-separation.md).
// Playwright drives two real players through the real controls (consent dialog, meeting
// view close chip, share button) against a real LiveKit SFU, and asserts that the meeting
// video UI is a DOM sibling of the office viewport — never a descendant of the tilemap
// renderer (.stage / canvas) or of the office workspace (.office-main) — and that world
// camera work (pan, viewport-driven zoom) never moves a video.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { check, summary, resetChecks, waitFor, APP } from "../lib.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const shots = path.join(root, ".gauntlet", "captures-meeting");
fs.mkdirSync(shots, { recursive: true });

const CHROME = process.env.CHROME ?? (process.platform === "win32" ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" : "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
const BENIGN = /DataChannel error on (lossy|reliable): User-Initiated Abort|publisher data channel '(DATA_TRACK_)?(LOSSY|RELIABLE)' closed unexpectedly|error reading from signal stream/i;

const T = 16; // tile size, world pixels
/** In-page steer: holds a direction until the avatar reaches (wx, wy). */
const steer = (u, wx, wy, timeoutMs, what) =>
  u.page.evaluate(([wx, wy, timeoutMs]) => new Promise((resolve) => {
    const v = window.__tilework.view;
    const speed = 72;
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
      if (now - t0 > timeoutMs) { v.setDirection(0, 0); resolve({ ok: false, pos: p }); return; }
      v.setDirection(dx, dy);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }), [wx, wy, timeoutMs]).then((r) => { if (!r.ok) throw new Error(what); });

/** BFS over the solid grid, then walk waypoint by waypoint through the real input path. */
async function walkTo(u, tx, ty, { timeout = 60000 } = {}) {
  await waitFor(() => u.page.evaluate(() => window.__tilework?.state?.phase === "play" && !!window.__tilework?.view?.map), { timeout: 15000, what: "map after join" });
  const grid = await u.page.evaluate(() => ({ w: window.__tilework.view.map.w, h: window.__tilework.view.map.h, solid: window.__tilework.view.map.solid }));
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
  if (!prev.has(key(...goal))) throw new Error("no path to " + goal);
  const path = [];
  for (let c = goal; c; c = prev.get(key(...c))) path.unshift(c);
  const t0 = Date.now();
  for (const [cx, cy] of path.slice(1)) {
    await steer(u, cx * T + 8, cy * T + 8, Math.max(1000, timeout - (Date.now() - t0)), "walk timeout to " + [cx, cy] + " (" + u.name + ")");
  }
  await steer(u, tx, ty, 5000, "landing timeout (" + u.name + ")").catch(() => {});
  await u.page.evaluate(() => window.__tilework.view.setDirection(0, 0));
}

async function joinAs(browser, name) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  page.on("console", (m) => { const t2 = m.text(); if (/LiveKit|media|connect|ICE|WebSocket|CSP|Refused/i.test(t2)) console.log("PGCON:", t2.slice(0, 160)); });
  const logs = [];
  page.on("console", (m) => { if (m.type() === "error" && !BENIGN.test(m.text())) logs.push(m.text()); });
  page.on("pageerror", (e) => logs.push("pageerror: " + e.message));
  await page.goto(APP + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("input", { timeout: 10000 });
  await page.fill("input", name);
  await page.click("button.primary");
  await page.waitForFunction(() => window.__tilework?.state?.meId > 0 && window.__tilework.state.conn === "open", null, { timeout: 30000 });
  return { ctx, page, name, logs, id: await page.evaluate(() => window.__tilework.state.meId) };
}

/** Consent through the real controls: bar primary -> dialog checkboxes -> Enable. */
async function consentThroughControls(u) {
  await u.page.click('.bar button.primary');
  await u.page.waitForSelector(".modal .check input");
  await u.page.locator(".modal .check input").nth(0).check();
  await u.page.locator(".modal .check input").nth(1).check();
  await u.page.click(".modal .modal-actions button.primary");
  await u.page.waitForFunction(() => window.__tilework?.state?.consent === true, null, { timeout: 10000 });
}

/** One DOM audit: where do the meeting containers and their videos actually live? */
const audit = (u) => u.page.evaluate(() => {
  const q = (s) => document.querySelector(s);
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; };
  const dock = q(".dock"), meeting = q(".meeting"), layer = q(".meeting-layer"), spot = q(".spotlight-dock");
  const stage = q(".stage"), officeMain = q(".office-main");
  const canvas = stage?.querySelector("canvas");
  const meetingVideos = [...document.querySelectorAll(".dock video, .meeting video, .spotlight-dock video, .cam-dock video, .share video")];
  const inOfficeTree = (el) => !!el?.closest(".office-main");
  const inStageTree = (el) => !!el?.closest(".stage");
  const inLayerTree = (el) => !!el?.closest(".meeting-layer");
  const videoInfo = meetingVideos.map((v) => ({ inStage: inStageTree(v), inOffice: inOfficeTree(v), inLayer: inLayerTree(v), vw: v.videoWidth, ready: v.readyState, w: v.getBoundingClientRect().width }));
  const dockCount = document.querySelectorAll(".dock").length;
  const meetingCount = document.querySelectorAll(".meeting").length;
  const dockVideos = document.querySelectorAll(".dock video").length;
  return {
    dockCount, meetingCount, dockVideos,
    dockInLayer: inLayerTree(dock), dockInOffice: inOfficeTree(dock), dockInStage: inStageTree(dock),
    meetingInLayer: inLayerTree(meeting), meetingInOffice: inOfficeTree(meeting), meetingInStage: inStageTree(meeting),
    spotInLayer: inLayerTree(spot), spotInOffice: inOfficeTree(spot),
    hasLayer: !!layer, hasStage: !!stage, hasCanvas: !!canvas,
    canvasBox: rect(canvas), stageBox: rect(stage), officeBox: rect(officeMain), dockBox: rect(dock), meetingBox: rect(meeting),
    videos: videoInfo,
    videosOutsideMeetingUI: [...document.querySelectorAll("video")].filter((v) => !v.closest(".dock, .meeting, .spotlight-dock, .cam-dock, .share, .modal")).length,
    hOver: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});

const boxesClose = (a, b, tol = 2.5) => !!a && !!b && Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol && Math.abs(a.w - b.w) <= tol && Math.abs(a.h - b.h) <= tol;
const boxInside = (inner, outer, tol = 2.5) => !!inner && !!outer && inner.x >= outer.x - tol && inner.y >= outer.y - tol && inner.x + inner.w <= outer.x + outer.w + tol && inner.y + inner.h <= outer.y + outer.h + tol;

export async function run() {
  resetChecks();
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: [
      "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required",
      "--no-first-run", "--enable-unsafe-swiftshader",
      "--auto-select-desktop-capture-source=Entire screen", "--enable-features=GetDisplayMediaSetAutoSelectAllScreens",
    ],
  });
  try {
    const t = String(Date.now() % 10000);
    const a = await joinAs(browser, "Vid" + t + "a");
    const b = await joinAs(browser, "Vid" + t + "b");

    // --- 1. office boots: tilemap renders, no meeting containers at all
    await waitFor(() => a.page.evaluate(() => !!window.__tilework?.view?.map), { what: "map" });
    let s = await audit(a);
    check("office without a meeting: the tilemap canvas renders", s.hasStage && s.hasCanvas && s.canvasBox.w > 100 && s.canvasBox.h > 100, JSON.stringify(s.canvasBox));
    check("office without a meeting: no dock, no meeting view, no stray video", s.dockCount === 0 && s.meetingCount === 0 && s.videosOutsideMeetingUI === 0, JSON.stringify({ dock: s.dockCount, meeting: s.meetingCount }));
    await a.page.screenshot({ path: path.join(shots, "01-office-no-meeting.png") });

    // --- 2. consent through the real controls
    await consentThroughControls(a);
    await consentThroughControls(b);
    check("consent granted through the real controls (both players)", true);

    // --- 3. walk both into the Aurora room (open access, tiles 45..58 x 1..6)
    const auroraA = { x: 47 * T + 8, y: 3 * T + 8 };
    const auroraB = { x: 48 * T + 8, y: 4 * T + 8 };
    const homeA = await a.page.evaluate(() => window.__tilework.view.position());
    const homeB = await b.page.evaluate(() => window.__tilework.view.position());
    await walkTo(a, auroraA.x, auroraA.y);
    await walkTo(b, auroraB.x, auroraB.y);
    await waitFor(async () => (await a.page.evaluate(() => window.__tilework.state.conv))?.state === "live" &&
      (await b.page.evaluate(() => window.__tilework.state.conv))?.state === "live", { timeout: 20000, what: "conversation live" });
    check("walking into the meeting room forms the live conversation", true);

    // --- 4. video tiles exist and streams flow (local + remote)
    await waitFor(async () => {
      const s = await audit(a);
      return s.dockCount === 1 && s.videos.length >= 2 && s.videos.every((v) => v.vw > 0);
    }, { timeout: 30000, what: "dock tiles with live video" });
    s = await audit(a);
    check("both cameras render as flowing video tiles", s.dockCount === 1 && s.videos.length >= 2 && s.videos.every((v) => v.vw > 0), JSON.stringify(s.videos));

    // --- 5/6. DOM isolation of the dock and its videos (RED on baseline)
    check("the video dock is a sibling layer of the office viewport, never its child", s.dockInLayer && !s.dockInOffice && !s.dockInStage,
      JSON.stringify({ inLayer: s.dockInLayer, inOffice: s.dockInOffice, inStage: s.dockInStage }));
    check("no meeting video descends from the tilemap renderer or office viewport", s.videos.length > 0 && s.videos.every((v) => !v.inStage && !v.inOffice && v.inLayer),
      JSON.stringify(s.videos));

    // --- 7/8/9. the full meeting view (auto-opens on room entry)
    await waitFor(() => a.page.$(".meeting"), { timeout: 10000, what: "meeting view opens on room entry" });
    s = await audit(a);
    check("the meeting view renders in the meeting layer, not inside the office viewport", s.meetingInLayer && !s.meetingInOffice && !s.meetingInStage,
      JSON.stringify({ inLayer: s.meetingInLayer, inOffice: s.meetingInOffice, inStage: s.meetingInStage }));
    check("the meeting view covers exactly the office viewport region", boxesClose(s.meetingBox, s.officeBox), JSON.stringify({ meeting: s.meetingBox, office: s.officeBox }));
    await waitFor(async () => {
      const s2 = await audit(a);
      return s2.videos.length >= 2 && s2.videos.every((v) => v.vw > 0 && v.w > 40);
    }, { timeout: 15000, what: "meeting view videos flowing" });
    s = await audit(a);
    check("meeting view videos flow at full size (not clipped)", s.videos.length >= 2 && s.videos.every((v) => v.vw > 0 && v.w > 40), JSON.stringify(s.videos));
    await a.page.screenshot({ path: path.join(shots, "02-meeting-view-open.png") });

    // --- 10. close the meeting view through its real control; the dock must still show live video
    // (while the meeting view is open its tile hosts own the video elements; closing it must
    // hand them back to the dock's tile hosts, which used to stay empty)
    await a.page.click('.meeting-head button[aria-label="Back to the office"]');
    await waitFor(async () => !(await a.page.$(".meeting")), { timeout: 10000, what: "meeting view closed" });
    await waitFor(async () => {
      const s2 = await audit(a);
      return s2.dockCount === 1 && s2.dockVideos >= 2 && s2.videos.length >= 2 && s2.videos.every((v) => v.vw > 0);
    }, { timeout: 15000, what: "the dock re-adopts its live videos after the meeting view closes" });
    s = await audit(a);
    check("closing the meeting view returns the live videos to the dock, unclipped", s.dockCount === 1 && s.dockVideos >= 2 && s.videos.every((v) => v.vw > 0 && v.w > 40 && !v.inStage && !v.inOffice && v.inLayer),
      JSON.stringify({ dockVideos: s.dockVideos, videos: s.videos }));
    check("the dock stays inside the office viewport region (left of it: the sidebar)", boxInside(s.dockBox, s.officeBox), JSON.stringify({ dock: s.dockBox, office: s.officeBox }));
    await a.page.screenshot({ path: path.join(shots, "03-dock-after-closing-meeting.png") });

    // --- 11. moving the avatar (and with it the world camera) never moves the video dock.
    // Held bursts of 20 frames walk the avatar ~24 px left and right (the room is wider
    // than the excursion) so the camera genuinely follows while the dock must not move.
    const before = (await audit(a)).dockBox;
    await a.page.evaluate(() => new Promise((res) => {
      const v = window.__tilework.view;
      let n = 0;
      const step = () => {
        if (n % 20 === 0) v.setDirection(((n / 20) | 0) % 2 ? -1 : 1, 0);
        if (++n > 160) { v.setDirection(0, 0); res(null); return; }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }));
    const after = (await audit(a)).dockBox;
    check("panning the world camera leaves the dock pixel-identical", boxesClose(before, after, 1), JSON.stringify({ before, after }));

    // --- 12. zoom: the world camera zoom is viewport-driven; the dock must stay in the region
    await a.page.setViewportSize({ width: 980, height: 620 });
    await a.page.waitForTimeout(400);
    s = await audit(a);
    check("viewport-driven zoom keeps the dock inside the office region with no horizontal overflow", boxInside(s.dockBox, s.officeBox) && s.hOver <= 1,
      JSON.stringify({ dock: s.dockBox, office: s.officeBox, hOver: s.hOver }));
    await a.page.setViewportSize({ width: 1280, height: 720 });
    await a.page.waitForTimeout(400);

    // --- 13. screen share + camera picture-in-picture (real controls on the sharer)
    // B's meeting view is still open; close it through its real control so the office bar
    // is the one visible share control — exactly the desktop flow of a user who went back
    // to the office view and starts presenting.
    await b.page.click('.meeting-head button[aria-label="Back to the office"]');
    await waitFor(async () => !(await b.page.$(".meeting")), { timeout: 10000, what: "B's meeting view closed" });
    await waitFor(async () => {
      const s2 = await audit(b);
      return s2.dockCount === 1 && s2.dockVideos >= 2;
    }, { timeout: 15000, what: "B's dock back with videos" });
    await b.page.click('.bar button[aria-label="Share screen"]');
    await waitFor(() => b.page.$(".share"), { timeout: 20000, what: "share view appears" });
    const sh = await audit(b);
    const shareBox = await b.page.evaluate(() => { const el = document.querySelector(".share"); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    const camBox = await b.page.evaluate(() => { const el = document.querySelector(".cam-dock"); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    const camPip = await b.page.evaluate(() => {
      const cam = document.querySelector(".cam-dock");
      if (!cam) return null;
      const r = cam.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { inShare: !!cam.closest(".share"), onTop: !!hit?.closest(".cam-dock") };
    });
    check("the shared screen renders in the meeting layer with its camera PiP on top of it",
      !!shareBox && shareBox.w > 100 && sh.dockInLayer && !sh.dockInOffice && !!camBox && camBox.w > 40 && !!camPip?.inShare && !!camPip?.onTop,
      JSON.stringify({ share: shareBox, cam: camBox, pip: camPip, dockInLayer: sh.dockInLayer }));
    await waitFor(() => a.page.$(".share"), { timeout: 20000, what: "remote share view appears on the other side" });
    s = await audit(a);
    check("the remote participant sees the shared screen in the meeting layer too", (await a.page.$(".share")) !== null && s.videos.every((v) => !v.inStage && !v.inOffice),
      JSON.stringify(s.videos.map((v) => ({ inOffice: v.inOffice, inLayer: v.inLayer, vw: v.vw }))));
    await a.page.screenshot({ path: path.join(shots, "04-share-with-camera-pip.png") });
    await b.page.screenshot({ path: path.join(shots, "05-sharer-view.png") });

    // --- 14. stop sharing: the normal dock grid returns, the PiP is gone
    await b.page.click('.bar button[aria-label="Share screen"]');
    await waitFor(async () => !(await b.page.$(".share")) && !(await a.page.$(".share")), { timeout: 15000, what: "share views gone on both sides" });
    await waitFor(async () => {
      const s2 = await audit(b);
      return s2.dockCount === 1 && s2.dockVideos >= 2 && s2.videos.every((v) => v.vw > 0);
    }, { timeout: 15000, what: "grid restored after the share" });
    const stopped = await audit(b);
    check("stopping the share restores the normal participant grid without a PiP", (await b.page.$(".dock .grid")) !== null && (await b.page.$(".cam-dock")) === null && stopped.videos.every((v) => !v.inStage && !v.inOffice),
      JSON.stringify(stopped.videos.map((v) => ({ inOffice: v.inOffice, vw: v.vw }))));

    // --- 15. switch rooms: leave Aurora, enter Horizon; the meeting UI must not duplicate or relocate
    const horizon = { x: 45 * T + 8, y: 20 * T + 8 };
    await walkTo(a, horizon.x, horizon.y);
    await walkTo(b, horizon.x + 24, horizon.y + 16);
    await waitFor(async () => (await a.page.evaluate(() => window.__tilework.state.conv))?.name === "Horizon room" &&
      (await b.page.evaluate(() => window.__tilework.state.conv))?.name === "Horizon room", { timeout: 30000, what: "both in Horizon" });
    await waitFor(async () => {
      const s2 = await audit(a);
      return s2.dockCount === 1 && s2.videos.length >= 2 && s2.videos.every((v) => v.vw > 0);
    }, { timeout: 30000, what: "videos flowing in the new room" });
    s = await audit(a);
    check("switching rooms keeps exactly one dock, in the meeting layer, videos never in the office tree", s.dockCount === 1 && s.dockInLayer && !s.dockInOffice && s.videos.length >= 2 && s.videos.every((v) => !v.inStage && !v.inOffice),
      JSON.stringify({ docks: s.dockCount, inLayer: s.dockInLayer, videos: s.videos }));
    await a.page.screenshot({ path: path.join(shots, "06-after-room-switch.png") });

    // --- 16. phone width: both systems stay separated
    await a.page.setViewportSize({ width: 390, height: 700 });
    await a.page.waitForTimeout(400);
    s = await audit(a);
    check("at phone width the meeting UI stays in the region with no horizontal overflow", s.hOver <= 1 && boxInside(s.dockBox, s.officeBox) || s.dockCount === 0,
      JSON.stringify({ hOver: s.hOver, dock: s.dockBox, office: s.officeBox }));
    await a.page.screenshot({ path: path.join(shots, "07-phone-width.png") });
    await a.page.setViewportSize({ width: 1280, height: 720 });
    await a.page.waitForTimeout(400);

    // --- 17. leave the room: every meeting element is cleaned up. The room conversation
    // auto-reopened the full meeting view when they entered Horizon (Teams semantics: the
    // meeting view locks movement — session.ts sendInput drops intents while it is open),
    // so a real user first goes "Back to the office" and then walks out. A returns to the
    // spawn, B to the far side of the office — both consented, so standing next to each
    // other would just start a proximity conversation and the room conversation would never end.
    for (const u of [a, b]) {
      if (await u.page.$(".meeting")) {
        await u.page.click('.meeting-head button[aria-label="Back to the office"]');
        await waitFor(async () => !(await u.page.$(".meeting")), { timeout: 10000, what: "meeting view closed before leaving" });
      }
    }
    await walkTo(a, homeA.x, homeA.y);
    await walkTo(b, 30 * T + 8, 9 * T + 8);
    await waitFor(async () => (await a.page.evaluate(() => window.__tilework.state.conv)) === null &&
      (await b.page.evaluate(() => window.__tilework.state.conv)) === null, { timeout: 20000, what: "conversation left" });
    s = await audit(a);
    check("leaving the room removes every meeting element", s.dockCount === 0 && s.meetingCount === 0 && s.videos.length === 0, JSON.stringify({ dock: s.dockCount, meeting: s.meetingCount, videos: s.videos.length }));
    await a.page.screenshot({ path: path.join(shots, "08-after-leaving.png") });

    // --- 18. rejoin: no duplicate containers or videos
    await walkTo(a, auroraA.x, auroraA.y);
    await walkTo(b, auroraB.x, auroraB.y);
    await waitFor(async () => {
      const s2 = await audit(a);
      return s2.dockCount === 1 && s2.videos.length >= 2 && s2.videos.every((v) => v.vw > 0);
    }, { timeout: 30000, what: "rejoined with videos" });
    s = await audit(a);
    const dupVideos = await a.page.evaluate(() => {
      const els = [...document.querySelectorAll(".dock video, .meeting video")].filter((v) => v.isConnected);
      return new Set(els).size !== els.length;
    });
    check("rejoining creates no duplicate video elements or containers", s.dockCount === 1 && s.meetingCount <= 1 && !dupVideos && s.videos.every((v) => !v.inStage && !v.inOffice),
      JSON.stringify({ docks: s.dockCount, meetings: s.meetingCount, dupVideos, videos: s.videos.length }));

    const errs = [...a.logs, ...b.logs];
    check("no console errors", errs.length === 0, errs.slice(0, 2).join(" | "));

    await a.ctx.close();
    await b.ctx.close();
  } finally {
    await browser.close();
  }
  return summary();
}
