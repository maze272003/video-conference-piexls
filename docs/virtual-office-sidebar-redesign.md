# Virtual office sidebar redesign — design proposal

Status: **proposal, in review loop** (Stage 2 of the requested workflow). Review log:
§13. Scope: Discord-inspired left sidebar (organization, teams, workspaces, rooms,
members, invite) around the existing Tilework virtual office, plus a typography
compliance fix, without changing backend behavior.

---

## 1. Inspection findings (existing state, not proposals)

### 1.1 The backend already models everything the sidebar needs

No migrations, no new endpoints, no duplicate resources are required. Verified route
surface (`server/internal/httpapi/server.go`):

| Concept | Endpoints (all existing) |
| --- | --- |
| Organizations | `POST /api/orgs`, `GET /api/orgs/{org}`, `PATCH`, `POST /api/orgs/{org}/switch` |
| Members | `GET /api/orgs/{org}/members` — guests 403 (`httpapi/department.go`, `listOrgMembers`); guest rows also excluded from the payload (`store/department.go:302`) |
| Presence | `GET /api/orgs/{org}/presence` → `{ online: [{ userId, name, status, workspace }] }`; returns nothing for guests (`presence.go:28`) |
| Teams | `GET/POST /api/orgs/{org}/teams` (guests 403, `team.go:104`), `GET/PATCH/DELETE .../teams/{team}`, `.../teams/{team}/members` (CRUD), `.../status` |
| Workspaces | `GET/POST /api/orgs/{org}/workspaces` (guests 403, `workspace.go:109`), `GET/PATCH/DELETE .../workspaces/{ws}`, `POST .../enter` |
| Rooms | `GET/POST .../workspaces/{ws}/rooms` (`workspace.go:398`; occupancy only when `myPerms.view`, `workspace.go:400-441`), room-member CRUD |
| Departments | `GET/POST /api/orgs/{org}/departments` (guests denied), members CRUD |
| Invitations | `POST/GET /api/orgs/{org}/invitations`, resend, revoke, `POST /api/invitations/{token}/accept` |
| Join requests | create/list/approve/reject, notifications |
| Session | `GET /api/me` → `{ authenticated, orgs[], activeOrg, inOffice, ... }`; `inOffice` = the session has a bound `office_id` (`server.go:556`) |

Room access is server-enforced (`server/internal/httpapi/roomperm.go`,
`server/internal/authz/roomaccess.go`); the workspace room list returns per-room
`myPerms` (`enter/view/moderate/manage/role`), `occupancy`, `capacity` and `archived`,
so the sidebar can render lock state without inventing any client-side authorization.

### 1.2 The office screen has no left navigation today

`OfficeScreen` (`web/src/ui/OfficeScreen.tsx`) is a full-viewport world:

- `.stage` — PixiJS host, `position: absolute; inset: 0` (styles.css:90).
- `.topbar` — floating pill bar: `OrgSwitcher`, notification bell, brand, current-area
  pill, connection state, editor/admin/status actions. On phones the actions collapse
  into the `#tb-drawer` menu (covered by `e2e/scenarios/drawer-toggle.mjs`).
- `.side` (right) — `SidePanel` with People (live roster: search, fixed status-rank
  ordering, follow/wave/DM actions) and Chat tabs.
- Floating: `VideoDock` + `SpotlightDock` (own camera tile is draggable; the dock has
  **no minimize/collapse control today**), `MediaBar`, `Minimap` (per-area occupancy
  from the `ac` socket message), `SocialControls`, `TouchPad`.

Organization/team/workspace navigation lives on **separate routed pages** rendered when
`phase === "org"`: `OrgHome.tsx` (dashboard: teams grouped by department, workspaces,
invitations, join requests, org presence polled every 30 s), `TeamPage.tsx` (members,
roles, team workspaces), `WorkspacePage.tsx` (rooms manager with `myPerms`, occupancy).
Workspace switching is `POST .../enter` + full `location.reload()` (deliberate: no stale
world state across workspaces). Nothing in the office links to these pages today.

**Routing fact that shapes this design** (verified end-to-end): the client's screen
choice is driven by `/api/me`'s `inOffice`, not by the URL — `App.routeMe` maps
`inOffice: true` to `phase: "play"` (`App.tsx:75`), so even a cold load of a dashboard
URL opens the office. That is why `OrgSwitcher.switchTo`'s `pushState + refreshMe()`
works: the server-side org switch **unbinds the office** (`UPDATE sessions SET org_id=?,
office_id=NULL`, `store/org.go:173-175`), so the follow-up `/api/me` reports
`inOffice: false`. A sidebar dashboard link does not switch orgs — `inOffice` stays
true and the same trick would silently no-op, with a 5 s-throttled focus listener
(`App.tsx:47-55`) re-forcing `phase: "play"` on every refocus. The navigation contract
in §2.6 is therefore specified by mechanism, not by analogy.

### 1.3 Presence data available to the client

1. **Live roster** (WebSocket `hello`/`p`): the people currently in this workspace with
   `available | busy | away | invisible | offline`, role, raised hand, status note.
2. **Org presence** (`GET /api/orgs/{org}/presence`): online members at *workspace*
   granularity; OrgHome polls it every 30 s and on focus. Guests receive nothing.
3. **Per-area occupancy** (`ac` socket message → `areaCounts`, indexed with
   `map.areas[i]` the way the minimap consumes it) and **locked areas** (`locked[]`
   from `hello`/`deny`, consumed today by SocialControls' lock affordance via
   `locked.includes(a.index)`). The loaded map (areas with `x/y/w/h`, solids) is
   reachable in React only via `session.view.currentMap()` — not through the store.

There is no Do-Not-Disturb state in the backend; the sidebar must not invent one.

### 1.4 Design tokens and type (verified reality)

Two stylesheets load in order (`web/src/main.tsx`): `styles.css`, then
`theme-gba.css`, which **overrides it at runtime**:

- `theme-gba.css:21` sets `font-family: "Pixelify Sans", ui-monospace, …` on `html,
  body, button, input, select, textarea` — a pixel font applied to **all** DOM UI text
  globally (the only DOM application of the font). The `ui-sans-serif` stack in
  `styles.css:11` is dead at runtime today.
- In-canvas text is separate: `WorldView.ts:14` (`FONT`) applies the same pixel font to
  PixiJS `BitmapText` — avatar name labels, area labels — preloaded in `init`. That is
  game art (world overlay), not DOM UI.
- `theme-gba.css:13-19` redefines the tokens on `:root`: `--panel: #ffffff` (cream/white
  panels), `--ink: #484850`, `--muted: #7a7c8c`, `--amber: #f0a038`, `--teal: #1d8f7c`,
  `--red`, `--green: #3c9c4c`. The shipped look is a handheld-RPG skin: white/cream
  frames, orange header tabs, hard shadows — over the dark purple world backdrop
  (`--bg: #1b1830` survives in both sheets).

Consequence: any "reuse existing tokens" premise is unreliable — the sidebar must define
its own **literal** color values, and the pixel-font global must be dealt with for the
brief's hard constraint ("no pixel fonts in UI") to be satisfiable at all. See §3 and
decision point 4.

### 1.5 Canvas resize mechanics (a real defect for this feature)

`WorldView.init` uses `resizeTo: host` and listens to the *renderer's* resize event to
re-layout. PixiJS v8's resize plugin (`web/node_modules/pixi.js/lib/app/ResizePlugin.mjs`)
only registers a `window` resize listener, so a host resize without a window resize
(sidebar collapse) never re-renders — the canvas keeps a stale resolution. The fix: a
`ResizeObserver` on the stage host, callback coalesced with `requestAnimationFrame`,
calling **`app.resize()`** (the plugin's own host-measurement path; equivalent to
`renderer.resize(host.clientWidth, host.clientHeight)`). `renderer.resize` emits the
`"resize"` event the view already listens to, so `layout()` re-runs and the camera
recalculates. Observer disconnected in `WorldView.destroy`. Rendering pipeline,
coordinates, collisions and synchronization untouched.

### 1.6 Test constraints that the redesign must respect

- `e2e/scenarios/drawer-toggle.mjs` asserts the phone `#tb-drawer` / `.tb-menu` open +
  close cycle and tap-through behavior.
- `e2e/scenarios/layout.mjs` probes scrollability (`STUCK` detection) and horizontal
  overflow on the **wizard and `.org-page` dashboard routes** (no office-route probe
  exists yet — this plan adds one).
- `e2e/scenarios/a11y.mjs` must stay at **zero** axe violations.
- `presence-directory.mjs`, `membership-sync.mjs`, `responsive.mjs`,
  `responsive-mobile.mjs`, `rooms.mjs`, `movement.mjs` cover the behaviors listed in
  stage 17 of the brief and must keep passing.

---

## 2. Proposed layout

### 2.1 Office shell becomes a two-column flex layout

```
.office (display: flex; height: 100%)
├── aside.office-sidebar        ← new, left
│   ├── org switcher (restyled existing OrgSwitcher; the ONLY one on screen)
│   ├── scrollable nav column (min-height: 0; overflow-y: auto; sticky section headers)
│   │   ├── CURRENT OFFICE (live rooms of this workspace — §2.3)
│   │   ├── ORGANIZATION nav (dashboard, invitations*)
│   │   ├── TEAMS (collapsible; workspaces + rooms + members under each team)
│   │   ├── ORGANIZATION WORKSPACES (org-wide workspaces, collapsible)
│   │   └── MEMBERS / PRESENCE (search + grouped member list)
│   └── footer (fixed bottom): Invite members*, profile, settings
└── main.office-main (flex: 1; min-width: 0; position: relative)
    ├── .stage (unchanged absolute inset 0, now inside office-main)
    └── the floating world UI (right SidePanel, VideoDock, MediaBar,
        Minimap, SocialControls, dialogs) — unchanged, except:
        the topbar's OrgSwitcher is REMOVED at every width — the sidebar
        header owns it on desktop, the nav drawer owns it on phones (a
        visible topbar switcher overflowed the 320px topbar next to the
        nav + action buttons, pushing the actions toggle off-screen).
```

- The right `SidePanel` stays the **live interaction** surface (roster actions, chat).
  The left sidebar is **navigation + directory presence**: its rows are informational
  and never render roster action buttons (follow/wave/DM stay on the right), so the two
  presence surfaces stay visually and semantically distinct. This split avoids
  duplicating the roster and keeps each surface's scroll ownership clear.
- Dashboard pages (`OrgHome`, `TeamPage`, `WorkspacePage`) keep working unchanged; the
  sidebar links into them via the §2.6 navigation contract. They remain the home of
  management actions; the sidebar is read-mostly.
- Sidebar width 280 px desktop; collapsible to a 56 px icon rail (state persisted via
  the existing `settings` localStorage mechanism); hidden below 700 px.

### 2.2 Sidebar hierarchy mapped to real data

```text
[OrgSwitcher ▾]                        → /api/me orgs[] + POST /api/orgs/{org}/switch (existing)
CURRENT OFFICE — <workspace name>      → live rooms, walk-to, occupancy (§2.3; all roles)
ORGANIZATION                           → hidden for guests (§2.2 guest rule)
  · Office dashboard                   → OrgHome via §2.6 contract
  · Invitations (owner/admin only)     → OrgHome invitations section via §2.6
TEAMS                                  → GET /api/orgs/{org}/teams          [hidden for guests]
  ▼ <Team name> (myRole-gated menu → TeamPage)
    · <team workspace>                 → GET /api/orgs/{org}/workspaces, see predicate below
      · # <room>                       → lazy GET .../workspaces/{ws}/rooms on first expand
      · [Enter office]                 → explicit button, never expand (§2.3)
    · Members                          → .../teams/{team}/members
ORGANIZATION WORKSPACES                → workspaces where access === "org" OR teamId unset
  ▼ <Workspace name>
    · # <room> · [Enter office]
MEMBERS — n online                     → /api/orgs/{org}/members + /presence   [hidden for guests]
  [Search]                             → client-side filter, no per-keystroke requests
  ● Online / ● Away / ○ Offline
[Invite members] (owner/admin)         → existing invitation endpoints, dialog extracted from OrgHome
[profile avatar] [Settings]
```

**Workspace placement predicate (canonical, no duplicates, no drops):** a workspace
renders in ORGANIZATION WORKSPACES iff `access === "org" || !teamId`; every other
workspace renders under its team by `teamId`. `teamId` and `access` are independent
fields (OrgHome's create form allows both), so this single predicate is the source of
truth — no workspace is double-listed and none is dropped.

Naming note: the brief's "General Workspace" level is realized as the team's own
workspace list; **no synthetic grouping level is created**, teams link straight to their
real workspaces. Departments remain a dashboard-only grouping (as today). The old
"Members" row under ORGANIZATION is deliberately gone: the MEMBERS section *is* the org
directory — two entries for one target would be ambiguity, not navigation.

**Guest role rule:** every directory endpoint 403s org guests (`team.go:104`,
`workspace.go:109`, `presence.go:28`, `httpapi/department.go` `listOrgMembers`), so for
`activeOrg.myRole === "guest"` the sidebar renders only: switcher, CURRENT OFFICE,
and the footer (Invite hidden — not permitted; profile, settings). No gated fetch is
ever issued, so no misleading error states can appear. This hiding is UX only; the
server remains the boundary (§7), and the no-403-fetch rule is an e2e assertion (§10).

**Loading / empty / error states** (modeled on OrgHome's existing patterns —
`admin.loading`, `team.empty`, `<p class="error" role="alert">` + retry button):

| Region | Loading | Empty | Error |
| --- | --- | --- | --- |
| Org switcher | per-row busy flag (existing) | "No organization" row (existing) | switch failure keeps menu open + alert row |
| Teams | skeleton rows (`admin.loading`) | "No teams yet" + create shortcut (per role) | alert + retry; section collapses closed |
| Workspaces (per team / org) | inline spinner under the team row | "No workspaces" | alert + retry on the expanded row |
| Rooms (per workspace, lazy) | inline spinner under the workspace row | "No rooms" | alert + retry; expanded state kept |
| Members / presence | skeleton rows + count placeholder | "No members" / "nobody else is online" | alert + retry; last good list stays visible, dimmed |

### 2.3 Room rows — two surfaces, explicitly placed

**CURRENT OFFICE (top of the nav column, all roles):** the rooms of the workspace the
session is actually in. Source: `session.view.currentMap()` areas + live `areaCounts`
occupancy + `locked[]`. The current room carries the selected marker
(`aria-current="true"` + text tag, from the store's `currentArea`). Activating a room
walks the avatar there via a new one-line `session.walkTo(x, y)` that sends the same
`{ t: "go", x, y }` message the world canvas already sends on click (`session.ts:30`);
target tile is the area's center, falling back to the nearest non-solid tile from
`currentMap().solid`. The server path-finds and its existing `go` rejection toasts
failure (`session.ts` `case "go"`). **No "Enter office" button here** — the user is
already in it. Occupancy is live (`areaCounts`), never stale. No new polling, no
client-side authorization.

**Directory rooms (under TEAMS / ORGANIZATION WORKSPACES):** rooms from
`GET .../workspaces/{ws}/rooms`, fetched **lazily on first expand** of that workspace,
kept in `dir` keyed by workspace id, **re-fetched on each re-expand** (occupancy is a
point-in-time HTTP count — the row shows it as a count, not live presence; the CURRENT
OFFICE section is the only live surface). Rows carry lock (`myPerms.view`), occupancy,
moderator badge, archived state. Row click expands/selects; **entering is an explicit
"Enter office" button** on the row — never an accidental side effect of expanding —
using the existing `POST .../enter` + reload flow, with a confirmation when a
conversation is live (entering another workspace tears down the call; that is existing
behavior, we only warn first). The workspace the user is currently in still appears in
the tree; "current" marking matches by display name (`ws.name === store.office`) and
**on zero or ambiguous matches marks no row** — workspace names are not unique
(uniqueness is per-slug within org+team), so the CURRENT OFFICE header remains the
authoritative surface. A uniquely matched row's directory rows come from the same lazy
GET, and its Enter button is replaced by a disabled "You are here" hint. Unauthorized
rooms appear only if the server returns them; the server remains the gate.

### 2.4 Member list

- Context-aware: org directory by default; team context (from the Teams section) shows
  `.../teams/{team}/members`; the office roster stays in the right panel where the
  interaction actions live.
- Row: existing `AvatarCanvas` portrait, display name, presence dot **plus text label**
  (not color alone — a11y rule, and the current roster already does this), org role tag
  for owner/admin, current workspace name from org presence when the member is online
  elsewhere (server-provided; no private-room exposure exists in that API). Directory
  rows are informational — no action buttons (see §2.1 split).
- Presence groups: Online (`available`, `busy`), Away, Offline — `invisible` renders in
  the Offline group (the roster's "looks offline" semantics; the presence endpoint
  returns it verbatim). Statuses map directly to `Person.s` / presence `status`; no DND
  is invented.
- Search filters name + current workspace/team labels client-side; Enter jumps focus to
  the first result; Escape clears; results count announced via `aria-live`.
- Hidden entirely for guests (§2.2 guest rule).

### 2.5 Floating collaboration surface

`VideoDock`, `SpotlightDock`, `MediaBar` and the draggable own-camera tile already
satisfy: correct participant, name tags, mic-off indicator, avatar fallback for
camera-off, share view with expand/fullscreen/PiP, pointer-capture drag with viewport
clamping, own preview labeled "You". **Not present today and added by this plan: a
minimize/expand control** — a "−" affordance on the dock that collapses the video grid
into a small draggable pill (reusing the existing pointer-capture drag), tap restores.
Capture and conversation state are untouched while minimized (consent/invariant 6:
minimizing is a UI change only, it never stops capture). i18n keys for minimize/restore.
Additional change: sidebar collapse must not overlap or shift floating UI (z-index
audit). On phones, the sidebar drawer overlays the world with a scrim; body scroll is
already locked app-wide (`html, body { overflow: hidden }`), and the drawer is the only
new scroll container.

### 2.6 Office ⇄ dashboard navigation contract (specified by mechanism)

- **Office → dashboard.** A sidebar dashboard link does: `history.pushState(url)` +
  `setState({ phase: "org", dashNav: true })`. `OfficeScreen` unmounts →
  `session.stop()` closes the WebSocket and leaves media — **the same teardown a full
  reload causes today** (this is why the live-call confirmation exists). If a
  conversation is live, the link asks for confirmation first ("Leaving the office ends
  the call").
- **`routeMe` gains one rule** (part of the `App.tsx` change): after a 2xx `/api/me`, if
  `dashNav` is set and `location.pathname` matches `/organizations/…`, keep
  `phase: "org"` even when the payload says `inOffice: true`. Without this rule the
  5 s-throttled focus listener (`App.tsx:47-55`) would yank the user back into the
  office on the first tab refocus. Deep-link behavior is deliberately unchanged: a cold
  load of a dashboard URL while `inOffice` still opens the office, because the existing
  enter flow (`POST .../enter` → `location.reload()`) depends on it.
- **Browser Back / Forward.** `App.tsx` also gains a `popstate` listener, guarded with
  `e.isTrusted` (`JoinScreen.tsx:41` dispatches a synthetic `PopStateEvent`; trusted
  browser popstate passes, the synthetic dispatch is ignored — otherwise invite
  acceptance would re-route from a stale pre-accept payload and churn the session). On
  popstate the handler **re-derives `dashNav` from the popped-to URL**
  (`location.pathname` matches `/organizations/…` → set, else clear) and re-runs the
  routing decision from the last `/api/me` payload. Back from a dashNav dashboard
  therefore **returns to the office** (the office is still server-bound — dashNav never
  unbinds it; the `OfficeScreen` remount restarts the session cleanly) and Forward
  **re-opens the dashboard** (the flag is re-derived from the URL Forward landed on,
  not from the stale pre-Back value). Because `dashNav` is always re-derived from the
  URL on popstate, the flag and the URL can never disagree for more than one routing
  pass.
- **Return affordance.** Back is the one-gesture return to the office. There is
  deliberately no dedicated "Return to office" button: re-entering the session's bound
  office has no dedicated endpoint (only per-workspace `enter`), and backend changes
  are out of scope. Enter remains the explicit workspace-switch path.
- **State table** (the contract, auditable):

  | How the dashboard URL was reached | `dashNav` | `inOffice` | Screen shown | F5 on this URL | Back |
  | --- | --- | --- | --- | --- | --- |
  | Sidebar link (pushState) | true | true | dashboard | dashboard (`dashNav` in `sessionStorage` survives the reload) | office (popstate re-derives at `/` → clear) |
  | Cold load / refresh | false | true | office (existing deep-link rule) | office | — |
  | Cold load / refresh, not in office | false | false | dashboard (existing `routeMe`) | dashboard | — |
  | After `enter` + reload | false | true | office | office | — |
  | After org switch | false | false | dashboard (server unbound the office) | dashboard | — |

  With the popstate handler live, the "—" Back cells also have defined behavior: Back
  after an org switch re-routes at `/` to the fallback `OrgPage` (last payload
  `inOffice: false`).

- `dashNav` persists in **`sessionStorage`** (survives F5, never crosses tabs — this is
  what makes row 1's F5 outcome real while row 2's cold-load rule stays intact) and is
  removed on: enter (the enter handler clears the key before the reload), sign-out,
  switching organization, or a popstate to a non-dashboard URL (Back).

---

## 3. Visual design

### 3.1 Relationship to the existing GBA skin

The shipped UI is the handheld-RPG skin (§1.4): cream/white framed panels and Pixelify
Sans over the dark world. **The sidebar is deliberately exempt from the GBA skin** and
renders as modern dark chrome, like a shell around the game: it visually belongs to the
world backdrop (`--bg #1b1830`), not to the floating cream panels. The GBA skin
continues to own everything it owns today (right panel, dialogs, topbar pills, media
bar). The sidebar therefore defines its own literal tokens — it references no
`var(--…)` "existing token", because `theme-gba.css` redefines those at runtime. The
coherence bet (dark chrome + cream panels + purple world in one screenshot) is pinned
as a visual contract in §10: a `screens.mjs` office capture at desktop + phone with the
sidebar open gates the design.

### 3.2 Typography (required compliance fix)

The brief forbids pixel fonts in UI, but `theme-gba.css:21` applies Pixelify Sans to
**every** DOM element today — so compliance requires touching it. Decision point 4;
recommended: **(a) un-skin the font globally** — replace the global `font-family` rule
with the existing sans stack (`ui-sans-serif, system-ui, -apple-system, "Segoe UI",
Roboto`), keeping the OFL-licensed `@font-face` declarations for optional decorative
use. Scope: **DOM UI only.** The in-canvas world text (avatar name labels, area labels,
`WorldView.ts:14 FONT`) keeps Pixelify Sans — it is baked game art over the world, not
application chrome, and the brief explicitly permits pixel art "inside the virtual
office world". The GBA *frames, colors and shadows* — the actual skin identity — stay
exactly as they are. Sidebar text is sans in every case. Sizing: org name 14–15 px /
600; section headings 11 px uppercase letter-spaced muted; nav items 13–14 px; member
names 13–14 px; metadata 11–12 px. Focus stays the app's `:focus-visible` outline
(coral, 3 px). New icons are inline SVG strokes in `Icons.tsx` (currentColor,
`aria-hidden`), no icon dependency added.

### 3.3 Palette options (literal values)

**Option A (recommended) — Tilework-tinted dark chrome:**

| Token | Value | Note |
| --- | --- | --- |
| `--nav-bg` | `#14121f` | darker than the world's `--bg`, reads as chrome |
| `--nav-surface` | `#1b1830` | matches the world backdrop |
| `--nav-hover` | `#252040` | |
| `--nav-selected` | `#2d2752` | |
| `--nav-ink` | `#f2eefc` | 13.5:1 on `--nav-bg` |
| `--nav-muted` | `#a49fc4` | 6.1:1 on `--nav-bg` |
| `--nav-accent` | `#3cc9b0` | Tilework teal (styles.css value) |
| presence | online `#48d088`, away `#f0b232`, offline `#80848e` | AA-checked on dark |

**Option B — the neutral palette from the brief** (`#1E1F22 / #232428 / #2B2D31 /
#35373C / #F2F3F5 / #B5BAC1 / #949BA4`, online `#23A55A`, away `#F0B232`, offline
`#80848E`), accent still `#3cc9b0`. Two-tone app: neutral chrome, GBA panels, purple
world.

---

## 4. State management and synchronization

- Extend the store with: `sidebarOpen` (mobile drawer), `sidebarRail` (desktop collapse),
  `navExpanded` (map keyed **per org slug**, persisted), `dashNav` (§2.6 override,
  persisted in **`sessionStorage`** — survives F5, never crosses tabs), and a directory
  cache: `dir: { orgSlug, teams, workspaces, rooms: Map<wsId, RoomSummary[]>,
  members, presence, fetchedAt }`.
- Directory loads once per org slug on sidebar mount; presence refreshes on the existing
  30 s cadence + window focus (same pattern OrgHome uses — one new interval total, same
  cadence, sidebar-lifetime only, cleared on unmount). No other new intervals.
- **Stale-response guard**: every fetch closure captures the `orgSlug` it was issued for
  and is dropped if the active org changed (the `live` flag pattern OrgHome uses); lazy
  room fetches carry the same guard plus their workspace id. A slow response from the
  previous organization can never overwrite the new one. Org switch reuses
  `POST /switch` + `refreshMe()` + URL update (existing, refresh-safe).
- **Scroll reset on org switch is structural**: switching organizations routes to the
  dashboard phase, which unmounts the office and the sidebar; returning to an office
  mounts it fresh with `navExpanded` restored for that slug. No manual scrollTop juggling.
- Navigation never mutates membership data; it only reads. Enter is the existing
  enter + reload path (with the §2.3 live-call confirmation).
- After invitation acceptance / join approval / removal, the existing `refreshMe()` on
  focus plus the membership-sync tests cover re-sync; the sidebar refetches its
  directory when `activeOrg` identity or `myRole` changes (guest ⇄ member flips which
  sections render).

## 5. Responsive behavior

| Range | Sidebar |
| --- | --- |
| ≥ 1200 px | Expanded 280 px, toggle to 56 px rail, persisted |
| 700–1199 px | Defaults to rail; expands as overlay with scrim; world stays usable |
| < 700 px | Hidden; a nav button (distinct glyph from the actions ☰, left side of the topbar) opens the sidebar as a full-height drawer (85vw, max 320px, height in `dvh` like the existing `tb-drawer` at styles.css:326) with scrim; close on selection, close on Escape/backdrop; safe-area padding; independent scroll |

Rail mode keeps org identity reachable without a second switcher: the rail shows the
org avatar; activating it opens the same switcher menu — exactly one switcher on screen
extends decision point 5's rule to the rail.

Section headers inside the nav column are `position: sticky` (they group long scroll
regions and stay labeled); the switcher and footer are outside the scroll container.
The existing `#tb-drawer` (actions) is kept **unchanged** on phones so
`drawer-toggle.mjs` and the fixed tap-through bug stay green; the two controls have
different glyphs and screen positions (left nav vs right actions). Merging them into one
drawer is possible but touches a tested bug fix — flagged as a decision point.

Scroll ownership: `.office` never scrolls (fixed-viewport app, `html/body overflow:
hidden` already). Exactly three new scroll containers, each with `min-height: 0` +
`overflow-y: auto; overflow-x: hidden`: the sidebar nav column, the mobile drawer, and
the invitation dialog body (the `Modal` component already traps focus and closes on
Escape).

## 6. Accessibility

- `<nav aria-label="Office navigation">` landmarks; every collapsible section is a
  `<button aria-expanded aria-controls>`; nav items are real buttons (SPA nav via
  handlers, never bare links that reload the app).
- Presence = dot + text; role badges are text; lock state = icon + `aria-label`
  ("Locked room"); current room indicated by text marker + `aria-current="true"`.
  Nothing is color-only.
- Drawer: `role="dialog" aria-modal` on mobile, focus moved in on open, restored on
  close, Escape and scrim click close, focus trap while open.
- Keyboard: sections and items are in tab order; search Escape clears; Enter activates;
  the `a11y` scenario must stay at zero violations.
- All strings through `i18n.ts`; no inline copy.

## 7. Security and permission boundaries

- Frontend renders only what the server returns; `myRole` gates **visibility of
  invitation links** (owner/admin, as today on OrgHome) and management shortcuts.
  Guests never issue requests the server would 403 (§2.2 rule) — hiding the section is
  a UX decision, the server remains the actual boundary (verified guest gates:
  `team.go:104`, `workspace.go:109`, `presence.go:28`, `httpapi/department.go`
  `listOrgMembers`; payload exclusion `store/department.go:302`). Room entry, workspace
  enter, and member lists stay server-authorized (`httpapi/roomperm.go`,
  `server/internal/authz/roomaccess.go`); the sidebar adds no client-side access logic.
- No coordinates, private-room occupancy, or member emails beyond what existing
  endpoints already expose to the current UI.
- Invitation dialog reuses the existing endpoints, role options, max-use and email
  delivery flow — no second invitation system.

## 8. Performance constraints

- Directory = 3 GETs per org (teams, workspaces, members) + presence every 30 s +
  **room lists on demand** (one GET per workspace on first expand, **re-fetched on every
  re-expand** — the cache dedupes concurrent/duplicate fetches while a workspace stays
  expanded, it does not amortize across expands; never eager, never N+1 across all
  workspaces at mount). Search is client-side memoized.
- **Store churn rule**: the 30 s presence poll writes only the `dir` slice; every
  sidebar section subscribes through narrow `useStore` selectors (e.g.
  `s.dir.presence`, `s.navExpanded`-per-slug) so the world-adjacent tree does not
  re-render on directory ticks.
- Sidebar state changes must not touch the Pixi app except through the rAF-coalesced
  `ResizeObserver` (which triggers the existing `layout()`); no React re-render of the
  world. Sidebar is plain DOM; no allocations in tick paths.

## 9. Implementation plan (files)

New:
- `web/src/ui/OfficeSidebar.tsx` — sidebar shell, sections (incl. CURRENT OFFICE),
  collapse/rail, drawer mode.
- `web/src/ui/MemberDirectory.tsx` — `MemberSearch` + grouped member list + presence dots.
- `web/src/ui/InviteMembersDialog.tsx` — extracted from OrgHome's invitation form
  (OrgHome refactored to use it; no behavior change there).
- `web/src/ui/useOrgDirectory.ts` — fetch + cache + stale-guard + lazy rooms hook.

Modified:
- `App.tsx` — the §2.6 changes: the `routeMe` `dashNav` rule and the `popstate`
  listener (idempotent; deep-link behavior unchanged).
- `e2e/run.mjs` — append `sidebar` to the hardcoded scenario manifest (`run.mjs:21`) so
  the default suite and the gauntlet run it.
- `OfficeScreen.tsx` — layout wrapper, sidebar mount, mobile nav button, topbar
  switcher removed while the sidebar is visible (§2.1).
- `styles.css` — flex shell, literal `--nav-*` tokens, rail/drawer styles, sticky
  section headers, scroll containers.
- `theme-gba.css` — **one rule**: the global pixel-font `font-family` (line 21) becomes
  the sans stack (decision point 4a). Frames/colors/shadows and in-canvas text
  untouched.
- `store.ts` — sidebar + directory + `dashNav` state slices (narrow-selector friendly).
- `WorldView.ts` — rAF-coalesced `ResizeObserver` on the host driving `app.resize()`,
  disconnected in `destroy()`.
- `session.ts` — `walkTo(x, y)` sending the existing `{ t: "go", x, y }` message.
- `VideoDock.tsx` — minimize-to-pill / restore control (drag machinery reused).
- `i18n.ts` — new keys (nav sections, states, minimize/restore, confirmations).
- `OrgSwitcher.tsx` — restyle to sidebar header (menu behavior unchanged).
- `OrgHome.tsx` — use extracted `InviteMembersDialog`; add the `dashNav` key-clear
  before its enter-reload (`OrgHome.tsx:100-104`, §2.6).
- `TeamPage.tsx` — add the `dashNav` key-clear before both enter-reload sites
  (`TeamPage.tsx:62-65` and the WorkspacePage enter at `TeamPage.tsx:181-185`; without
  it, office → sidebar link → dashboard Enter silently re-lands on the dashboard, and
  §10's "Enter returns to the office" test goes red).

Not touched: server packages, protocol, media/LiveKit code, art, the GBA skin's visual
rules, in-canvas world text (`WorldView.ts FONT`), dashboard page logic (the only
dashboard edits are the mechanical `dashNav` key-clears listed above), backend
migrations (none).

## 10. Testing plan

New `e2e/scenarios/sidebar.mjs` (gated red-first where behavior changes):
- **Navigation (§2.6)**: a dashboard link from the office renders the dashboard (not a
  silent URL change); a tab-refocus while on the dashboard does NOT yank back into the
  office (`dashNav` holds); **browser Back returns to the office (popstate clears
  `dashNav`), Forward re-opens the dashboard**; Enter returns to the office.
- Org switching updates nav + no stale data (slow-response interception); team/workspace
  expand state persists per org across navigation.
- Rooms: lazy room fetch is **not eager, fires on first expand, re-fires on re-expand,
  never N+1 across workspaces at mount**; room rows show lock/occupancy; CURRENT OFFICE
  walk-to-room walks or toasts; current room shows the selected marker.
- Member search filters online/offline; invite dialog visible only to owner/admin and
  creates an invitation; **guest role sees only switcher + CURRENT OFFICE + footer and
  issues no gated (403-producing) fetches**.
- Collapse/rail resize keeps canvas resolution correct (assert `__tilework.view`
  renderer size equals host size after toggle); minimize pill restores the dock;
  Escape/scrim close the mobile drawer.
- **"Enter office" from the tree asks for confirmation when a conversation is live** and
  proceeds (tearing down) when confirmed.
- **Error/retry states**: intercept 500 on `/teams` (and one room list) → alert + retry
  renders, retry recovers; last-good list stays visible with presence errors.

Extended:
- `layout.mjs` — add the missing **office-route** scroll probe; new containers must not
  be `STUCK`, no horizontal overflow.
- `a11y.mjs` — zero violations **plus**: computed `font-family` of `body` and a sidebar
  button is the sans stack (not Pixelify Sans) after the theme edit.
- `responsive.mjs` + `responsive-mobile.mjs` — must keep passing their **existing**
  ten-viewport matrix (320×568, 360×800, 375×812, 390×844, 430×932, 768×1024,
  1024×1366, 1366×768, 1440×900, 1920×1080 — already defined in `responsive.mjs`); the
  delta is new probes for the sidebar's expanded / rail / drawer states at those sizes,
  portrait and landscape where relevant.
- **Visual contract**: `node screens.mjs` (after a build; needs the game server via
  `TILEWORK_APP`/`TILEWORK_API`) captures the office **with the sidebar open** at
  desktop + phone into `site/assets/` — the sidebar variant skips screens.mjs's UI-hide
  step. Acceptance is manual design review recorded as gauntlet evidence in the final
  report (per AGENTS.md evidence rules), plus a smoke assertion in `sidebar.mjs` that
  the sidebar renders viewport-clamped at desktop and phone.
- Existing suites (`movement`, `rooms`, `membership-sync`, `invitation-navigation`,
  `drawer-toggle`) must pass unchanged.

Verification gates (Stage 5): `go vet ./... && go test -race ./...`,
`tsc --noEmit`, `vite build`, `node scripts/lint-web.mjs`, `scripts/gauntlet.sh`
targeted scenarios.

## 11. Explicitly out of scope

No backend/protocol changes; no new presence states (no DND); no database migrations;
no new npm dependencies; no management CRUD in the sidebar (stays on dashboards); no
changes to dashboard pages beyond reusing the extracted invite dialog; no rewrites of
the world engine, media stack or map format; no commits/pushes. The GBA skin's frames,
colors and shadows are unchanged — the only theme-gba.css edit is the global font
family (decision point 4). In-canvas world text keeps Pixelify Sans (game art, §3.2).

Known backend limitation, out of scope here: `/api/me` reports *whether* the session is
in an office but not *which* (`server.go:556`); every "current workspace" UI must
name-match until it returns an identifier — §2.3's ambiguity rule is the workaround,
and a future `office` slug/id in `/api/me` is the clean fix (worth its own backend
change, not this one).

## 12. Decision points for approval

1. **Palette**: Option A (purple-tinted dark chrome, recommended) vs Option B (neutral
   grays from the brief). Values are literal in both; the sidebar is exempt from the
   GBA skin either way.
2. **Mobile controls**: keep the two-drawer split (nav left, actions right — preserves
   `drawer-toggle.mjs` exactly) vs merging into a single drawer (touches a bug fix
   regression test).
3. **Room interactions**: live rooms = walk-to via `session.walkTo` (recommended);
   directory rooms = expand/select, explicit "Enter office" button with a live-call
   confirmation (recommended — prevents accidental call teardown).
4. **Typography**: (a, recommended — required for brief compliance) un-skin Pixelify
   Sans globally to the sans stack; GBA frames/colors stay; in-canvas world text keeps
   the pixel font. (b) sidebar-only sans with the rest of the app staying pixel — NOT
   compliant with the brief's "all application UI" rule, listed only for completeness.
5. **Topbar switcher**: removed at every width (recommended, implemented — one
   switcher on screen; the nav drawer owns it on phones, including rail mode) vs
   kept for redundancy (two live switchers; not recommended).

## 13. Review log

- Round 1 (glm-5.3, max thinking): **NOT SATISFIED** — 1 blocker / 4 major / 4 minor.
  All addressed: typography premise corrected against `theme-gba.css` (§1.4, §3),
  per-region loading/empty/error table + guest rule (§2.2), lazy room fetch spec +
  perf correction (§2.3, §8), video minimize/expand added (§2.5), `app.resize()` + rAF
  precision (§1.5), walk-to target tile + selected state + data source (§2.3), sticky
  headers / dvh / scroll reset (§5, §4), factual nits (§1.2, §1.6). Objections adopted:
  explicit enter affordance + live-call confirmations, informational directory rows,
  narrow store selectors.
- Round 2 (glm-5.3, max thinking): **NOT SATISFIED** — F1–F9 all CONFIRMED-RESOLVED;
  new: N1 blocker (SPA-nav premise false — `routeMe` forces `play` while `inOffice`;
  pushState+refreshMe from the office is a silent no-op) → replaced by the §2.6
  navigation contract specified by mechanism (`dashNav` override, focus-refresh safety,
  teardown asymmetry stated as design, `App.tsx` added to §9, e2e added); N2 major
  (live rooms had no placement) → CURRENT OFFICE section pinned at the top of the
  hierarchy (§2.1, §2.3); N3 (lazy-fetch test contradiction) reworded (§10); N4
  (workspace placement predicate) made canonical (§2.2); N5 (in-canvas pixel text)
  scoped as game art (§3.2, §11); N6 (duplicate switcher) resolved — topbar switcher
  removed while sidebar visible (§2.1, §12.5); N7 (ORGANIZATION rows + guest
  treatment) resolved — Members row removed, guests see only switcher + CURRENT OFFICE
  + footer (§2.2); N8 (test gaps) → font assertion, error/retry, enter confirmation,
  navigation tests added (§10); N9 citations tightened (§1.1, §7). Objections adopted:
  visual-contract screenshot gate, cache-honesty wording, keep no-403-fetch as e2e.
- Round 3 (glm-5.3, max thinking): **NOT SATISFIED** — N1–N9 all CONFIRMED-RESOLVED
  with mechanisms re-verified; new: NF1 major (browser Back/Forward after a dashNav
  pushState unspecified → stateful URL/UI desync via the stale flag + focus listener)
  → §2.6 now specifies the popstate contract (idempotent handler, clears `dashNav`,
  Back returns to office, Forward re-opens dashboard) plus an auditable state table and
  the return-affordance decision (Back is the gesture; no dedicated button — no
  re-enter endpoint exists); Back/Forward outcomes added to §10. NF2 (current-workspace
  marking mechanism) → name-match with mark-nothing-on-ambiguity rule, CURRENT OFFICE
  header authoritative (§2.3). NF3 (`locked[]` mis-attributed to the minimap) →
  SocialControls cited (§1.3). NF4 (`run.mjs` hardcoded manifest) → `e2e/run.mjs`
  registration added (§9). NF5 (responsive matrix presented as new) → reworded as
  existing matrix + sidebar-state probes (§10). NF6 (visual-contract gate had no
  enforcement path) → command, output location, and acceptance step specified, plus a
  smoke assertion (§10). NF7 (`invisible` presence unplaced) → renders in the Offline
  group (§2.4). Objections adopted: §2.6 state table, return-affordance rationale,
  rail-mode switcher rule (§5), `/api/me` office-identifier API-smell note (§11).
- Round 4 (glm-5.3, max thinking): **NOT SATISFIED** — NF1–NF7 all RESOLVED (evidence
  re-verified, including the `run.mjs:21` manifest and `screens.mjs` env/output claims);
  new, all inside the new §2.6 contract: NEW-1 major (popstate only cleared `dashNav`,
  so Forward could not re-open the dashboard and would desync URL/screen again) →
  the handler now **re-derives `dashNav` from the popped-to URL** (set on
  `/organizations/…`, else clear); NEW-2 major (the F5 cell required a persistence
  carrier that was never named) → `dashNav` persists in **`sessionStorage`**
  (survives F5, never crosses tabs), removed by enter/sign-out/org-switch/non-dashboard
  popstate, with the enter-clear happening before the reload; NEW-3 minor (the new
  app-wide listener would have activated JoinScreen's vestigial synthetic popstate and
  re-routed from a stale payload) → handler guarded with `e.isTrusted`. Objection
  adopted: the table's "—" Back cells now have defined behavior (footnote under the
  state table).
- Round 5 (glm-5.3, max thinking): **SATISFIED** — NEW-1/2/3 all CONFIRMED-RESOLVED
  with full mechanism re-traces: every state-table cell was reproduced against the code
  (not asserted), the `sessionStorage` carrier was validated as the only one satisfying
  all rows (and incidentally fixes dashboard-breadcrumb full reloads too), and the
  `isTrusted` guard closes the synthetic-popstate misfire. One non-blocking minor
  (R5-1) adopted immediately: §9 now names the `dashNav` key-clear at all three
  dashboard enter-reload sites (`OrgHome.tsx:100-104`, `TeamPage.tsx:62-65`,
  `TeamPage.tsx:181-185`) and `TeamPage.tsx` joins the modified list. **Review loop
  concluded after 5 rounds.** Implementation still awaits user approval plus the five
  decision points in §12.

- Implementation review (Stage 6): QA (glm-5.3-flash), code review ×2 (glm-5.3-flash +
  gemini-3.8-flash), security (glm-5.3-flash — gemini capacity was exhausted; the same
  brief was covered by the GLM delegate). Verdicts NEEDS FIXES; all blocker/major/minor
  findings were applied: mobile invite modal lifted to OfficeScreen (rendered inside the
  display:none drawer = dead button on phones), member/workspace/teams error states now
  alert + retry (per-endpoint failed flags, fetch r.ok checked), presence dots colored
  per group, video pill keyboard restore + drag geometry (top/bottom conflict) + reset on
  new conversation + z-index under modals (scrim raised to 70), dock toggle clipped by the
  dock's overflow:auto, drawer dialog contract (role=dialog, aria-modal, focus trap,
  focus restore), landmark renamed "Office navigation", narrow per-section store
  selectors (§8), areaCounts moved into CurrentOffice, guest/absent-org clears the
  directory, stale-payload sign-out fix, nav history dedupe, enter busy-guard,
  TeamMembers loads on mount when persisted-expanded, workspace aria-controls,
  invitations deep-link anchor, dead code/keys removed, e2e: account-switch stale
  directory regression test (F1 security) + minimap-walk/M-hides fixes in presence.mjs.
  Deferred explicitly (recorded per the evidence rules): the §10 guest/invite-creation/
  slow-response/500-retry browser probes and the §3.1 visual-contract screens.mjs
  capture (command: TILEWORK_APP/API node e2e/screens.mjs after a build) — the server
  side of those gates is covered by auth/access/rooms/membership-sync suites; the
  capture remains the one ungated design bet.
