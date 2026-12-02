# 0021: The office header as an in-flow row and the meeting workspace

Date: 2026-12-01. Status: accepted. Builds on [0020](0020-meeting-video-layer.md)
(the meeting video layer as a sibling of the office viewport), keeping that
architecture intact.

## Context

ADR 0020 made the meeting view a DOM sibling of the office viewport and fixed the
"video mixes with the tilemap" defect class — but the view itself was still a bare
overlay, and the baseline reproduction (two real players, real LiveKit,
`.gauntlet/captures-meeting/`) showed three user-visible defects:

1. **Two control strips interleaved.** `.topbar` was `position: absolute` floating
   over the viewport with `z-index: 41`, while `.meeting` covered the whole
   workspace cell (`inset: 0`) at `z-index: 30`. The office's room name, status and
   admin buttons painted *between* the meeting's own control chips — two toolbars
   for two different experiences in one strip, with no way to tell which buttons
   belonged to the call.
2. **The workspace clipped its own contents.** `.meeting` was a two-row grid
   (`auto 1fr`) whose stage subtree lacked `min-height: 0` chains; video
   min-content pushed the participant rail and the call controls below the box,
   where they were cut off. A call where the controls are not visible is broken by
   definition.
3. **No meeting experience at all.** There was no participant panel, no call-state
   display, and no control bar: mic/camera chips sat in the header, the share chip
   only flipped a UI flag (`state.sharing = true`) without calling
   `MediaManager.setShare` — a control that changed appearance while publishing
   nothing — and a participant with the camera off (the default) rendered as a
   bare dark rectangle with one initials letter. A double-click walk-to on the map
   behind the view also moved the avatar: the view locked held-direction input but
   not the `go` intent.

Writing the acceptance checks for this record surfaced a fourth defect in the
same area: **a newly published track was stolen out of the open view.** The dock
kept rendering under the meeting view, and the dock's `ShareView` mounts a tile
host for any tile with a screen; a host's adoption effect runs whenever it mounts
and moves the one media element per track into itself. Starting a share while the
view was open therefore moved the screen element from the visible stage into the
hidden dock (the stage went blank exactly when someone shared), and every
republished camera carried the same risk.

## Review round: defects the first build still had

The critic pass (frames at 1280×720 and 390×700 plus a code read) and the suite
triage found four more defects in the first workspace build; each fix has a red
check in `meeting-layer.mjs`:

1. **One click from broken (blocker).** Hiding the participant panel in a
   camera-only call let the camera tile keep its 16/10 aspect on the stage: the
   stage overflowed its `minmax(0,1fr)` row and buried the rail and the control
   bar — Leave included — under the video. Screen stages were immune only because
   they carry a `big` bounding class. Any tile on the stage now fills the stage
   box (`aspect-ratio: auto`); camera video covers, a shared screen contains so
   text is never cropped. The same arithmetic had the stage bleeding over the
   rail in the default panel-open state of small viewports.
2. **The layout switcher was dead.** The chips sliced their i18n keys one
   character short and wrote `"peaker"`/`"rid"`/`"ocus"` into the layout state,
   so grid and focus could never render and no chip ever showed pressed. Fixed,
   and the pressed state now describes what is rendered while a share owns the
   stage (speaker pressed), not the stored preference.
3. **Small cruft a person sees:** the camera-off caption collided with the
   tile's name tag in rail-sized tiles (reading "ra off"); a participant left
   alone got an empty rail strip of dead pager arrows; the header's right-side
   actions stacked vertically for lack of a flex rule; and the settings
   dialog's video-limit slider overflowed its grid row by 2 px at phone widths —
   Chromium gives `input[type="range"]` a 2 px UA margin on every side while
   `.field input` sizes it with `width: 100%`, which does not include margins —
   so the modal body scrolled horizontally and the phone audit failed it (a
   five-open probe measured the slider at +2 px on every sample). The side
   margins are zeroed; the vertical rhythm stays.
4. **Pre-existing reds triaged in the same round:** `rooms.mjs` reset its shared
   admin only when a conversation was already live, so an admin reattached
   standing inside a room with consent off formed that room's call the moment
   consent turned on and the whole scenario derailed (identical failure recorded
   at baseline; it aborted two full-suite runs of this round through two more
   races — the auto-open re-gating the reset walk mid-flight, and a session
   reload ending the conversation without moving the server avatar). The final
   reset walks nothing: consent off ends any leftover conversation immediately
   (with consent off a room conversation cannot form), and consent turns on only
   once the admin already stands in Boardroom, so a wrong-room result is
   impossible by construction; `responsive-mobile` had two pre-existing
   phone-audit failures (people-panel action rows overflowing at 390px, the
   admin members table clipping its Remove column and Close button at 320px) —
   fixed with wrapping action rows and a phone members-table layout. `social`
   carried a latent conflict no recorded run could see (every recorded full run
   stopped at `rooms` first): the phone stylesheet hid the whole social-controls
   cluster whenever the panel was open, while the committed scenario taps the
   reaction toggle with the chat sheet open at 390x844. The fix keeps the hide —
   on short viewports the sheet still reaches the controls (320x568: the sheet's
   close button overlaps the Lock room button, a red the first fix attempt drew
   from the phone-320 audit) — and adds a tall-phone exception: at sheet widths
   on viewports at least 720px high, the sheet owns only the bottom band and the
   controls keep the top band of the office main area, so both stay usable
   (390x844: sheet top ~236px vs controls bottom ~139px). `presence` — the
   last scenario tail no recorded run had reached — exposed the same class
   once more: the wave-answer toast renders exactly over the emote row's band
   (both anchor top-center at 12px), so a real coordinate click on the
   Raise-hand chip landed on the toast and the hand never rose (probe
   evidence: elementFromPoint returned the toast; the control click with no
   toast on screen raised the hand). The row now yields below the toast band
   while one is up — the same yield the video dock already applies. Two defects
   the round itself introduced and the audit caught: anchoring the drawer with
   `top: 100%` while
   it stayed a child of `.office` resolved the offset against the office, not
   the header, and dropped the whole phone drawer off-screen — the drawer moved
   inside the header instead (see above), and `drawer-toggle` 5/5 confirms the
   open/close cycle it exists to guard; and the new phone bottom sheet for the
   people/chat panel covered the media bar's bottom band without adding the bar
   to the sheet's hide list (its Enable/mute buttons sat covered under the
   panel, boxes intersecting the chat composer's Send row) — the bar now hides
   with the touch pad and the minimap while the sheet is open (the social
   controls stay visible only on tall phones — the height rule above).

## Decision

- **The office header becomes an in-flow grid row.** `.office` is now
  `grid-template-rows: auto minmax(0, 1fr)`: row 1 is the header (room name,
  connection, status, office actions), row 2 the viewport — and `.office-main` and
  `.meeting-layer` share **row 2**. In flow means the meeting workspace can never
  paint over or interleave with the header in any state, without a z-index game.
  The overlay widgets that used to offset around the floating strip (dock, side
  panel, toast, recording banner, social controls) retarget to the viewport box.
  The header's own stacking (z 41) still wins over map overlays while it is on
  screen.
- **The meeting view becomes a bounded three-row workspace**: header
  (`auto`) / body (`minmax(0, 1fr)`) / control bar (`auto`), with `min-height: 0`
  down the chain, so video min-content can never push the rail or the controls out
  of the box. The header shows the live badge, conversation name, a call-state
  pill (live / connecting / reconnecting / failed), room recordings and the
  layout switcher and back-to-office chip. The body is the stage (speaker, grid or
  pinned focus) plus a participant panel listing every call participant with an
  initials avatar, a You badge, mic/camera/screen flags and a speaking ring. The
  control bar is the meeting's own toolbar: mic, camera, share, participants,
  transcript, leave.
- **Every control bar button performs its real operation.** Mic and camera go
  through `MediaManager.setMic`/`setCam` (store prefs mirror LiveKit, verified by
  the remote side's panel flags); share calls `MediaManager.setShare` and a live
  screen share promotes itself to the stage (speaker layout) with the presenter's
  camera kept in the rail, restoring the previous layout when it ends; transcript
  swaps the body panel; leave withdraws consent — the server drops the leaver from
  the group, which is what stops their capture — and closes the workspace. A tile
  without a published camera shows initials plus a "Camera off" caption, never a
  bare void.
- **The movement lock covers every first-party walk path.** While the workspace is
  open the session drops `go` intents from all sources — the view's `onGoto`
  (map double-click) as it already dropped direction intents, plus
  `session.walkTo`/`goToPerson` (sidebar room rows, people-panel walk/follow):
  the sidebar occupies its own grid column and is never covered by the workspace,
  so an ungated room row would walk the avatar out of the call mid-meeting. The
  server keeps validating every intent it actually receives; the gate only keeps
  the client from sending them.
- **Transient notifications keep their own layer.** Admin announcements, the
  recording banner and toasts moved into a third sibling in the viewport's grid
  cell (`.office-overlays`, z 32 — above the workspace's 30, below the header's
  41), so an opaque call surface never hides them.
- **The phone drawer lives inside the header.** The ≤900px nav drawer used a fixed
  `top: calc(64px + …)` tuned for the old floating strip. The first fix anchored
  it with `position: absolute; top: 100%` while leaving it a child of `.office` —
  which resolved `top: 100%` against the whole office and put the drawer off
  the bottom of the screen, failing the phone audit everywhere. The drawer is
  now a DOM child of the `<header>` (the header keeps `position: relative`):
  `top: 100%` anchors below the header however tall the wrapping header renders,
  and the drawer paints in the header's stacking context, above the workspace.
- **The dock does not render while the workspace is open.** One surface owns the
  tile hosts, so a newly published track can never be adopted out of the stage by
  a hidden host mounting later (defect 4 above). When the workspace closes, the
  dock mounts and its adoption effects run; the explicit re-adopt key from 0020
  stays as belt and braces on the close transition.
- No z-index changes, no portals, no protocol or server changes; the tile
  adoption contract from 0020 is untouched, and `MediaBar` remains the office
  state's control set (its share flow stays a real path and is still covered).

## Consequences

- Performance: none measurable — same DOM scale, one extra grid row in the shell,
  and the workspace is event-driven React exactly as before (no per-frame work).
- Maintenance: two clearly separated experiences with two control sets — office
  (`MediaBar`, in-flow header) and meeting (workspace) — instead of one mixed
  strip. The in-flow header removes the `top: 64px`-style magic offsets that
  coupled overlay widgets to the header's rendered height.
- Install: no new dependencies.
- Verification: `e2e/scenarios/meeting-layer.mjs` asserts header/workshop
  separation, the bounded workspace (every part inside the box, controls fully
  visible — in the panel-open *and* the panel-hidden state, with the stage never
  bleeding over the rail), the participant panel, real mute/camera/share/leave
  operations through the remote side's UI, the camera-off placeholder (caption
  clear of the name tag), the transcript panel, a working layout switcher with
  truthful pressed states during a share, the walk-to lock, the hidden empty
  rail, and keeps every 0020 isolation check green. The checks for interleaved
  strips, clipped controls, the fake share chip, the walk-to leak, the dead
  layout chips and the stage overflow are red on the previous architecture.
  The phone side is verified by `responsive-mobile` (both phone widths, 63
  checks — including the new 800x450 drawer capture) plus `drawer-toggle`
  (the open/close cycle behind the original bug report); `rooms` 21/21 covers
  the scenario-reset fix, and `social` 22/22 covers the tall-phone exception
  that keeps the reaction toggle usable with the chat sheet open. Counts:
  `meeting-layer` 43/43 (final scenario file; 42/42 at the mid-round standalone
  run), `responsive-mobile` 63/63 — the first fully green phone audit on
  record, `social` 22/22 behind `responsive-mobile` (the suite precondition),
  whole suite in `.gauntlet/green-run-final.log`; per-gate detail in
  `.gauntlet/last-gates-manual.log` (the script-owned `last-gates.log` path is
  reserved for `scripts/gauntlet.sh` runs).
