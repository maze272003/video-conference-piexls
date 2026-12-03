# UI/UX audit: Discord-inspired application shell

Date: 2026-12-02. Scope: every user-visible surface of the web client. Method: full
code inspection (`web/src`, 34 UI modules + styles + tokens), plus the measured
findings already recorded in the previous review rounds (ADR 0021, ADR 0023 and
their logs). Findings below separate **code-reading findings** (what the source says)
from **measured findings** (what a recorded probe or e2e run showed).

Tilework's product identity is a pixel-art virtual office. This audit therefore keeps
a hard boundary the whole plan depends on:

- **Application shell** (auth, onboarding, org dashboard, teams, workspaces, member
  surfaces, invitations, office chrome around the world) → the Discord-inspired
  treatment.
- **The virtual office itself** (PixiJS world, map, avatars, in-world GBA windows,
  meeting stage furniture) → stays in the existing handheld-RPG skin, untouched.

That is the same two-window split ADR 0023 introduced for dialogs (`.modal.system`
vs `.modal.game`), extended to the whole shell.

## 1. Route inventory (what actually exists)

The client is a phase-routed SPA (no router library). `App.tsx` derives a phase from
`/api/me` plus the URL:

| Route / phase | Module | Surface |
| --- | --- | --- |
| `boot` | `App.tsx` | blank splash |
| `auth` (`/`) | `AuthScreen.tsx` | login / register / recover, OAuth buttons, one-time recovery codes |
| `onboarding` | `Onboarding.tsx` | 4-step wizard: org → confirm → first team → first workspace |
| `join` (`/?invite=…`) | `JoinScreen.tsx` | name + disclosure avatar editor → Enter office |
| `org` `/organizations/:slug` | `OrgHome.tsx` (`OrgPage`) | org card, teams grouped by department, workspaces, invitations, join-request admin, join panel, departments, online-now, org settings |
| `org` `/organizations/:slug/teams/:slug` | `TeamPage.tsx` (`TeamPage`) | team members & roles, rename, archive/restore, team workspaces |
| `org` `…/workspaces/:slug` | `TeamPage.tsx` (`WorkspacePage`) | rooms manager (create/archive, members, roles), enter |
| `#platform` (platform admin) | `PlatformConsole.tsx` | org-authz admin surface |
| `play` | `OfficeScreen.tsx` | the world + all office HUD (below) |

Surfaces inside `play` (all in `web/src/ui`): `OfficeSidebar` (nav tree),
`SidePanel` (people/chat tabs), `SocialControls` (emote row), `StatusMenu`,
`Notifications` (bell, org header only), `Minimap`, `TouchPad`, `VideoDock`
(dock + full meeting workspace: grid/focus layouts, transcript tab, participant
panel, share controls), `MediaBar`, `Recording` (banner + room recordings dialog),
`MapEditor`, `AdminDialog`, `WhiteboardDialog`, `ObjectDialog`, `SettingsDialog`,
`ShortcutsDialog`, `InviteMembersDialog`, `MediaDialog`.

**Modules the Discord brief lists that do NOT exist** (and must not be invented as
mockups): Home/Activity/Discover feeds, notification settings page, workspace
switcher separate from org, transcript browser outside meetings, meeting
scheduler. The audit maps the brief's *concepts* onto what exists: "Home" → office
sidebar's Current Office section; "Activity" → `NotificationBell` + admin activity
log; "Discover" → the join-an-organization panel.

## 2. Component inventory

Shared primitives (small, reusable, CSS-class styled — no component library):

| Component | State |
| --- | --- |
| `Modal` | focus trap, Escape, `tilework:modal-open` event, `game`/`system` variants — solid |
| `Icons.tsx` | 14 hand-drawn Lucide-style stroke icons (mic, cam, screen, leave, users, chat, gear, pin, send, door, building, mail, sidebar, rec), default 20 px / some 16 px |
| `AvatarCanvas` / `AvatarEditor` | pixel avatar rendering + editor |
| `statusColor` map | 6 hardcoded hex values in `StatusMenu.tsx` |
| `Section` (in `OfficeSidebar`) | collapsible nav section |
| `OrgSwitcher` | Teams-style org switcher + create dialog |

Styling architecture: `styles.css` (64 KB) holds layout + a dark violet token set
(`--bg #1b1830`, `--panel`, `--ink`, `--muted`, `--amber`, `--teal`, `--red`,
`--green`); `theme-gba.css` (12 KB) then **overrides the tokens and re-skins
everything** with a light GBA palette (cream panels, white modals, orange/blue
rings, hard `0 3px 0` shadows). Result: two full palettes are live at once and
individual components bake whichever they were last touched against.

## 3. Findings

### 3.1 Iconography (the largest visible debt)

Code-reading inventory of emoji / Unicode glyphs used as ordinary UI icons in the
DOM (not in-world):

- `OfficeScreen.tsx`: `☰` menu toggle, `❓` shortcuts, `⚙` settings, `📣` announcement
- `Notifications.tsx`: `🔔` bell (`\u{1F514}`)
- `AdminDialog.tsx`: `🛡` admin
- `Minimap.tsx`: `🗺` / `🚫` map toggle
- `SocialControls.tsx`: `😀` reactions, `🏃` run, `💃` dance, `✋` hand
- `TouchPad.tsx`: `▲◀▶▼` pad, `🏃` run
- `VideoDock.tsx`: `🔊🔉🔇` volume, `⛶` fullscreen (×3), `✕` close, `⏹`/`🎙`
  transcript, `📍` pin (×2)
- `SettingsDialog.tsx`, `ShortcutsDialog.tsx`, `SidePanel.tsx` (×2): `✕` close
- `OfficeSidebar.tsx`: `▾`/`▸` chevrons (5 places), `🔒` locks (2)
- `OrgSwitcher.tsx`: `▾`, `●` active marker
- `JoinScreen.tsx`: `▾`/`▸`; `MapEditor.tsx`: `▴`/`▾`
- `TeamPage.tsx`: `🔒` lock pill

In-world canvas text (`WorldView.tsx` area labels `🔒`, hand `✋`, `emotes.ts`
reaction emoji) is part of the pixel world and stays. The chat i18n string
`"wave.incoming": "… waved at you 👋"` is message text, not an icon.

Also inconsistent: `Icons.tsx` sizes default to 20 px with two ad-hoc 16 px
overrides; no 18 px tier; icons and emoji sit side by side in the same rows
(e.g. the topbar uses `☰` while its drawer rows use `❓`/`⚙`).

### 3.2 Two live design systems fighting each other

`styles.css` dark-violet base vs `theme-gba.css` light reskin: inputs are `#120f24`
in one and `#fff` in the other; `.btn` is a flat dark chip in one and a bordered
pill with a hard shadow in the other. Components mix both (e.g. `styles.css`
`.rec-banner` uses the dark tokens while sitting in the GBA-skinned office). There
is no single source of surface/interactive/text-role tokens; 30+ raw hex values
are spread across the two files.

### 3.3 Status and presence indicators

Three different mechanisms: `statusColor` inline `style` dots (`SidePanel`,
`StatusMenu`), class-based `.dot.online/.away/.offline` (`MemberDirectory`), and
`.rec` (the recording-dot class) reused as an online dot in `OrgHome`'s
online-now list. No shared dot/ring component; colors are duplicated between
`statusColor` and the CSS.

### 3.4 Typography and spacing

No scales. Font sizes observed: 11, 12, 13, 14, 16, 18, 20, 26 px ad hoc; weights
400/600/700 mixed without roles. Paddings/gaps: 2–28 px arbitrary. Sidebar item
heights come from padding, not a control-height token. Contrast issues were
measured and fixed before (drawer row 1.7:1 → ≥4.5:1, ADR 0023 round), but nothing
prevents new ones.

### 3.5 Buttons and controls

`.primary`, `.btn`, `.chip`, `.round` exist but have two divergent skins (see 3.2);
`.btn.danger` only in the settings sign-out; `.link` text buttons only in auth;
`.pill` doubles as a status badge and a role badge. No hover/active/disabled
contract shared across surfaces. Toggle switches do not exist (checkboxes only).

### 3.6 Chat and people panel gaps (code-reading)

Chat messages already carry `ts` (`store.ts ChatMsg`) but the UI never renders
timestamps; messages are ungrouped single bubbles; no hover actions; DM chips are
text-only. People rows use `✋` emoji for raised hands. These are render-layer
gaps, not protocol gaps.

### 3.7 Responsive behavior (measured, from the recorded rounds)

Known and documented: dock-under-panel hit-testing at 701–968 px (fixed with a
width cap, ADR 0023), 481–700 px with an open panel has no honest dock width
(recorded limitation), phone bottom-sheet co-existence rules (720 px height gate),
admin members table stacks at ≤320 px. The office chrome has real phone layouts;
the org dashboard scrolls but is a single column at phone widths (measured in the
responsive-mobile e2e). No tablet-specific (768–1024) audit has been recorded.

### 3.8 Empty / loading / error states

`admin.loading` muted text is the only loading state everywhere. Empty states
exist in sidebar sections and chat/people (added in the ui-refresh round) but not
on the org dashboard lists (they use bare `muted` paragraphs). Errors are inline
`role="alert"` paragraphs — consistent, but visually undeclared (no error surface
token).

## 4. Proposed design-system architecture

Keep the codebase's convention (CSS classes + CSS custom properties, React only
for structure) — no component library, no new dependency:

1. **Token layer in `styles.css`** — one source of semantic tokens:
   surfaces (`--surface-0..3`, `--surface-floating`, `--surface-hover`,
   `--surface-active`), text roles (`--text-1..3`), interactive/border/accent/
   success/warn/danger, radii (`--r-sm/md/lg/full`), spacing scale
   (`--sp-1..6`), type scale (11–26 px with roles), control heights
   (`--ctl-sm/md`), focus ring. Discord's values are the reference for the
   *structure* (layered dark surfaces, compact type, one accent) but the hues
   adapt to Tilework's existing violet-dark base so the product keeps its
   identity: the audit recommends a dark, slightly violet-tinted neutral ramp
   rather than Discord's exact greys, and Tilework's amber as the primary accent
   (Discord's #5865F2 is close to the abandoned `--lav` violet and would read as
   a different brand).
2. **Shell skin**: auth, onboarding, org dashboard, teams/workspaces, join,
   office chrome (topbar, sidebar, side panels, status menu, notifications,
   touchpad, minimap frame) use the dark token layer — this is the
   Discord-inspired application.
3. **Game skin**: `.modal.game`, `.meeting`, in-world panels keep the GBA
   treatment exactly as today (scoped rules in `theme-gba.css`), unchanged.
4. **Icon set**: extend `Icons.tsx` to the ~30 Lucide-path icons the app needs
   (bell, lock, chevron, x, more, search, plus, hand, volume-high/low/x,
   maximize, pin, mic-off/cam-off exist, settings-gear, help, run, map, shield,
  arrow glyphs), one `I` wrapper, size prop 16/18/20, `strokeWidth` 2. Replace
   every DOM emoji/Unicode icon in §3.1. World canvas text stays.
5. **Presence**: one `StatusDot` CSS contract (inline-size dot + 2px ring in
   surface color, per-status fill from the token layer) used by `SidePanel`,
   `StatusMenu`, `MemberDirectory`, `OrgHome` online-now, and a new sidebar user
   row. Delete the `statusColor`/`.rec` duplications.
6. **State contract**: `:hover`/`:focus-visible`/`:active`/`[aria-pressed]`/
   `:disabled` for every interactive class, one focus ring token.

## 5. Prioritized roadmap

| P | Work | Risk notes |
| --- | --- | --- |
| P0 | Token layer + `Icons.tsx` expansion + `StatusDot`; convert every DOM emoji/Unicode icon; i18n for any new labels | pure render layer; e2e a11y names must stay identical |
| P1 | Shell skin: auth, onboarding, join, org dashboard, teams/workspaces, platform console; sidebar/topbar/user row in the office | screenshots + responsive-mobile + layout scenarios re-run |
| P2 | Side panel (chat timestamps, grouped messages), settings/admin/invite dialogs (system variant), invitations surface | chat scenario checks text content only — verify |
| P3 | Meeting chrome alignment (dark control surfaces) — **geometry contracts from ADR 0021/0023 must hold** (dock caps, `--dock-h`, sheet bands) | meeting-layer + rooms scenarios re-run |
| P4 | Responsive audit at 768/1024/1366/1920, contrast pass, axe re-run, before/after screenshots | recorded as measurements |

The pixel office, its assets, the map editor canvas, the meeting media
architecture, auth, org permissions and all flows stay functionally identical;
this is a render-layer transformation with e2e verification at every stage.

## 6. Round record — 2026-12-03 build round

Status: landed 2026-12-03, verified — full 33-scenario suite 33/33 with zero failed
checks in one quiet-host run (`.gauntlet/green-discord-full6.log`), re-run 33/33
after the critic fixes (`.gauntlet/green-discord-full8.log`; the first post-fix
attempt flaked once at `responsive` under the host background load and re-ran
standalone 23/23, log kept as history), a11y 19/19 (two new red-first gates; the red
run `.gauntlet/red-a11y-fix-gates.log` documents that axe cannot judge color
anywhere in the office — the world canvas geometrically overlaps every HUD
element), fake-SFU `recording` 19/19, static gates green after the fixes
(`.gauntlet/green-discord-static-gates2.log`, final-tree re-run
`.gauntlet/green-discord-static-gates3.log` on tree `d92c9edd1917`; the run-6
fingerprint `a61124228197` on `5f8ee38` predates the landing — see §6.1), 24/24 before/after shell shots,
three critics closed with all majors fixed red→green. Builders: three parallel agents
on disjoint territories (foundation; shell surfaces; panels/dialogs/meeting)
integrated in the main session.

| Roadmap item | Landed | Notes |
| --- | --- | --- |
| P0 token layer | yes | surfaces/text/interactive/accent/radii/type/control floors/`--focus-ring`/`--st-*` state contract in `:root`; legacy aliases re-pointed; `theme-gba.css` rescoped to `.modal.game`/`.editor`/`.toast`/`.convline` only |
| P0 icons + StatusDot | yes | 32 stroke icons, `aria-hidden` by construction; every §3.1 DOM glyph converted except the two documented survivors (sidebar section chevrons `▾`/`▸` — an e2e matcher trap; EMOTES payload — Pixi game content); `statusColor` map deleted, one StatusDot mechanism with `--sdot-ring` |
| P1 shell skin | yes | auth/onboarding/join/org/teams/platform + office chrome (topbar, drawer, sidebar, minimap, touchpad, status menu, notifications, org switcher) on the token system; Discord density (32 px nav rows, 28 px member rows); floating `--surface-3` menus with per-surface dot rings; minimap/touchpad geometry frozen (3 px frame, 48 px cells) |
| P2 panels/dialogs | yes | settings/admin/invite/shortcuts/recording dialogs `variant="system"`; object + whiteboard `variant="game"`; chat rows: 44 px `<time>` gutter (a `time` element, protecting the `.msgs .msg span` selector), 7-minute sender grouping, hover actions; zero new i18n keys |
| P3 meeting chrome | yes | warm browns — `--surface-*`/`--interactive`/radius ramp; dock caps, `--dock-h`, sheet bands untouched and re-verified |
| P4 responsive/contrast/axe | yes | measured: MediaDialog flipped game→system for WCAG AA (3.83:1 on cream, three axe nodes); the whiteboard kept `game` with its field label inked to the handheld ink (8.4:1 on cream) — a11y 17/17 with zero axe violations; responsive 23/23 and responsive-mobile 67/67 after the game-grid fix (red: 63/67, note Close at x = −30, swatches 6 px); 24/24 before/after shell shots on the same selectors and stack |

Deviations (all documented in ADR 0025):
- MediaDialog ships `variant="system"` (planned `game`) — WCAG AA wins over the plan.
- The chat unread divider was skipped, honestly: the `unread` counter is scope-agnostic.
- The bell e2e matcher moved from emoji textContent to `.nt-bell button` and the hidden
  marker was deleted (integrator; no glyph-text matcher remains in `e2e/`).

Integration fixes (main session, red→green):
- The game-grid contract violations in ObjectDialog/WhiteboardDialog (missing
  `.modal-body`/`.modal-foot`) — red: responsive-mobile 63/67 (note Close at x = −30,
  swatches 6 px wide); green: 67/67 after the restructure, plus responsive 23/23 with
  the new matcher.
- Full-suite run 4 (`.gauntlet/green-discord-full4.log`, quiet-host launch, the 17:59
  dist): 31/33 scenarios fully green including idle 7/7 (the roster fix) and a11y 17/17
  (the contrast fix); two single-check failures, both in scenarios this round's diff
  does not touch — `meeting-layer` "closing the meeting view returns the live videos
  to the dock" (its own 15 s re-adoption waitFor succeeded, then the audit read zero
  video elements 20 ms later: a transient remount race; run 3 had this check green with
  the round already built in) and `movement`'s jitter stop-agreement (its convergence
  poll hung ~18 s mid-wait — a load spike on the shared host, not code: the walk input
  was 1.3 s at run speed while the observer accumulated 2.75 s). Both re-ran standalone
  on the same quiet host and dist, green: `meeting-layer` 45/45 (the dock re-adoption
  check passes with both videos adopted) and `movement` 24/24 (stop-agreement converged
  at 0.21 px after 0.5 s, against run 4's 221 px after the 20.5 s hung poll) —
  `.gauntlet/green-discord-pair-rerun.log`, `ALL SCENARIOS PASSED`. Runs 1-3 are kept
  as honest retry history in `.gauntlet/green-discord-full-run{1,2}*.log` and
  `.gauntlet/green-discord-full.log`. Run 5 (`.gauntlet/green-discord-full5.log`) died
  at the eighth scenario with a runner-level timeout — `invitation-navigation`'s
  "acceptance lands in the organization" (a 20 s waitFor) after its first four checks
  passed; the server log shows the registration landing and then 27 s of silence, and
  the scenario re-ran standalone green 10/10 (`.gauntlet/green-discord-invnav-rerun.log`,
  membership lands, exhausted/revoked-link matrix complete). The host is a shared user
  machine carrying background load (Teams, Edge webviews, 11 Chrome processes; ~36 % CPU
  at idle) — the same load class that flaked run 4's two waits; the round's diff does not
  touch the auth/acceptance path beyond the join screen's skin, and the flow passed in
  full runs 3 and 4 on the same dist. Run 6 (`.gauntlet/green-discord-full6.log`) then
  passed the whole suite in one quiet-host run: **33/33 scenarios, zero failed checks,
  `ALL SCENARIOS PASSED`** — including the three scenarios that had flaked
  (invitation-navigation 10/10, meeting-layer 45/45, movement 24/24) and every round fix
  (a11y 17/17, idle 7/7, responsive 23/23, responsive-mobile 67/67).
- The whiteboard field label failed axe color-contrast in the full suite (the scoped
  game muted `#7a7c8c` on the cream, 3.83:1) — the same pair MediaDialog was flipped
  for. Fixed in the skin this time: game-surface field labels take the handheld ink
  (8.4:1), so the whiteboard keeps its planned `game` variant; a11y red→green.
- The idle scenario's status-dot check ("a status change seen while everybody stands
  still shows up within a moment") failed in the full suite and the trio while the
  same sequence passed a standalone probe at the default viewport. Root cause was not
  rendering: instrumented runs show the roster update arriving, `drawDot` recolouring
  and the full-stage `app.render()` firing ~136 ms after the flip. At the CI viewport
  (800x450) the roster panel — open by default above 700px, and positioned absolutely
  over the right half of the map — covers the dot with its search box
  (`elementFromPoint` at the dot returns `INPUT.search`), so both page screenshots are
  byte-identical. Attribution: the sibling's `a6c22da` (device-pixel-exact zoom, art-grid
  camera snapping) and `8e011fd` (2x art density) changed the camera/label geometry on
  12-02 evening so the dot at idle's fixed walk positions now lands under the overlay;
  `a5c6004` fixed the same roster-overlay class in `features.mjs` and `movement.mjs`
  three minutes after `a6c22da`, but every sibling gates run died after `meeting-layer`,
  before `idle`. Not a Discord-round regression: the round touches no WorldView camera
  math, and the probe at 1280x720 (roster clear of the dot) is green. Fix: `idle.mjs`
  closes the roster through its real tab toggle before the settle sleep → the same
  pattern `movement.mjs` uses; the close happens before the first screenshot so the
  only pixel difference between them is the dot itself. idle red→green.

## 6.1 Critic round and fix round (same day, after run 6)

Three independent critics (invariants, regression, UX) reviewed the round read-only.
The UX critic's review stack went down mid-probe (its shell was cancelled by a server
restart) and it compensated with the gates logs plus static analysis; its measured
probes reflect the pre-final dist, where two size rules lagged the final CSS (tabs
44 vs 52, modal-x 34 vs 40).

Findings: invariants 0 blockers / 1 major / 6 minors; regression 0 / 0 / 5; UX
0 / 2 / 4. All majors and the actionable minors were fixed red→green where a gate
could express them; the rest are listed as deviations.

Fixed:
- UX M1 — the system dialogs' close button fell below the title (`.modal.system` had
  no rule for `.modal-x`). New gate in `a11y.mjs` asserts the X shares the h2's row
  right of centre (red: `false`, `.gauntlet/red-a11y-fix-gates.log`); the fix reuses
  the game title-row grid via `.modal.system:has(> .modal-x)`, so X-less system
  dialogs (admin, invite, recordings, media) keep the plain column.
- UX M2 — the chat timestamp at `--text-3` measured 3.39:1 on `--surface-1` (2.72:1
  on hover) at 12 px, under AA; now `--text-2` (6.8:1 / 5.5:1). The gate gap was
  deeper than "audit with an empty chat": axe's color-contrast returns "incomplete"
  for every HUD element in the office because the absolutely-positioned world canvas
  geometrically overlaps them — the office audits gate structure, never color. Closed
  with a direct computed-style WCAG ratio check in `a11y.mjs` (red: 3.39).
- UX m1 / invariants m1 — `.muted` on the game cream surfaces (object dialog,
  whiteboard, map editor) measured 3.83:1; `.modal.game .muted, .editor .muted` now
  take the handheld ink (8.4:1) like the field labels.
- UX m2/m4 — the gutter timestamp gets `white-space: nowrap`, a pinned 24h `en-GB`
  format (a 12h "02:05 PM" overflows the 44 px gutter; the pin also keeps the
  screenshots deterministic) and a machine-readable `datetime` attribute.
- UX m2 (presence) — the away-breathe keyframe is deleted; the brief pins no pulse.
- invariants M1 — `Icons.tsx` claimed "hand-written Lucide-style" icons; the path
  data is Lucide's, copied verbatim. The file header and ADR 0025 now state the
  provenance and the ISC Licence.
- regression M2 — the ADR's chevron rationale was inverted: the `sidebar.mjs`
  `startsWith("Members")` matcher is dead code *because* the button text starts with
  `▾` (the click never fires; the section is expanded by default); converting the
  glyphs would revive it and click the section closed. ADR corrected; a trap comment
  sits on the matcher.
- regression M4 — audit-trail note, see the landing paragraph below.

Listed, not fixed (documented deviations): regression m3 (the bell matcher keys on
`.nt-bell button` structure, not an accessible name — pre-round pattern);
invariants m5 (`--ctl` literals and off-token sizes remain in components);
UX m1 (`.menu button` 28 px vs the pinned 32 px floor; touchpad up/left coverage);
invariants M1-regression (dark chips on GBA surfaces in the reaction row and wave
card — a considered readability decision, `styles.css` comment at the rules).

Landing: the round landed through the shared checkout's worst case — a concurrent
session's broad `git add` swept the uncommitted round (the 28 tracked files,
`StatusDot.tsx`, and the a11y gate edits) into its commit `309dc89` ("v recording",
mixed with that session's regenerated site assets) between the round's gates run and
this record. The regression critic's fingerprint finding (M4: recorded
`a61124228197` no longer matches the tree at landing — the sibling's pets commit
`cf956ad` plus deleted critic-scratch files land in between) is subsumed by that
event. The fix tail (five files: the modal grid, the muted ink, the icon provenance
note, the timestamp locale/datetime, the sidebar trap comment) plus the docs land as
this session's commit with explicit paths, and the fresh gates runs before it
(gates2 on the fix tree, gates3 on the final tree including these docs,
`d92c9edd1917`) supersede the run-6 fingerprint.
