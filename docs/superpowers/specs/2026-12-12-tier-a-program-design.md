# Tier A program: visitor links, moderation, map history, ops webhooks, room booking

Design spec, approved 2026-12-11 (brainstorming round). This document is the umbrella
program design: it fixes the scope, order, per-feature design and acceptance criteria of
six features delivered as four gauntlet-sized rounds. Each round gets its own
implementation plan; only Round 1 proceeds to planning now.

## Context

Tilework is an MVP/alpha virtual office with a verified feature set (proximity media,
rooms with access rules, private offices, chat, whiteboards, notes, recording,
transcripts, announcements, invites, orgs, map editor). The 2026-12-09
*stabilize & secure* cycle is in flight; this program starts **after** it lands, so the
limiter/authz seams it rewrites are settled before these features build on them.

The brainstorm round (self-questioning over status.md, roadmap.md, business-model.md,
faq.md and the code surface) found six Tier A gaps that the roadmap does not cover:

1. No way for outsiders to visit (interviews, sales calls, freelancers).
2. Moderation (ban, temporary mute, report) is listed as missing and never scheduled.
3. The map editor paints live for everyone with no revert.
4. CI/ops cannot tell the office anything (no inbound bot API).
5. The office cannot tell Slack/dashboards anything (no outbound webhooks).
6. Meeting rooms cannot be reserved in time.

The business model targets three paying customers by early April 2027; the roadmap queue
after the stabilize cycle is breakout rooms, audio-only areas, hosting foundation, stage,
lounge. This program **complements** that queue and does not replace any of it.

## Scope and sequencing (four rounds, risk-ascending)

| Round | Features | Theme | Why this position |
| --- | --- | --- | --- |
| 1. Trust & Safety | M1 moderation, M2 map history & revert | Admins can protect and repair the office | Lowest risk, highest trust leverage; moderation is a prerequisite for opening the office to visitors |
| 2. Ops Integration | O1 inbound announcements API, O2 outbound presence webhooks | The office talks to CI and Slack | Two small features, one seam (httpapi + audit), serves the engineering-team buyer |
| 3. Visitor Access | V1 visitor links | Externals can visit safely | Highest value and widest diffusion (authz, store, media tokens, reconciler, onboarding); needs Round 1's ban in place first |
| 4. Time | T1 room booking | Rooms have schedules | Independent; composing with V1 (book a room, send a visitor link) comes after both exist |

Rounds are strictly sequential (one at a time through the gauntlet), except that a round's
spec may be written while the previous round is in integration.

## Non-goals

- Locking rooms while booked (booking is a soft reservation in v1).
- Member-minted visitor links (admins only in v1; a permission flag is a config decision).
- Visitor access beyond one room and its route; visitor persistence between sessions.
- Webhook events beyond join/leave; any webhook payload containing chat, positions or
  status notes.
- Moderation beyond ban / temporary mute / report (no karma, shadow-mute, appeals).
- Announcements API features beyond text banner + optional emote.
- Anything on the roadmap queue (breakout rooms, audio-only area policy, stage, lounge,
  hosting foundation) and anything in AGENTS.md's out-of-scope list.

## Round 1 — Trust & Safety

### M1: Moderation (ban, temporary mute, report)

**Server model.** New migration (next available number, 016 or later if the stabilize
round lands one first):

- `bans`: office, target membership, category (a fixed, i18n-independent list defined in
  the round's implementation plan), `expires_at` (0 = permanent), actor, created_at. A ban marks the membership, refuses invite re-use, and evicts now
  (the existing `evict` path used by member removal). Unban restores the original role.
  The last-admin guard is untouched: banning is admin-on-member, never the last admin
  (store transaction check, same as demotion).
- `reports`: office, reporter, target, category enum, optional short note, created_at,
  TTL 30 days (transcript precedent). The note is user content: it lives in `reports`
  only, **never in the audit log**.

**Temporary mute is enforced at the media-token layer**: for the mute window the server
strips microphone permission from every LiveKit token it mints for that member — real
isolation (the SFU refuses publish), not a hidden UI button, matching the audio-only
policy precedent in the roadmap. The member's mic button renders disabled with the reason
(client learns the mute state from a server message).

**Authz & audit.** Ban/unban/mute are admin-only, audited with **category and duration
only, never text** (the announcement precedent: audit rows carry no user content). A
report creates a notification for the office admins (the `notifications` table exists);
it is never a banner.

**Red checks.** Go: ban blocks join and invite re-use and evicts; temp ban expires and
re-admits; mute strips the publish grant (token contents asserted); report notifies
admins; audit rows for all of these contain no note text; the last admin cannot be
banned. E2e `moderation.mjs` through the real admin dialog and a real report button: a
banned member lands on the join screen with a notice (member-removal precedent), a muted
member's mic button shows why, an admin sees the report notification.

**Done when** all checks above are green in the full suite, with the a11y scenario
covering the new admin surfaces.

### M2: Map history & one-click revert

**Server model.** `map_versions`: office, version integer, map json, actor, created_at.
Written on every successful editor save (the existing editor save path).
**Bounded ring of 20 versions**: the prune of the oldest row happens in the same
transaction as the insert, so the table can never grow unbounded. Revert writes the old
json as a **new** version (nothing is destroyed), then the existing live map-reload path
pushes it to every connected client.

**UI.** "Map history" list in the administration dialog: version, time, actor, Revert
button. Confirmation via `Modal` (focus trap, Escape).

**Red checks.** Editor scenario: paint a wall → save → revert → a second browser sees the
wall gone **without a page reload** (live map-reload path); Go: the 21st save prunes the
1st version; versions survive a server restart; revert is itself versioned.

**Done when** the checks above are green and the admin docs describe the ring bound.

## Round 2 — Ops Integration

### O1: Inbound announcements API (bot/webhook)

**Server model.** `integration_tokens`: office, name, SHA-256 of the token (capability
pattern — the raw token is returned exactly once at creation and never stored or
logged), created_by, last_used, revoked_at. Admin mints and revokes in the administration
dialog (the invite-secret pattern: the secret is never listed again).

`POST /api/office/announce` with `Authorization: Bearer <token>`:

- Body: `{text, emote?}`. Same limits as the admin route: 1–280 characters,
  `http.MaxBytesReader` 2048 bytes, the emote must be one of the existing reaction codes.
- Rate limited **per token and globally** (a separate policy family, never the auth
  family — the CI-red lesson of the stabilize round), 429 with `Retry-After`.
- Delivered through the same `Announce` pipeline as the admin route (banner to everyone
  online; the optional emote triggers the existing reaction message).
- Audit logs the token **name** and event, never the text (invariant 9). Prometheus
  counter for deliveries, 429s and refusals.

**Red checks.** 401 wrong token, 403 revoked, 400 over-limit body, 429 storm, banner
reaches online users, audit text-free, e2e `webhooks.mjs` making a real HTTP call while a
browser is online.

### O2: Outbound presence webhooks

**Server model.** `webhook_endpoints`: office, URL, HMAC secret, created_by, enabled,
`failure_count`, last status. Admin-configured. Events: **member join/leave** for the
office. Payload: `{event, office, display_name, timestamp}` — never chat, positions, or
status notes. HMAC-SHA256 signature header; receivers verify.

**Delivery discipline (invariant 4):** bounded retry — 3 attempts with backoff, then
auto-disable and an admin notification. No unbounded queue: at most one pending delivery
per endpoint (the newest event wins; join/leave is idempotent-ish state, older events are
dropped on failure). Delivery outcomes are audited without content.

**SSRF guard:** https-only in production (dev mode may use localhost), redirects not
followed, loopback/link-local/private-IP targets refused unless dev mode, response body
never read beyond status, 5 s timeout.

**Red checks.** A local receiver in the e2e asserts payload + HMAC; a dead endpoint
retries 3 times then auto-disables with an admin notification; re-enable works; audit
shows outcome, no content; the SSRF guard refuses a loopback URL in production mode.

## Round 3 — Visitor Access

### V1: Visitor links

**Naming.** An org-level `guest` role already exists (`roleRank`, `ErrGuestTeam`); the new
office-level concept is named **visitor** to avoid overloading it.

**Server model.** New membership class `visitor` — an account-less, room-scoped,
ephemeral participant:

- A visitor link = {office, room, expiry, max uses, created_by} following the invitation
  capability pattern (raw token returned exactly once, SHA-256 stored, guarded-UPDATE
  acceptance that can never exceed max uses, revocation).
- Joining through the link runs a link-only onboarding: name + avatar, **no account, no
  password**; the session cookie works as today, with a server-side visitor identity.
- Movement is allowed in the target room **plus the route the server computes from the
  map's entry point to that room** — enforced by the server (invariant 1: clients send
  intent, the server decides). A raw intent to walk elsewhere is refused like any other
  room-access refusal. The route computation is defined in the round's implementation
  plan.
- Media tokens are scoped to that room's conversation, camera **off by default**; consent
  gates apply unchanged to the visitor's own capture. Leaving the room revokes media
  access (existing room machinery).
- Link revocation kills every session minted from that link (the evict path). Ban works
  on visitors (Round 1 dependency). Visitor sessions expire with the link's expiry.
- Chat: visitors send in the room's conversation scope only; nothing a visitor writes is
  persisted (conversation chat is in-memory today and stays so).
- Members see a "Visitor" badge on the avatar and in the people panel. The AOI is
  unchanged (visitors are world participants like anyone else, so no new comparisons).

**Authz & audit.** Only admins mint links in v1. Audit: link create/revoke, visitor
join/leave — ids only, never names. An ADR is required (this is the round's architectural
decision: membership classes and their enforcement points).

**Red checks.** Full e2e `visitors.mjs`: mint a link → join as a visitor in a second
browser → room-scoped RTP with a member (real LiveKit) → the visitor is stopped at
another room's door by the **server** (raw intent attack) → link revoked mid-call kills
the session and the SFU access (reconciler counter) → expired link refused → consent flow
works for the visitor. Go: authz matrix (no admin routes, no office-chat persistence, no
movement outside the room + route), invite-family rate limits apply to link acceptance.

**Done when** all checks above are green and the privacy docs describe what a visitor
can and cannot reach.

## Round 4 — Time

### T1: Room booking

**Server model.** `room_bookings`: office, room, starts_at, ends_at (UTC, server clock
authoritative), title, created_by. Overlapping bookings for the same room are refused;
adjacent bookings are allowed (end == next start). Caps: max duration (default 4 h), max
horizon (default 14 days), per-creator rate limit. Any member can book in v1.

**Semantics.** Soft reservation: the room row and the door label show the next booking
("Boardroom · 15:00–15:30 · standup"). Access rules are unchanged — the room does not
lock while reserved (non-goal). Titles are user content: stored and shown, never audited.

**Red checks.** Conflict refused, adjacent allowed, past-time refused, over-duration and
over-horizon refused, door label visible to others, bookings survive a restart, e2e
through a real booking dialog.

## Shared rules (every feature, no exceptions)

- All user-visible strings through `t()` in `web/src/i18n.ts`; all interactive elements
  get an accessible name; every new dialog uses `Modal` (focus trap, Escape); the a11y
  scenario covers every new surface; responsive-mobile covers every new dialog at 390 and
  320 px.
- Protocol changes update `web/src/net/protocol.ts`, `docs/protocol.md` and the world
  tests together (repo convention).
- All external input validated and rate-limited; all queues bounded; no per-step
  persistence; no per-frame sends; server stays authoritative; consent gates untouched.
- Audit rows never carry user text (message text, report notes, booking titles,
  announcement text, visitor names).
- One ADR per round (0028+): M1/M2 (moderation + map versioning), O1/O2 (integration
  surface), V1 (membership classes), T1 (booking). Performance, maintenance and install
  impact recorded in each.
- `docs/status.md`, the README status table and `docs/roadmap.md` updated in the same
  change as each round's code; measured vs estimated kept separate; no capacity claims
  without a recorded load run.
- Every feature enters the gauntlet with a red check first; each round ends with
  `scripts/gauntlet.sh` at GATES GREEN and three independent critics (UX, invariants,
  regression) with no blocker or major open.

## Testing strategy

Per round: Go table-driven tests (store transactions, authz matrices, world rules, token
contents) written red first; one new e2e scenario through the real UI controls (not
API-only — the chat-crash lesson); a11y and responsive-mobile additions for new surfaces;
the full 33+ scenario suite green before integration is called done. Round 3 additionally
requires real LiveKit media checks (RTP received, revocation on the SFU) and a raw-intent
attack from the page. Round 2 requires a local webhook receiver asserting signatures.

## Order of execution

1. Round 1 (M1 + M2) — implementation plan first, gauntlet, critics, docs.
2. Round 2 (O1 + O2).
3. Round 3 (V1) — starts with its ADR and a dedicated spec review of the authz matrix.
4. Round 4 (T1).

Only Round 1 gets an implementation plan now; each later round is planned after the
previous one lands, so the plans absorb what the previous round learned.
