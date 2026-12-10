// Meeting video DOM isolation + the meeting workspace (gauntlet briefs:
// .gauntlet/meeting-layer-separation.md and .gauntlet/meeting-workspace.md).
// Playwright drives two real players through the real controls (consent dialog, meeting
// workspace control bar, share, leave) against a real LiveKit SFU, and asserts that the
// meeting video UI is a DOM sibling of the office viewport — never a descendant of the
// tilemap renderer (.stage / canvas) or of the office workspace (.office-main) — that the
// workspace renders header / stage + participant panel / control bar strictly below the
// in-flow office header, and that its control bar performs the real LiveKit operations
// (mute, camera, share, transcript, leave) — verified through the remote side's UI, which
// only reflects genuinely published state — plus world-camera work (pan, viewport-driven
// zoom) never moving a video.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { check, summary, resetChecks, waitFor, APP } from "../lib.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const shots = path.join(root, ".gauntlet", "captures-meeting");
fs.mkdirSync(shots, { recursive: true });

const CHROME = process.env.CHROME ?? (process.platform === "win32" ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" : "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
const BENIGN = /DataChannel error on (lossy|reliable): User-Initiated Abort|publisher data channel '(DATA_TRACK_)?(LOSSY|RELIABLE)' closed unexpectedly|error reading from signal stream|Cannot close a closed AudioContext/i;
// "Cannot close a closed AudioContext": a LiveKit-client teardown race that fires between
// rapid leave→rejoin cycles (the workspace-leave + re-consent flow runs four conversation
// cycles). Media keeps flowing after every rejoin; recorded as an upstream limitation in
// docs/status.md — not a workspace defect.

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
  page.on("pageerror", (e) => { if (!BENIGN.test(e.message)) logs.push("pageerror: " + e.message); });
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

    // --- 4. video tiles exist and streams flow (local + remote). Entering a room
    // auto-opens the workspace (Teams semantics) and the workspace owns the tiles from the
    // first commit — the dock only exists after "Back to the office" (checked at 10).
    await waitFor(async () => {
      const s = await audit(a);
      return s.dockCount + s.meetingCount === 1 && s.videos.length >= 2 && s.videos.every((v) => v.vw > 0);
    }, { timeout: 30000, what: "the meeting container shows live video tiles" });
    s = await audit(a);
    check("both cameras render as flowing video tiles in the one meeting container",
      s.dockCount + s.meetingCount === 1 && s.videos.length >= 2 && s.videos.every((v) => v.vw > 0),
      JSON.stringify({ docks: s.dockCount, meetings: s.meetingCount, videos: s.videos }));

    // --- 5/6. DOM isolation of that container and its videos (RED on baseline)
    const cInLayer = s.dockCount === 1 ? s.dockInLayer : s.meetingInLayer;
    const cInOffice = s.dockCount === 1 ? s.dockInOffice : s.meetingInOffice;
    const cInStage = s.dockCount === 1 ? s.dockInStage : s.meetingInStage;
    check("the meeting container is a sibling layer of the office viewport, never its child", cInLayer && !cInOffice && !cInStage,
      JSON.stringify({ inLayer: cInLayer, inOffice: cInOffice, inStage: cInStage, dock: s.dockCount }));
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

    // the recordings chip is server-gated (hello cfg.rec): this suite's server runs
    // without TILEWORK_EGRESS_DIR, so the meeting view must not offer recording at all
    check("the recordings chip is hidden when the server has no recording configured",
      await a.page.evaluate(() => !document.querySelector('.meeting-head button.chip[aria-label^="Recordings for"]')),
      "chip rendered without a configured recording backend");

    // --- 7b. meeting input lock (Teams semantics): while the meeting view is open, the
    // world must not take movement (W/A/S/D, arrows) or interact (X) from the keyboard —
    // emotes and hand-raise stay allowed as deliberate social signals. RED until the
    // client lands the lock: that red is this check's purpose (integration turns it
    // green). Real keyboard events, not view.setDirection: the input path is the subject.
    const kbBefore = await a.page.evaluate(() => window.__tilework.view.position());
    await a.page.keyboard.down("KeyW");
    await a.page.waitForTimeout(500);
    await a.page.keyboard.up("KeyW");
    const kbAfter = await a.page.evaluate(() => window.__tilework.view.position());
    await a.page.keyboard.press("x");
    await a.page.waitForTimeout(400);
    const kbDialog = await a.page.evaluate(() => !!document.querySelector(".scrim, .modal"));
    check("while the meeting view is open, W never moves the player and X opens no dialog",
      Math.hypot(kbAfter.x - kbBefore.x, kbAfter.y - kbBefore.y) < 1 && !kbDialog,
      JSON.stringify({ before: kbBefore, after: kbAfter, moved: Math.hypot(kbAfter.x - kbBefore.x, kbAfter.y - kbBefore.y).toFixed(1), dialog: kbDialog }));
    // red-state repair: close whatever the unguarded X opened, through the scrim's own
    // dismissal path, so the scenario's later steps keep running
    await a.page.evaluate(() => { const s = document.querySelector(".scrim"); if (s) s.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    await a.page.waitForTimeout(300);

    // --- 7c. dialog-over-meeting Escape ownership: with a dialog (the shortcuts dialog,
    // opened through its real topbar control) mounted over the meeting view, one Escape
    // must close ONLY the dialog — the meeting view under it stays open. RED until the
    // client lands the modal Escape stack: today both window-level handlers fire.
    await a.page.click('.tb-actions button[aria-label^="Keyboard shortcuts"]');
    await a.page.waitForSelector(".scrim");
    await a.page.keyboard.press("Escape");
    await a.page.waitForTimeout(300);
    const escState = await a.page.evaluate(() => ({ dialog: !!document.querySelector(".scrim"), meeting: !!document.querySelector(".meeting") }));
    check("one Escape closes only the dialog, never the meeting view under it", !escState.dialog && escState.meeting,
      JSON.stringify(escState));
    if (!escState.meeting) {
      // red-state repair: re-open the meeting view through its real dock control
      await a.page.click("button.dock-meet").catch(() => {});
      await a.page.waitForSelector(".meeting", { timeout: 10000 }).catch(() => {});
    }

    // --- workspace structure (docs/decisions/0021): the office header is an in-flow strip
    // ABOVE the viewport row, so the workspace can never interleave with it (the old view
    // painted its control chips between the topbar's); and the workspace renders header /
    // stage + participant panel / control bar with every part inside its box — the old
    // grid let video min-content push the rail and the footer out of the box (clipped).
    const topBox = await a.page.evaluate(() => { const el = document.querySelector(".topbar"); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    s = await audit(a);
    check("the office header sits strictly above the meeting workspace (no interleaved control strips)",
      !!topBox && !!s.meetingBox && topBox.y + topBox.h <= s.meetingBox.y + 1,
      JSON.stringify({ top: topBox, meeting: s.meetingBox }));
    const parts = await a.page.evaluate(() => {
      const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
      return { head: rect(".meeting-head"), stage: rect(".meeting-stage"), people: rect(".meeting-people"), controls: rect(".meeting-controls"), meeting: rect(".meeting") };
    });
    const partsInside = (inner, outer) => !!inner && !!outer && inner.x >= outer.x - 2 && inner.y >= outer.y - 2 && inner.x + inner.w <= outer.x + outer.w + 2 && inner.y + inner.h <= outer.y + outer.h + 2;
    check("the workspace renders header, stage, participant panel and a fully visible control bar",
      partsInside(parts.head, parts.meeting) && partsInside(parts.stage, parts.meeting) && partsInside(parts.people, parts.meeting) &&
      !!parts.controls && parts.controls.h > 30 && parts.controls.y + parts.controls.h <= parts.meeting.y + parts.meeting.h + 2,
      JSON.stringify(parts));
    // The stage must stay BOUNDED in every panel state: with the camera tile's own 16/10
    // aspect it overflowed its minmax(0,1fr) row and buried the rail and the control bar
    // (Leave included) as soon as the participant panel was hidden — one click away in any
    // camera-only call. RED on the first build, found by frame review of that state.
    const stageParts = () => a.page.evaluate(() => {
      const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
      return { stage: rect(".meeting-big"), rail: rect(".meeting-speaker .rail-wrap"), controls: rect(".meeting-controls"), meeting: rect(".meeting") };
    });
    const partsFit = (p) => !!p.stage && !!p.controls && p.controls.h > 30 &&
      p.controls.y + p.controls.h <= p.meeting.y + p.meeting.h + 2 &&
      p.stage.y + p.stage.h <= p.meeting.y + p.meeting.h + 2 &&
      (!p.rail || p.stage.y + p.stage.h <= p.rail.y + 2);
    let sp = await stageParts();
    check("with the panel open the camera stage stays inside its row (never bleeds over the rail)", partsFit(sp), JSON.stringify(sp));
    await a.page.click('.meeting-controls button[aria-label^="Participants"]');
    await a.page.waitForFunction(() => !document.querySelector(".meeting-people"), null, { timeout: 5000 });
    sp = await stageParts();
    check("hiding the participant panel keeps the control bar fully visible and the stage bounded", partsFit(sp), JSON.stringify(sp));
    await a.page.click('.meeting-controls button[aria-label^="Participants"]');
    await a.page.waitForSelector(".meeting-people", { timeout: 5000 });

    // --- the participant panel lists every call participant with a You badge
    const ppl = await a.page.evaluate(() => {
      const rows = [...document.querySelectorAll(".meeting-people .mp-row")];
      return { n: rows.length, you: rows.filter((r) => r.querySelector(".mp-name em")).length, named: rows.map((r) => r.querySelector(".mp-name")?.textContent?.trim()) };
    });
    check("the participant panel lists every call participant with a You badge",
      ppl.n === 2 && ppl.you === 1 && ppl.named.some((n) => n?.includes(a.name)) && ppl.named.some((n) => n?.includes(b.name)),
      JSON.stringify(ppl));

    // --- the control bar performs real operations: muting publishes the change through the
    // SFU, so the REMOTE side's participant panel flips its flag — a local class swap could
    // never produce that.
    await a.page.click('.meeting-controls button[aria-label="Mute"]');
    await a.page.waitForFunction(() => window.__tilework?.state?.mic === false, null, { timeout: 10000 });
    await waitFor(() => b.page.evaluate((name) => [...document.querySelectorAll(".meeting-people .mp-row")]
      .some((r) => r.querySelector(".mp-name")?.textContent?.includes(name) && r.querySelector('.mp-flags span[title="Mute"]')), a.name),
      { timeout: 15000, what: "B sees A's mute flag" });
    check("the control bar mute mutes the real microphone publication (the remote panel flips)", true);
    await a.page.click('.meeting-controls button[aria-label="Unmute"]');
    await waitFor(() => b.page.evaluate((name) => ![...document.querySelectorAll(".meeting-people .mp-row")]
      .some((r) => r.querySelector(".mp-name")?.textContent?.includes(name) && r.querySelector('.mp-flags span[title="Mute"]')), a.name),
      { timeout: 15000, what: "B sees A unmuted" });

    // --- camera off through the control bar: the tile becomes an initials placeholder with
    // an honest caption (never a bare dark void) and the panel shows the camera-off flag.
    await b.page.click('.meeting-controls button[aria-label="Turn camera off"]');
    await b.page.waitForFunction(() => window.__tilework?.state?.cam === false, null, { timeout: 10000 });
    await waitFor(() => a.page.evaluate(() =>
      [...document.querySelectorAll(".meeting .avatar-fallback .cam-note")].some((n) => n.textContent === "Camera off") &&
      !!document.querySelector('.meeting-people .mp-flags span[title="Camera off"]')),
      { timeout: 15000, what: "A sees B's camera-off placeholder and panel flag" });
    check("a camera-off participant is an initials placeholder with a caption, and the panel flags it", true);
    // the caption must stay readable in rail-sized tiles: no intersection with the tile's
    // name tag ("Camera off" used to read "ra off" under the tag)
    const noteHit = await a.page.evaluate(() => {
      const hit = (n, g) => n.x < g.x + g.width && g.x < n.x + n.width && n.y < g.y + g.height && g.y < n.y + n.height;
      return [...document.querySelectorAll(".meeting .avatar-fallback")]
        .map((f) => ({ note: f.querySelector(".cam-note")?.getBoundingClientRect(), tag: f.parentElement?.querySelector(".tag")?.getBoundingClientRect() }))
        .filter((x) => x.note && x.tag)
        .some((x) => hit(x.note, x.tag));
    });
    check("the camera-off caption never collides with the tile's name tag", !noteHit, JSON.stringify({ noteHit }));
    await a.page.screenshot({ path: path.join(shots, "02b-camera-off-placeholder.png") });
    await b.page.click('.meeting-controls button[aria-label="Turn camera on"]');
    await waitFor(() => a.page.evaluate(() => document.querySelectorAll(".meeting .avatar-fallback .cam-note").length === 0 &&
      !document.querySelector('.meeting-people .mp-flags span[title="Camera off"]')),
      { timeout: 15000, what: "B's camera back on" });

    // --- the layout switcher really switches (RED on the first build: the chips sliced the
    // i18n key one character short and wrote "peaker"/"rid"/"ocus" into the layout state, so
    // the grid could never render and no chip ever showed pressed)
    await a.page.click('.meeting-layouts button[aria-label="Grid"]');
    await a.page.waitForSelector(".meeting .meeting-grid", { timeout: 5000 });
    const gridPressed = await a.page.evaluate(() => document.querySelector('.meeting-layouts button[aria-label="Grid"]')?.getAttribute("aria-pressed") === "true");
    check("the Grid control renders the grid layout and shows pressed while it does", gridPressed);
    await a.page.click('.meeting-layouts button[aria-label="Speaker"]');
    await a.page.waitForSelector(".meeting .meeting-speaker", { timeout: 5000 });
    const speakerPressed = await a.page.evaluate(() => document.querySelector('.meeting-layouts button[aria-label="Speaker"]')?.getAttribute("aria-pressed") === "true");
    check("the Speaker control returns the speaker stage and shows pressed", speakerPressed);

    // --- the transcript control swaps the body to the transcript panel (and the participant
    // panel yields while it is up); toggling back restores the stage.
    await a.page.click('.meeting-controls button[aria-label="Transcript"]');
    await a.page.waitForSelector(".meeting .tr-panel", { timeout: 5000 });
    const swap = await a.page.evaluate(() => !document.querySelector(".meeting .meeting-stage") && !document.querySelector(".meeting .meeting-people"));
    check("the transcript control swaps the body to the transcript panel", swap, JSON.stringify({ swap }));
    await a.page.click('.meeting-controls button[aria-label="Transcript"]');
    await a.page.waitForSelector(".meeting .meeting-stage", { timeout: 5000 });

    // --- the workspace locks movement (Teams semantics): a stray double-click walk-to on
    // the map behind the workspace must be refused while it is open (RED on the baseline,
    // which forwarded the go intent).
    const lockPos = await a.page.evaluate(() => window.__tilework.view.position());
    await a.page.evaluate(() => {
      const c = document.querySelector(".stage canvas");
      const r = c.getBoundingClientRect();
      c.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }));
    });
    await a.page.waitForTimeout(700);
    const lockAfter = await a.page.evaluate(() => window.__tilework.view.position());
    check("double-click walk-to is refused while the meeting workspace is open",
      Math.abs(lockAfter.x - lockPos.x) < 6 && Math.abs(lockAfter.y - lockPos.y) < 6, JSON.stringify({ before: lockPos, after: lockAfter }));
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

    // --- 10b. a toast while the dock is mounted (the wave's confirmation toast): the toast
    // band owns the top-center only — with a live dock the emote tray keeps stacking BELOW
    // the dock (ui-refresh #11) and the dock's own upper band stays clickable. Measured with
    // the roster panel closed: the panel-open rule is more specific and would mask the plain
    // dock rule that the toast-yield rule used to beat on source order.
    await a.page.click(`.people .acts button[aria-label="More actions for ${b.name}"]`);
    await waitFor(() => a.page.evaluate((n) => {
      const m = [...document.querySelectorAll(".row-menu.open")].find((x) => x.getAttribute("aria-label") === `More actions for ${n}`);
      return m ? m.offsetParent !== null : false;
    }, b.name), { what: "row menu opens for the wave" });
    await a.page.evaluate((n) => {
      const item = [...document.querySelectorAll(".row-menu button")].find((x) => x.getAttribute("aria-label") === `Wave at ${n}`);
      item?.click();
    }, b.name);
    await a.page.click('.side .close-x');
    await waitFor(() => a.page.evaluate(() => !document.querySelector('.side .panel')), { what: "roster panel closed" });
    const clash = await waitFor(() => a.page.evaluate(() => {
      if (!document.querySelector(".toast") || !document.querySelector(".dock")) return false;
      const tray = document.querySelector(".social-controls")?.getBoundingClientRect();
      const dock = document.querySelector(".dock")?.getBoundingClientRect();
      if (!tray || !dock) return false;
      const w = Math.max(0, Math.min(tray.right, dock.right) - Math.max(tray.left, dock.left));
      const h = Math.max(0, Math.min(tray.bottom, dock.bottom) - Math.max(tray.top, dock.top));
      const probe = document.elementFromPoint(dock.left + 40, Math.min(dock.top + 90, dock.bottom - 8));
      return { area: Math.round(w * h), probe: probe?.closest(".dock") ? "dock" : String(probe?.className ?? probe?.tagName ?? "?").slice(0, 40) };
    }), { what: "toast up while the dock is mounted" });
    check("a toast during a live call never drops the emote tray onto the dock", clash.area === 0 && clash.probe === "dock", JSON.stringify(clash));
    await a.page.locator('.side .tabs [role="tab"]').first().click(); // back to the original panel state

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

    // --- 13a. screen share through the WORKSPACE control bar (state C): the share promotes
    // itself to the stage, the presenter's camera stays in the rail, the remote workspace
    // shows the same stage, and stopping restores the previous layout.
    await a.page.click("button.dock-meet"); // A reopens the workspace via the dock's real chip
    await a.page.waitForSelector(".meeting", { timeout: 10000 });
    await waitFor(async () => {
      const s2 = await audit(a);
      return s2.meetingCount === 1 && s2.videos.length >= 2 && s2.videos.every((v) => v.vw > 0);
    }, { timeout: 15000, what: "A's reopened workspace with videos" });
    await a.page.click('.meeting-controls button[aria-label="Share screen"]');
    await a.page.waitForFunction(() => window.__tilework?.state?.sharing === true, null, { timeout: 20000 });
    await waitFor(() => a.page.evaluate(() => {
      const v = document.querySelector(".meeting-big video");
      return !!v && v.videoWidth > 0 && v.getBoundingClientRect().width > 300 && document.querySelectorAll(".meeting-speaker .rail .gtile").length === 2;
    }), { timeout: 20000, what: "A's workspace stage is the shared screen, camera in the rail" });
    check("the workspace share control publishes a real screen track onto the stage with the presenter's camera in the rail",
      true);
    // the switcher describes what is rendered while the share owns the stage: speaker is
    // pressed (the speaker stage is what the user sees), grid is not — a pressed Grid chip
    // over a speaker view used to claim a layout the screen did not show
    const shareChips = await a.page.evaluate(() => ({
      speaker: document.querySelector('.meeting-layouts button[aria-label="Speaker"]')?.getAttribute("aria-pressed"),
      grid: document.querySelector('.meeting-layouts button[aria-label="Grid"]')?.getAttribute("aria-pressed"),
    }));
    check("while a share owns the stage the layout switcher stays truthful (speaker pressed, grid not)",
      shareChips.speaker === "true" && shareChips.grid === "false", JSON.stringify(shareChips));
    // wait for the REMOTE screen to actually arrive on B's side (B's own camera also fills
    // the stage, so the sharer's panel flag is the arrival signal), then assert the staging
    await waitFor(() => b.page.evaluate((name) => {
      const flag = document.querySelector(".meeting-people .mp-flags span.screen");
      const v = document.querySelector(".meeting-big video");
      return !!flag && (flag.getAttribute("title") ?? "").startsWith(name) && !!v && v.videoWidth > 0;
    }, a.name), { timeout: 20000, what: "B's workspace stages the remote share with the sharer flagged" });
    const bFlag = await b.page.evaluate((name) => {
      const flag = document.querySelector(".meeting-people .mp-flags span.screen");
      return { present: !!flag, title: flag?.getAttribute("title") ?? "", rows: document.querySelectorAll(".meeting-people .mp-row").length };
    }, a.name);
    check("the remote workspace shows the shared screen as its stage and flags the sharer in the panel",
      bFlag.present && bFlag.title.startsWith(a.name) && bFlag.rows === 2, JSON.stringify(bFlag));
    await a.page.screenshot({ path: path.join(shots, "04-workspace-share-stage.png") });
    await b.page.screenshot({ path: path.join(shots, "05-workspace-share-remote.png") });
    await a.page.click('.meeting-controls button[aria-label="Stop sharing"]');
    await a.page.waitForFunction(() => window.__tilework?.state?.sharing === false, null, { timeout: 15000 });
    await waitFor(() => a.page.evaluate(() =>
      !document.querySelector(".share") && document.querySelectorAll(".meeting-speaker .rail .gtile").length === 1 &&
      (() => { const v = document.querySelector(".meeting-big video"); return !!v && v.videoWidth > 0; })()),
      { timeout: 15000, what: "A's stage restored to cameras after stopping the share" });
    check("stopping the workspace share restores the previous layout (stage back to cameras)", true);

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
    // Wait for B's OWN share: the cam-dock PiP renders only while myShare && myCam. A plain
    // ".share" also matches the dock's view of a REMOTE share, which raced this check while
    // A's unpublish was still propagating to B (found red with tile diagnostics).
    await waitFor(() => b.page.$(".cam-dock"), { timeout: 20000, what: "B's own share view with camera PiP" });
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
      JSON.stringify({
        share: shareBox, cam: camBox, pip: camPip, dockInLayer: sh.dockInLayer,
        diag: await b.page.evaluate(() => ({
          shares: document.querySelectorAll(".share").length,
          stateCam: window.__tilework?.state?.cam,
          tiles: (window.__tilework?.media?.getTiles?.() ?? []).map((x) => ({ local: x.local, cam: x.cam, screen: !!x.screen, mic: x.mic })),
        })),
      }));
    // A's workspace is open: with the dock unmounted there is no ShareView on A's side —
    // the workspace stage takes the share over (the dock ShareView path itself is
    // asserted on the sharer below). Stage + rail mean 3 videos: the screen and both cams.
    await waitFor(() => a.page.evaluate(() => document.querySelectorAll(".meeting-speaker .rail .gtile").length === 2 &&
      (() => { const v = document.querySelector(".meeting-big video"); return !!v && v.videoWidth > 0; })()),
      { timeout: 20000, what: "the remote workspace stages the office-bar share" });
    s = await audit(a);
    check("the remote participant sees the shared screen in the meeting layer too", s.meetingCount === 1 && s.videos.length >= 3 && s.videos.every((v) => !v.inStage && !v.inOffice),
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
    await waitFor(() => a.page.evaluate(() => document.querySelectorAll(".meeting-speaker .rail .gtile").length === 1 &&
      (() => { const v = document.querySelector(".meeting-big video"); return !!v && v.videoWidth > 0; })()),
      { timeout: 15000, what: "A's workspace stage returns to cameras after the office-bar share stops" });
    check("the open workspace stage returns to the participant camera after the share stops", true);

    // --- 15. switch rooms: leave Aurora, enter Horizon; the meeting UI must not duplicate or relocate.
    // The workspace locks movement (Teams semantics), so A goes "Back to the office" through
    // its real chip before walking — the flow a real user follows.
    await a.page.click('.meeting-head button[aria-label="Back to the office"]');
    await waitFor(async () => !(await a.page.$(".meeting")), { timeout: 10000, what: "A's workspace closed before walking" });
    const horizon = { x: 45 * T + 8, y: 20 * T + 8 };
    await walkTo(a, horizon.x, horizon.y);
    await walkTo(b, horizon.x + 24, horizon.y + 16);
    await waitFor(async () => (await a.page.evaluate(() => window.__tilework.state.conv))?.name === "Horizon room" &&
      (await b.page.evaluate(() => window.__tilework.state.conv))?.name === "Horizon room", { timeout: 30000, what: "both in Horizon" });
    await waitFor(async () => {
      const s2 = await audit(a);
      return s2.dockCount + s2.meetingCount === 1 && s2.videos.length >= 2 && s2.videos.every((v) => v.vw > 0);
    }, { timeout: 30000, what: "videos flowing in the new room" });
    s = await audit(a);
    check("switching rooms keeps exactly one meeting container, in the meeting layer, videos never in the office tree",
      s.dockCount + s.meetingCount === 1 && (s.dockCount === 1 ? s.dockInLayer && !s.dockInOffice : s.meetingInLayer && !s.meetingInOffice) &&
      s.videos.length >= 2 && s.videos.every((v) => !v.inStage && !v.inOffice),
      JSON.stringify({ docks: s.dockCount, meetings: s.meetingCount, inLayer: s.dockInLayer || s.meetingInLayer, videos: s.videos }));
    await a.page.screenshot({ path: path.join(shots, "06-after-room-switch.png") });

    // --- 16. phone width: both systems stay separated. No escape hatch: whichever
    // container is actually mounted (dock or meeting view) must sit inside the office
    // region with no horizontal overflow — no container at all is a failure that names
    // what was (not) found, not a vacuous pass.
    await a.page.setViewportSize({ width: 390, height: 700 });
    await a.page.waitForTimeout(400);
    s = await audit(a);
    const phoneBox = s.dockCount === 1 ? s.dockBox : s.meetingBox;
    check("at phone width the meeting UI stays in the region with no horizontal overflow",
      s.dockCount + s.meetingCount === 1 && !!phoneBox && s.hOver <= 1 && boxInside(phoneBox, s.officeBox),
      JSON.stringify({ hOver: s.hOver, docks: s.dockCount, meetings: s.meetingCount, container: phoneBox, office: s.officeBox }));
    await a.page.screenshot({ path: path.join(shots, "07-phone-width.png") });
    await a.page.setViewportSize({ width: 1280, height: 720 });
    await a.page.waitForTimeout(400);

    // --- 16a. 800x450: inside the <=900px breakpoint the participant panel is a drawer over
    // the stage (never audited before — the band between the desktop and phone captures)
    await a.page.setViewportSize({ width: 800, height: 450 });
    await a.page.waitForTimeout(400);
    s = await audit(a);
    const drawerInBox = await a.page.evaluate(() => {
      const r = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
      const p = r(".meeting-people"), m = r(".meeting");
      return !!p && !!m && p.x >= m.x - 2 && p.x + p.w <= m.x + m.w + 2 && p.y >= m.y - 2 && p.y + p.h <= m.y + m.h + 2;
    });
    check("at 800x450 the participant panel is a drawer inside the workspace box with no horizontal overflow",
      drawerInBox && s.hOver <= 1, JSON.stringify({ drawerInBox, hOver: s.hOver }));
    await a.page.screenshot({ path: path.join(shots, "06b-800x450-panel-drawer.png") });
    await a.page.setViewportSize({ width: 1280, height: 720 });
    await a.page.waitForTimeout(400);

    // --- 16b. Leave through the workspace control bar: the leaver's call ends for real —
    // consent withdrawn, every media element removed, the SFU room drops them (the remote
    // panel count falls to the remaining participants) — while the other call continues.
    await b.page.click("button.dock-meet").catch(() => {}); // no-op when the room auto-reopened B's workspace
    if (!(await b.page.$(".meeting"))) {
      await b.page.waitForSelector(".meeting", { timeout: 10000 });
    }
    await b.page.click('.meeting-controls button[aria-label="Leave meeting"]');
    await b.page.waitForFunction(() => window.__tilework?.state?.conv === null, null, { timeout: 15000 });
    const bl = await audit(b);
    check("leaving through the workspace ends the call for the leaver (no meeting elements, no videos)",
      bl.dockCount === 0 && bl.meetingCount === 0 && bl.videos.length === 0, JSON.stringify({ dock: bl.dockCount, meeting: bl.meetingCount, videos: bl.videos.length }));
    await waitFor(() => a.page.evaluate(() => document.querySelectorAll(".meeting-people .mp-row").length === 1 &&
      [...document.querySelectorAll(".meeting video")].every((v) => v.videoWidth > 0)),
      { timeout: 20000, what: "the SFU room drops the leaver (A's panel shows one participant)" });
    check("the other participant keeps a live call and sees the leaver gone from the room", true);
    // alone on camera: the rail would be an empty strip of dead pager arrows — it unmounts
    const railGone = await a.page.evaluate(() => !document.querySelector(".meeting .rail-wrap"));
    check("with nobody else on camera the empty rail strip is hidden (no dead pager arrows)", railGone);
    await a.page.screenshot({ path: path.join(shots, "07b-after-leave-meeting.png") });
    // leave withdrew consent, so B walks back in through the real consent controls
    await consentThroughControls(b);
    await waitFor(async () => {
      const s2 = await audit(b);
      return (await b.page.evaluate(() => window.__tilework.state.conv))?.state === "live" && s2.videos.length >= 1 && s2.videos.every((v) => v.vw > 0);
    }, { timeout: 30000, what: "B rejoined the live call with video" });
    await waitFor(() => a.page.evaluate(() => document.querySelectorAll(".meeting-people .mp-row").length === 2),
      { timeout: 15000, what: "A sees B back in the room" });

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
      return s2.dockCount + s2.meetingCount === 1 && s2.videos.length >= 2 && s2.videos.every((v) => v.vw > 0);
    }, { timeout: 30000, what: "rejoined with videos" });
    s = await audit(a);
    const dupVideos = await a.page.evaluate(() => {
      const els = [...document.querySelectorAll(".dock video, .meeting video")].filter((v) => v.isConnected);
      return new Set(els).size !== els.length;
    });
    check("rejoining creates no duplicate video elements or containers", s.dockCount + s.meetingCount === 1 && !dupVideos && s.videos.every((v) => !v.inStage && !v.inOffice),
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
