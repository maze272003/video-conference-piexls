# Feature portfolio brainstorm (2026-12-11)

A self-interrogation pass over the whole product: what is missing, what serves
*daily-use retention*, *admin activation* or *hosting trust*, and what order the
work should happen in. **Nothing here is implemented.** Every item is a proposal
that still needs its own spec, plan, red-first checks and a green gauntlet run.
Items already on the [roadmap](../../roadmap.md) are marked **(RM)** — they are
listed for completeness, not re-proposed.

Ground rules taken from the repository's invariants: the server stays
authoritative, nothing is sent per frame, queues stay bounded, consent still
gates every capture, and no message content is ever logged or audited.
Out of scope everywhere below: native apps, a marketplace, enterprise
integrations, 3D worlds, and server-side AI transcription.

## Method

Each answer below drove the list: who hires the product and for what job (teams
of ~10–75; self-hosters; three paying hosted customers by April 2027), where a
team's first week fails, what an admin of a 25-seat office lacks, what keeps the
tab open all day, what fits the "state changes, not streams" architecture, what
makes the efficiency claim *visible*, what strengthens the privacy story, what
keeps a paying customer from churning, and what a security/QA review flags.
Rejected with reasons: typing indicators (borderline per-frame sends, against
the backpressure spirit), E2EE media (server-distributed keys would fake the
guarantee), chat search and attachments (scope creep), arcade games (far from
the paying-customer path), webhooks (enterprise-adjacent), server-side
transcription (out of scope).

## The list

Sizes: S ≤ a day, M a few days, L a week+.

### A. Talk and meeting experience

| # | Feature | Why | Size |
|---|---|---|---|
| A1 | Push-to-talk (hold V/Space, per-conversation toggle) | Noisy homes; mic closed = no audio published, so it saves bandwidth and CPU on-mission | S–M |
| A2 | Noise suppression toggle (browser constraints / LiveKit filter, whatever is actually testable) | Cheap perceived-quality jump for remote work | S |
| A3 | Busy with expiry ("Busy for 25 min", auto-revert to available) | Removes friction; expiry lives in server memory only | S |
| A4 | Hand-raise queue and host controls in any meeting room | The RM stage item has this; rooms need it today | M |
| A5 | Shared countdown-timer object (admin-placeable; powers breakouts, pomodoro) | State-change protocol fit; zero per-frame traffic | M |
| A6 | Room occupancy and live-call indicators ("Boardroom · 3 · call live") | Answers "where do I go"; per-area counts already exist (`ac`) | S–M |
| A7 | Call-quality pill and opt-in quality telemetry (RTC stats; never any content) | Makes the efficiency promise operator-visible | M |

### B. Admin, moderation and security

| # | Feature | Why | Size |
|---|---|---|---|
| B1 | Moderation suite concretized (RM — promote): temporary ban with expiry, admin mute, report inbox, office-chat message deletion; audit rows never contain content | Roadmap admits the gap; a hard blocker for paying businesses | L |
| B2 | In-product admin dashboard (tick time, queue depths, online counts, recent audit) | Non-expert self-hosters cannot scrape Prometheus | M |
| B3 | Session management (active session list, "log out everywhere") | Standard account security, missing today | S–M |
| B4 | TOTP two-factor (recovery codes already exist) | Paying-customer table stakes | M |
| B5 | Chat retention policy per org, and an audited admin chat export | GDPR story; self-hoster trust | S–M |
| B6 | Per-org branding (logo and accent colour on join screen and shell) | Cheapest perceived-customization win for hosted plans | M |
| B7 | Map-editor ergonomics: undo/redo, copy/paste region, room templates | The admin's first 30 minutes; today one bad paint is unrecoverable | M–L |

### C. World and social

| # | Feature | Why | Size |
|---|---|---|---|
| C1 | Desk claiming (a member claims an unassigned desk; admin can reassign) | Ownership drives daily return visits; builds on office assignment | M |
| C2 | Day/night cycle and weather ambience (pure local art, zero bandwidth) | On-brand charm that costs nothing on the network | S |
| C3 | Multi-floor offices (portals that switch maps; minimap floor tabs) | 2D, not 3D — strategic for orgs beyond one map | L |
| C4 | Update banner ("new version — refresh when free") | Self-hosters have no signal today; never reloads mid-call | S |

### D. Platform, ops and validation

| # | Feature | Why | Size |
|---|---|---|---|
| D1 | PWA installability (manifest + minimal service worker for the static shell; not a native app) | Feels installed without crossing the out-of-scope line; needs CSP and WebSocket care | M |
| D2 | Bundle splitting of rarely used dialogs (RM — promote from known issue) | 900 kB first load hurts activation | M |
| D3 | Chaos e2e: SFU restart and network loss mid-call | Extends `resilience`; proves client recovery honestly | M |
| D4 | Evidence backlog (RM): TURN relay test, two-hour soak, 2 vCPU / 4 GB reference run | Required before any capacity claim | M |

### E. Accessibility and inclusivity

| # | Feature | Why | Size |
|---|---|---|---|
| E1 | `prefers-reduced-motion` support plus a motion setting (same pattern as `highContrast`) | Small, standard, missing | S |
| E2 | Non-visual "text map" mode v1 (roster-driven navigation, room announcements, walk-to) | Roadmap-admitted gap; a genuine differentiator even as v1 | M–L |
| E3 | i18n extraction gate (lint keeps new user-facing strings in the dictionary; languages still wait for demand) | Keeps the translation door open cheaply | S |

## Decomposition and proposed order

The list spans independent subsystems, so it is decomposed into packs. Each pack
gets its own spec → plan → implementation cycle and its own gauntlet round.
**All packs queue behind the in-flight *stabilize & secure* round** — they do not
interleave with it, or with each other on the shared tree.

| Order | Pack | Items | Why this order |
|---|---|---|---|
| 0 | *(in flight)* Stabilize & secure | existing spec | Comes before everything; CI honesty first |
| 1 | Quick wins | A3, A6, E1, C4 | Low risk, visible, one round |
| 2 | Talk experience | A1, A2 | Highest daily-use win; reduces load, on-brand |
| 3 | Moderation suite | B1 | Biggest paying-customer blocker |
| 4 | Observability | B2, A7 | Makes the efficiency claim measurable |
| 5 | World and retention | C1, C2 | Ownership and charm, small cost |
| backlog | Everything else | A4, A5, B3–B7, C3, D1–D4, E2, E3 | Scheduled after the first paying customers tell us which matters |

**Status note (2026-12-12):** pack 1 (the quick wins) is implemented (this round; see [docs/status.md](../../status.md) for the executed evidence).

Dependency notes: A6 is a protocol change (`ac` extension), so it updates
`web/src/net/protocol.ts`, `docs/protocol.md` and the world tests together.
A1/A2 touch capture settings but not the consent model — consent still gates
everything before push-to-talk can publish. B1 touches the store, the admin API
and the audit rules; rate limits on reports respect backpressure. C3 is the
largest item and should only start after a hosted customer needs it.
