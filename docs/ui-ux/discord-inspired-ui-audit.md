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
