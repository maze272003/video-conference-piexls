# 0020: The meeting video layer as a sibling of the office viewport

Date: 2026-11-26. Status: accepted.

## Context

Every piece of meeting UI — the video dock (`.dock`), the full meeting view (`.meeting`,
ported into `.office-main` by `VideoDock` through `createPortal` since commit 12533ac),
and the spotlight dock — rendered as an absolutely positioned overlay **inside
`main.office-main`**, the same element that hosts the tilemap renderer (`.stage` + the
PixiJS canvas) and owns its coordinate system, clipping and event handling. That is the
root cause of the reported "meeting video mixes with the tilemap" defect class:

- the meeting video's containing block, scroll clipping and overflow were those of the
  office viewport, so any future transform, zoom or layout work on the tilemap container
  would move or clip meeting video;
- the "fix" in 12533ac moved the gallery with a portal but kept it inside `.office-main`,
  preserving the coupling it meant to remove;
- the portal itself (`dockRef.current?.closest(".office-main")`) tied the meeting view's
  mount point to an implementation detail of the office DOM.

Writing the acceptance scenario for this (`e2e/scenarios/meeting-layer.mjs`) also
surfaced two adjacent latent defects in the same area, both fixed here:

1. **The consent dialog's preview overlapped its own checkboxes.** `.preview` used
   `aspect-ratio: 16/9` with an in-flow `<video>`; in the dialog's grid the auto row
   sized from the video's intrinsic contribution (~108 px with the fake camera) while
   the aspect box rendered 229.5 px tall, so the preview covered the meter, both
   checkboxes and the first select — "Join with the camera on" was not clickable through
   the real UI (no scenario drove the dialog; they all used `session.setConsent`).
2. **Closing the meeting view emptied the dock.** The media manager owns one
   `<video>` element per track; the meeting view's tile hosts adopt (move) those
   elements. When the gallery unmounted, the elements went with it and nothing
   re-ran the dock's adoption effects, leaving the dock with black tiles.

## Decision

- `.office` becomes a two-column CSS grid (`auto minmax(0, 1fr)`) with a single
  `100%` row: sidebar in column 1; **`.office-main` and a new `.meeting-layer` share
  the same grid cell (row 1, column 2)**. Same cell ⇒ identical box by construction,
  with zero JS geometry tracking; the layer is a *sibling* of the office viewport, not
  a descendant, so it never inherits the tilemap's coordinate space, clipping or
  transforms, and an empty layer never affects office layout (it has no in-flow
  content and does not size the grid).
- `VideoDock` and `SpotlightDock` render inside `.meeting-layer` (`OfficeScreen`).
  `VideoDock` returns a fragment: the full meeting view is a direct child of the layer
  (the `createPortal` into `.office-main` is deleted), the dock section its sibling.
  `.meeting { position: absolute; inset: 0 }` now resolves against the layer, which is
  the same box the portal used, so geometry and the z-index ladder
  (topbar 41 > dock pill 45 > meeting 30 > dock 6) are unchanged.
- The layer is `pointer-events: none` with `> * { pointer-events: auto }`: an empty
  layer cannot intercept map input, and every meeting widget keeps its own events.
  Neither the layer nor `.office-main` gets a z-index (neither creates a stacking
  context), so existing paint order is preserved exactly.
- The dock re-adopts its videos when the meeting view closes: `VideoDock` bumps a
  `readopt` key on true→false `meetingOpen` transitions, remounting the dock's tile
  hosts so their adoption effects run again. Opening does not remount, so the meeting
  view always owns the elements while it is open.
- `.preview` in the consent dialog becomes a definite aspect box (percentage padding
  against the dialog's column width, absolutely positioned video): its height no
  longer depends on the camera's intrinsic size at any resolution.

## Consequences

- Performance: none measurable — one extra `div` and one remount of a handful of tile
  hosts per meeting-view close (bounded, event-driven, not per frame).
- Maintenance: `VideoDock` no longer imports `react-dom`/`createPortal`; nothing in
  `web/src` looks up `.office-main` from a ref anymore. Meeting UI code can assume a
  stable, office-independent containing block.
- Install: no new dependencies, no protocol or server changes.
- Verification: `e2e/scenarios/meeting-layer.mjs` (two real players, real LiveKit,
  real consent/share/close controls) asserts the DOM isolation, box equality,
  camera-move invariance, share PiP stacking, room switches and join/leave cleanup
  that this record promises; it is red on the previous architecture and green after it.
