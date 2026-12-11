# Design: quick wins — busy with expiry, room occupancy indicators, reduced motion, update banner

Date: 2026-12-12
Status: approved in chat (2026-12-11); spec review pending

## Context

This pack is item 1 of the [feature portfolio brainstorm](2026-12-11-feature-portfolio-brainstorm.md)
(items A3, A6, E1, C4). It is small, visible, low-risk work queued **after the
in-flight *stabilize & secure* round lands** — it does not interleave with that
round or with any other pack on the shared tree. One gauntlet round, red-first
per item. No architectural choice changes, so there is no ADR for the pack
itself; F4's version stamping touches the build/deploy contract and gets one
short decision record of its own.

## Goal

Four improvements a person or an administrator notices on day one, each with
measured evidence, none breaking the invariants: server-authoritative state, no
per-frame sends, bounded queues, consent-gated capture, no content in logs.

## Design

### F1 — Busy with expiry (A3)

**Behaviour.** The status menu (`web/src/ui/StatusMenu.tsx`) gains "Busy for
15 / 30 / 60 min" entries and a "Custom…" numeric input (1–240 minutes,
client-validated, server-clamped). The person's own chip shows the remaining
time, in whole minutes rounded up ("Busy · 23 min"; under a minute shows
"<1 min"). When the expiry passes, **the server** flips the person to
`available` through the same roster path a manual status change uses — the
client never self-flips. Plain busy without a duration **preserves** a pending
expiry: the reconnect path re-asserts the same status without a duration, and
clearing there would silently kill the timer on every reconnect. Any different
status clears it, and busy with a valid duration (1–240) re-arms it. Others
never see a countdown; they just see `busy` and then the roster update.

**Server.** `st` (handled in `server/internal/httpapi/ws.go` case `"st"`)
gains an optional `m` (integer minutes 1–240). Out-of-range or non-integer `m`
is treated as absent (plain busy), matching the clamp-unknown-values
convention. World state gains a per-player `statusUntil` (zero value = none).
Expiry is evaluated in the existing tick loop; the requirement is **no
per-tick allocation when no expiry is pending** — keep a count of pending
expiries (or follow the existing `pendindex.go` pattern) so the common case is
a single integer compare. `hello`'s status payload gains `se` (seconds
remaining) so a reconnect shows the right countdown; `p` records are unchanged.

**Honesty edge.** Expiries live in memory only: a server restart drops them
and everyone with a stale `busy` stays busy until they change it. Documented in
`docs/protocol.md`.

**i18n.** All new strings (menu entries, custom input label, chip format) go
into `web/src/i18n.ts`; nothing inline. The status menu is already an
axe-audited surface; the custom input gets a proper label.

**Tests (red-first).**
- Go: expiry reverts to `available` and broadcasts the roster update; `m` of 0,
  241, negative and non-integer each yield plain busy; a different status
  clears a pending expiry, plain busy preserves it and a new valid duration
  re-arms it; `hello` carries `se` while one is pending and not after a
  restart.
- E2e: through the real status menu, set a custom 1-minute busy; own chip
  counts down; a second browser sees `busy`, then `available`. Adds roughly
  70 s of scenario wall time — accepted, and the scenario notes it.

### F2 — Room occupancy and live-call indicators (A6)

**Behaviour.** People-panel room rows show "N here" and a "call live" marker
when that room's group has an active conversation. The marker's icon carries an
accessible name (new i18n key; accessible names stay byte-identical under the
e2e law — this is a new name, not a changed one).

**Server.** The `ac` broadcast (built in `server/internal/world/presence.go`)
gains a parallel `cc` array, same length and order as `c`: the number of
members whose current conversation is a **room group** anchored in that area
(meeting rooms, private offices). Defined narrowly on purpose: open-floor
proximity conversations are attributed to no area (no fuzzy majority logic),
and spotlight is not a room group. `cc` is computed in the same pass that
already computes `c`, from conversation membership that pass already holds —
no new all-pairs iteration. The existing ≤2 s on-change discipline and its
allocation behaviour are unchanged.

**Protocol.** `ac` gains `cc`; `web/src/net/protocol.ts`, `docs/protocol.md`
and the world tests change together.

**Minimap.** Optional in this pack: if the minimap painter makes a live dot on
room labels cheap, it rides along; the guaranteed surface is the people panel.

**Tests (red-first).**
- Go: two members in a Boardroom conversation → `cc[Boardroom] == 2`; both
  leave → 0; an open-floor call in the social area changes no `cc` entry; the
  broadcast still fires only on change.
- E2e: two people share a room call through the real controls; the room row
  shows the count and the marker; leaving clears it; the marker's accessible
  name is asserted.

### F3 — Reduced motion (E1)

**Behaviour.** A `reducedMotion` setting: `'auto' | 'on' | 'off'`, default
`'auto'` (follow `prefers-reduced-motion`), persisted to
`localStorage['tilework.reducedMotion']` following the existing `highContrast`
pattern in `web/src/store.ts`, and applied as `data-motion="reduced" | "full"`
on the root element the same way `theme-gba.css` applies high contrast. In
`'auto'` the client listens to `matchMedia` changes live.

**Essential vs decorative (explicit).**
- CSS: under `[data-motion="reduced"]`, animations and transitions (toasts,
  banners, drawer, dialogs) collapse to zero duration and distance. The two
  existing narrow `prefers-reduced-motion` spots in `styles.css` (`.rec-dot`,
  `.rec`) fold into this system instead of staying one-offs.
- PixiJS: the dance (emo 8) renders a static frame; emote float/bounce and pet
  idle bounce are disabled.
- Kept on purpose: the avatar and pet **walk cycles** (functional information),
  focus rings, all keyboard navigation.

**Tests (red-first).**
- Web unit: resolution logic for `auto` (with matchMedia true and false),
  `on`, `off`.
- E2e: emulate `prefers-reduced-motion: reduce`; raise a toast through a real
  control; computed `animation-duration` on it is `0s`; switch the setting to
  `off` through the real settings dialog and the same computed style is
  non-zero. Direct computed-style gate, since axe cannot judge motion — the
  same reasoning as the recorded colour gate.

### F4 — Update banner (C4)

**Behaviour.** The server stamps its build version (git short commit via
`-ldflags -X`, default `dev` for `go run` and tests, so development restarts
never banner-churn) and exposes it in `hello.cfg.ver`. A client that has seen
version A and receives version B queues a dismissible banner: "A new version
is available — refresh when you're free." with a Refresh button
(`location.reload()` — an explicit user action; **never an automatic
reload**). The banner renders only while no conversation is live; if one is
live it waits for `conv` leave, consistent with the meeting-workspace
conventions. A first-seen version is stored silently, no banner.

**Build.** The Dockerfile passes the stamp; the built image must report a
non-`dev` version in `cfg.ver` (checked in the Docker verification, not just
locally). One short decision record (next free number) captures the stamping
choice and the never-auto-reload rule.

**Tests (red-first).**
- Web unit: first-seen stores silently; changed queues the banner; same does
  nothing; a live conversation defers it until leave.
- E2e: seed `localStorage` with an old version before a real join → banner
  appears once idle, dismiss works, no banner when the version matches.
- Docker: image build includes the stamp; connect and read `cfg.ver`.

## Acceptance criteria

1. **AC1 (F1):** from the real status menu a member sets a 15-minute busy
   (and a custom 1–240 one); their chip counts down; on expiry the server sets
   `available` and both browsers agree; plain busy still works and preserves a
   pending expiry (any different status clears it, a new valid duration
   re-arms it); invalid `m` yields plain busy; a restart drops pending
   expiries without client errors.
2. **AC2 (F2):** while two people share a meeting-room call, the room row
   shows the occupancy count and a call-live marker with an accessible name;
   when the call ends the marker clears within the existing 2 s on-change
   discipline; an open-floor call changes no `cc` value anywhere.
3. **AC3 (F3):** with reduced motion active (media query or setting `on`),
   toasts render with zero CSS animation and the dance is a static frame, while
   the walk cycle still animates; setting `off` on a reduce-emulated browser
   restores full motion; the setting persists across a reload.
4. **AC4 (F4):** a client that has seen version A joins a server running
   version B and sees a dismissible banner with a working Refresh once no
   conversation is live; a fresh browser sees no banner; a dev server never
   banners; the Docker image reports its real version in `cfg.ver`.

## Testing and evidence

Red-first per item, then the whole gauntlet: gofmt, go vet, `go test -race`,
tsc, tsc-tests, vite build, web lint, web unit, site build, govulncheck,
pnpm audit, and the 33-scenario browser suite. Docs land in the same change:
`docs/protocol.md` (`st.m`, `hello` `se`, `cfg.ver`, `ac.cc`),
`docs/status.md` (one row, executed results only), the README features table,
the F4 decision record (next free number at implementation time), and a status
note on the portfolio doc. Nothing is claimed beyond what ran.

## Risks

- **`cc` on the hot path:** computed inside the existing `ac` pass; if the
  diff is not obviously allocation-free, measure with the existing 300-player
  tick microbenchmark before merging.
- **E2e wall time:** F1 adds ~70 s once; keep it out of the tight loops other
  scenarios wait on.
- **Essential/decorative split:** the walk cycle and focus affordances must
  never be disabled; the list is written into the code, not just this spec.
- **ldflags through Docker:** must not break local `go run` (default `dev`);
  verified in the image build, not assumed.
- **Shared tree:** implementation starts only after the stabilize & secure
  integration completes; sequential edits, explicit-path commits.

## Out of scope

Everything else in the portfolio (packs 2–5 and the backlog); minimap live
dots if they are not cheap; persistence for status expiries; automatic reloads;
any change to the consent model.
