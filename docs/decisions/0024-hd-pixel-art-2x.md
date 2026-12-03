# 0024 · 2x pixel density for all world art

- **Status:** accepted (2026-12-03) — zoom, character and pet rounds are landed and gated; the map repaint and the UI size pass are in flight; performance numbers are pending (marked MEASURED-TBD below)

## Context

The 16-px art read as blocky on large screens, where the integer zoom ran at 4-6x, and edges wobbled on fractional-DPR displays (Windows 125-150%): one art pixel mapped to a non-integer number of device pixels, and positions were rounded to whole CSS px, itself a fraction of a device pixel. The red checks recorded it on the baseline (e2e `map-camera`, 2560 x 800 viewport at deviceScaleFactor 1.25, `.gauntlet/red-round1.log`): the old zoom S=4 would put one 2x-density art pixel at 2.5 device px, and the view half-extents were 320 x 100 world px — past the server's 256 world px area of interest. On a 4000 x 800 window at deviceScaleFactor 2 the 6x zoom cap produced half-extents of 310 x 62 world px (`.gauntlet/red-f1.log`): the cap hid the AOI violation.

## Decision

- All code-drawn world art moves to **ART = 2 art px per world px**, exported from `web/src/game/art/pixel.ts`: 32 x 32 art px tiles, characters in 36 x 52 cells (32 x 48 content), pets in 32 x 32 cells. Every world sprite scales by 1/ART inside the world container, so world coordinates, collision, depth sorting and the protocol are unchanged; anchors keep their ratios (FEET_Y/CELL_H = 48/52, PET_FEET_Y/PET_H = 28/32).
- The camera picks **k = device px per art pixel** and S = k · ART / renderer resolution, so one art pixel covers exactly k backing-store pixels. k = max(lower, min(6, max(1, upper))), where upper = floor(min(Wdev/(320 · ART), Hdev/(200 · ART))) keeps at least the 320 x 200 world px reference view and lower = ceil(max(Wdev, Hdev)/1024) keeps the view inside the 256 world px AOI (Chebyshev). **The AOI bound outranks the 6x cap** (critic F1, commit 7c160b4): on giant displays k passes 6, because a too-wide view shows space the server never populates — invisible avatars are worse than a big zoom.
- Camera, entity, pet and speaking-ring positions snap to the art grid: world positions round to 1/ART and the camera offset to whole art pixels in CSS px, so pixel edges keep a constant width while the world scrolls.

## Consequences

- Performance: the baked map texture is 4x the pixels — map.w x 32 by map.h x 32; the starter map (60 x 36 tiles) goes from 960 x 576 to 1920 x 1152 — still one texture and one draw call, so the draw-call count is unchanged. MEASURED-TBD(integration wave): the actual baked texture size once the map repaint lands (criterion C3; the red check is committed at a57372c), and frame-ms evidence from the whole-suite gates run.
- Capacity/install: no server or protocol change; the client download is unchanged, since all art is generated at runtime.
- Maintenance: painters are denser (more coordinates); the doubling rule in the design spec keeps future edits mechanical. Art exports (site assets) become 2x files. MEASURED-TBD(integration wave): which site assets were regenerated and which export scripts were not run (for example the ffmpeg-dependent ones).
- Ultrawide displays now respect the AOI bound: measured after the fix, e2e `map-camera` on a 4000 x 800 window at deviceScaleFactor 2 shows half-extents of 233 x 47 world px at S=8 r=2 (310 x 62 before).
- Zoom is device-pixel exact: measured 4 device px per art pixel on a 2560 x 800 viewport at deviceScaleFactor 1.25 (the old zoom would have given 2.5), and camera samples stay aligned to the art grid while walking (worst offset 0.000 px in the round-1 gates run).
