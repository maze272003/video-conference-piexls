# 0023: Two window styles and the dock layout contracts

Date: 2026-12-02. Status: accepted.
Builds on [0021](0021-office-header-and-meeting-workspace.md) (the in-flow header and
the meeting workspace) and [0022](0022-graceful-shutdown-via-stdin.md), keeping that
architecture intact.

## Context

The 2026-12-01 UI review walked the product at 1440, 1024 and 390 widths and recorded
16 findings (the full list and the red baselines are in the round brief,
`.gauntlet/ui-refresh.md`). Behind most of them sat two structural choices:

1. **One window skin for every dialog.** Every modal used the game's GBA window style —
   dark, beveled, tall chrome — including account and system flows (sign-in, onboarding,
   organization dashboard, sign-out confirmation) that have nothing to do with the game
   world. The join screen made the problem worst: the avatar editor was fully expanded
   before joining, which pushed the primary "Enter" action below the fold at phone
   heights (baseline red: button top 1616 px at 390×844, 1338 px at 1440×900).
2. **No contract between the video dock and the widgets around it.** During a
   conversation the dock grows from the top-left of the office-main cell while the emote
   tray anchors at the top-center and the people/chat panel docks at the right. With the
   people panel open the dock overlapped the emote tray by 33,480 px² (measured, baseline
   red); the first fix attempt still left 4,092 px² with the panel closed and 12,616 px²
   plus a covered minimap at phone widths. And a third collision stayed invisible until
   the gates ran at the CI viewport: at 701–968 px the dock's right edge ran *under* the
   open panel (z-index 7 vs the dock's 6), so real clicks on the dock's share controls
   landed on the panel's roster rows — the rooms e2e scenario caught the Expand chip
   exactly so at 800×450 (probe: `elementFromPoint` at the chip returned the panel's
   `<li>`; a DOM click on the chip still expanded the share, proving the handler fine
   and the hit-testing stolen).

The rest of the round: raw pet names in a user-facing selector (13 missing i18n keys),
a status menu that ignored outside clicks and open modals, 1.7:1 drawer text contrast,
a 206 px minimap on phones, chat and people panels with no empty state and no close
control, 24 px clipped action targets in the people panel, a members table that
overflowed at 356 px, editor actions with no undo and no confirmation for deleting a
room, and "CURRENT OFFICE — OFFICE" duplicated copy in the sidebar.

## Decision

- **Two window styles on one `Modal`.** The modal component (focus trap, Escape, and the
  new `tilework:modal-open` event) takes a variant: `.modal.game` keeps the GBA window
  style for in-world surfaces (settings, map editor, administration, meeting),
  `.modal.system` is a light paper style for account and system flows. The status menu
  listens for `tilework:modal-open` and dismisses itself — a control surface never stays
  open behind a modal.
- **The dock publishes its height; the widgets stack under it.** `VideoDock` measures
  itself with a `ResizeObserver` on a callback ref (chained with the existing `dockRef`)
  and writes `--dock-h` on the root element. The social cluster positions with
  `top: min(calc(24px + var(--dock-h, 64px)), calc(100% - 230px))` on desktop (≥701 px)
  and the phone tray uses the same variable below the dock; on phones the minimap hides
  while a dock exists (`:has(.dock)`). One CSS custom property write per resize — no
  per-frame work, no React involvement (invariant 7 holds). The toast band gets the
  same yield from the other side: while a toast is up and no dock is mounted the social
  cluster sits below it (`.office:has(.toast):not(:has(.dock)) .social-controls
  { top: 68px }`), so a real click on a chip can never land on the toast — the presence
  audit caught the Raise-hand chip exactly so (both anchored top-center at 12 px). The
  no-dock guard came out of the critic round: unguarded, the toast rule beat the
  dock-stacking rule on source order and dropped the tray onto the live dock (on phones
  under it and unclickable) for every toast's lifetime during a call — a wave
  confirmation suffices to reach that state.
- **The dock never runs under an open side panel.** While `.side` has a panel open, the
  dock's width is capped to the space left of the panel's column:
  `min(46vw, calc(100% - 328px))` at 701–900 px and `min(360px, 40vw, calc(100% - 378px))`
  above 900. The reserve counts the dock's own 12 px left offset plus everything `.side`
  stacks in the cell's right band — the panel (250/300 px), the flex gap and the collapsed
  tab rail; the first version reserved only the panel width and left a constant 42 px
  dock/panel overlap across 701–968 with the dock's minimize toggle under the panel (the
  ux critic measured it; `rooms` now probes both the toggle and the share controls).
  Wherever the office-main cell has room the caps keep the previous width
  (measured: the desktop dock stays 360 px at 1440 and 1024), so only the colliding band
  changes. The phone bottom sheet (≤480) owns no horizontal band and is excluded;
  481–700 with a user-opened panel stays a recorded limitation (the 280 px sidebar plus
  the 262 px panel leave no honest dock width there). The floored emote tray gets the
  same treatment from the other side: below 808 px of viewport the 200 px floor plus the
  panel's band do not both fit, so while a call's dock is up and the panel is open the
  tray hides (a wave-card still shows) — the trade the phone band already makes.
- **Join shows a disclosure avatar editor.** The custom-avatar picker is collapsed
  behind a details row; the pet names go through i18n. The primary action stays inside
  the viewport with zero scroll at 1440×900 and 390×844.
- **The map editor gets bounded safety.** A 50-entry undo/redo stack
  (`Ctrl+Z` / `Ctrl+Shift+Z`), a two-step confirmation before deleting a room, and a
  one-line help hint.
- **Copy and states.** The sidebar header shows the office name exactly once and room
  rows carry occupancy ("Empty" or a count); the chat and people panels have empty
  states, scope subtitles, close controls, a "Search people" placeholder with a matching
  accessible name, ≥36 px targets and overflow action menus; a single-page pager is
  hidden; the settings dialog pins its footer (Save/Close always visible); sign-out is a
  two-step confirmation in the danger style.

## Consequences

- Performance: one custom property write per dock resize (ResizeObserver, not the
  ticker); all styling is static CSS, and the dock cap is a width computation the
  browser already does. No new DOM scale; React never animates (invariant 7).
- Maintenance: two skins to keep token-aligned in `theme-gba.css`; the `--dock-h`
  contract falls back to 64 px when no dock is mounted; the dock-cap constants
  (328/378) encode the dock offset, the panel widths (250/300), the flex gap and the
  collapsed tab rail, and must move with them.
  The system style must not grow game chrome and vice versa — new dialogs pick a
  variant by surface, not by taste. As of this round `variant="system"` has no consumer
  yet (the critics flagged it as dead code); the follow-up UI round recorded in
  `docs/ui-ux/discord-inspired-ui-audit.md` applies it to the account and system
  surfaces — removing it here would only churn.
- Install: no new dependencies.
- Test-rig consequence found by the race gate (first `-race` run on the Windows host):
  swapping `srv.media` after `New()` races the background reconcile goroutine's read.
  The rig now injects its fake SFU through a new `newRigMedia` constructor helper —
  constructor injection, no post-hoc field writes on live servers.
- Verification (this round, Windows host, Go 1.27, Chrome, LiveKit 7880):
  `.run/ui-join-scroll.mjs` (Enter at y=524/462, zero scroll), the pet-key rule in
  `scripts/lint-web.mjs`, `.run/ui-rects.mjs` (0 px² tray/panel overlaps, 58 px header,
  1440/1280/1024), `.run/ui-status-dismiss.mjs`, the drawer contrast probe,
  `.run/ui-verify-mobile.mjs` (17/17), `.run/ui-meeting-check.mjs` (28/28 after the dock
  cap: tray, minimap and panel clear of the dock at desktop and phone),
  `.run/ui-sidebar.mjs` (3/3), `.run/ui-admin-mobile.mjs` (3/3 at 356 px),
  `e2e/scenarios/editor.mjs` (undo, delete-room confirm, help hint),
  `go test -race` green (the 2026-12-01 gauntlet run, `.gauntlet/last-gates.log`, and a
  2026-12-02 full re-run `go test -race -count=1 ./...` after reinstalling a user-scope
  MinGW-w64 toolchain — the original one had been removed from the machine —
  `.gauntlet/race-run-1202.log`, httpapi 180.6 s),
  `node run.mjs rooms` 21/21 at the CI viewport 800×450 (after the dock cap; the share
  expands 234 → 760 px), and the whole 33-scenario browser suite green — 506/506 checks,
  `.gauntlet/green-run-18081.log`, run on the private port 18081 (the first full run on
  the shared port 18080, `.gauntlet/green-run-final.log`, was killed mid-suite by a
  concurrent stack's port collision; environmental). The round's final suite record is
  the CI-viewport rerun after the tail fixes: 33/33 scenarios — 519/519 checks —
  `.gauntlet/green-run-18081-ci.log`, with the runner's SFU on its own port set
  (`LIVEKIT_PORT`; the two tail fixes it records: the roster overlay that swallowed the
  double-click walk at 800×450, and the restart-window refusal noise in `features`).
  This round also made the gauntlet
  itself runnable on this Windows host (the race gate through a user-scope MinGW-w64
  toolchain, the e2e runner spawning pnpm through a shell and building its own
  `tilework-e2e.exe` so a running dev server can no longer lock the build, a `sha1sum`
  fallback in the tree fingerprint, and the missing `LICENSE` / `SECURITY.md` /
  `THIRD_PARTY_LICENSES.md` files the README and site already linked to).
- Verification continued (critic round, 2026-12-02): three independent critics reviewed
  the built client on a private stack — ux (all 16 criteria pass, 2 majors, 4 minors,
  every finding measured live), invariants (10/10 invariants upheld, 4 minors),
  regression (4 majors, 4 minors). Every code-worthy finding was fixed with red/green
  evidence: the guarded toast rule (red: meeting-layer's toast-while-docked check
  measured 33,660 px² of live video covered, `.gauntlet/red-run-1202.log`), the
  rail-aware dock cap (red: rooms' minimize-toggle probe hit "side open", same log),
  the join card's duplicate Sign-in link (red:
  `.gauntlet/red-join-duplicate-1202.log` — "2 found" at 390 and 320), the 320×568
  join scroll (red: `.gauntlet/red-join-scroll-1202.log` — 8 px), and the row overflow
  menu (mutation red: `.gauntlet/red-menu-mutation-1202.log` — hiding `.row-menu`
  fails the scenario at exactly the menu guard). The phone audit joins a real second
  member before its office surfaces, so the people-panel target checks measure real
  rows. Presence's status flow became viewport-adaptive because the CI-viewport run
  exposed a pre-existing break: the topbar trigger is `display:none` at ≤900 px
  (Dec-1's CI run died at `spotlight`, 29th of 33, and had never exercised `presence`
  at that viewport). The same green run surfaced a second pre-existing race as a
  natural red: the phone audit's whiteboard press was silently dropped — the client
  predicts its own movement while the in-flight input keeps the authoritative
  position coasting up to ~14 px past the stop, past the server's 20 px use-reach
  while the stale prediction still showed the hint. The server's use check now
  tolerates that stop coast (`useCoast` in `internal/world/features.go`, red/green
  as `TestUseToleratesTheStoppingCoast`) and the step stands on the board tile
  where the distance is zero in every coast direction.
