# Feature backlog 2026-12 — brainstorm outcome and sequencing design

Status: **plan, not implemented.** This document records the 2026-12-11 brainstorm
round (deep self-questioning loop against the shipped feature surface, the codebase
and the two existing plan documents) and defines the ranked backlog of **new**
features, the workstreams they group into, and the order in which each workstream
gets its own spec → implementation plan → gauntlet cycle. Nothing here is built,
measured or promised until a workstream's own round record lands in
[Status](../../status.md).

Preconditions and boundaries:

- The **stabilize & secure round** (2026-12-09, in progress) lands first. Nothing in
  this backlog starts while CI honesty, limiter fairness, drain and client
  resilience are open.
- Features already planned in [roadmap](../../roadmap.md) (breakout rooms,
  audio-only area policy, hosting foundation, stage, lounge, moderation, TURN,
  translations) or in the [P0+P1 plan](../../p0-p1-roadmap-plan.md) (chat depth,
  org life, devices/PTT/moderator mute, slow mode) are **out of this backlog's
  scope** — they keep their own plans. This document only lists gaps no plan
  covers.
- Repo out-of-scope rules hold: no AI features, no native apps, no marketplace, no
  3D. Every feature below is server-authoritative where state exists, bounded,
  consent-first, English with strings in the i18n dictionary, and gauntlet-gated
  (red check first, whole suite green, critics, evidence recorded).

## 1. Where the backlog came from (the brainstorm loop, condensed)

Questions asked and answered, each yielding feature candidates:

1. **Who is this for?** Team members (presence, serendipity, meetings, focus), org
   admins (control, visibility), self-hosters (cheap, inspectable, no surprises).
   Business goal: three paying customers by early April 2027 → filter: adoption,
   retention, operator trust only; nothing enterprise-only.
2. **What differentiator must survive?** Efficiency, self-hosting, consent-first
   media, pixel charm → filter: no per-frame traffic, no unbounded state, no
   server-side AI.
3. **What exists?** Verified against source: no pronouns, no ignore/block, `Floor`
   in `gamemap` is carpet material (single-storey maps only), no day/night/season
   art, media state exists but no user-facing connection-health surface.
4. **What is already planned?** (See boundaries above; duplicates removed.)
5. **Where are the holes in a remote worker's day?** Room occupancy is invisible at
   the door; `busy` cannot be scheduled; the office is visually and acoustically
   static outside calls.
6. **What makes people stay in a 2D office?** Ownership of space: multiple floors,
   shareable maps/templates, shared rituals (watch-together, icebreakers).
7. **What do recorded latent defects imply?** Three items recorded as future work
   are features: raised hand lost on reconnect, meeting-view movement divergence,
   the map canvas unusable with screen readers.
8. **What does trust require before money changes hands?** 2FA, session control,
   member-vs-member blocking, guest time windows.
9. **What serves the self-hoster?** In-app health visibility, scheduled
   announcements, staged (previewable) map edits.
10. **What strengthens the efficiency story as a feature?** Honest connection
    health surfaced to the user; first-load bundle split; a guided tour.

## 2. The ranked backlog

Rank order is the recommended build order across workstreams; within a
workstream, items are ranked too. Effort is a plan estimate (S days, M weeks, L
multi-week), not a measurement.

| Rank | ID | Feature | Workstream | Effort |
| --- | --- | --- | --- | --- |
| 1 | F01 | Raised-hand persistence across reconnects | S1 Trust | S |
| 2 | F02 | Pronouns (profile, roster, member cards) | S1 Trust | S |
| 3 | F03 | Active session list + log out everywhere | S1 Trust | S–M |
| 4 | F04 | 2FA (TOTP) with recovery codes | S1 Trust | M |
| 5 | F05 | Ignore/block a member (DM, wave, proximity) | S1 Trust | S–M |
| 6 | F06 | Guest invite time windows | S1 Trust | S |
| 7 | F07 | Room occupancy at the door | S2 Perception | S |
| 8 | F08 | Connection quality badge | S2 Perception | S |
| 9 | F09 | Authoritative meeting-stop (movement divergence fix) | S2 Perception | S–M |
| 10 | F10 | Map import/export + template gallery | S3 Space & charm | S–M |
| 11 | F11 | Day/night + seasonal ambience (client-only) | S3 Space & charm | S–M |
| 12 | F12 | Ambient sound zones (map property, local playback) | S3 Space & charm | S |
| 13 | F13 | Icebreaker / question-of-the-day board | S3 Space & charm | S |
| 14 | F14 | In-app admin health tab | S6 Operations | S |
| 15 | F15 | Scheduled announcements | S6 Operations | S |
| 16 | F16 | Staged map edits (draft → preview → apply) | S6 Operations | M |
| 17 | F17 | Watch-together TV object (audience tokens) | S3 Space & charm | M |
| 18 | F18 | Status schedules (auto busy / OOO) | S1 Trust | S–M |
| 19 | F19 | Dialog code-splitting (first load) | S7 First-run & load | S–M |
| 20 | F20 | Guided office tour | S7 First-run & load | M |
| 21 | F21 | Profile links (website/social) | S1 Trust | S |
| 22 | F22 | Multi-floor offices | S4 Floors (big rock) | L |
| 23 | F23 | Screen-reader "office list mode" | S5 List mode (big rock) | M–L |

Deliberately **not** in this backlog (already planned elsewhere): breakout rooms,
audio-only area policy, stage, lounge/random coffee, moderation suite
(ban/temp-mute/report), polls, events, bios, local-time cards, status emoji,
analytics, PWA/web push, team channels, whiteboard shapes/snapshots, chat depth
suite, device select/PTT/moderator mute, hosting foundation, translations, TURN.

## 3. Workstreams

Each workstream is a separate spec → plan → gauntlet cycle. A workstream's spec
supersedes this document's sketch wherever they differ.

### S1 — Trust (serves the 2027 revenue goal directly)

**F01 Raised-hand persistence.** The world keeps per-player hand state in memory
today; a reconnect loses it from the roster view. Fix: the hand bit rides the
presence roster snapshot (`hello` and `p` frames) like the status note does.
Done when: raise a hand, reload the page, both browsers still show it raised; a
world/roster red test precedes the fix.

**F02 Pronouns.** `users` gains a cleaned, bounded (≤ 32 chars) pronouns field;
`PUT /api/profile` accepts it; the roster person object gains an optional field;
people panel and member cards render it. Unknown/oversized values are rejected
server-side. Done when: a profile change reaches the other browser's people panel
through the real composer/profile UI, with a store test for validation.

**F03 Session manager.** The sessions store exists. Add: list my sessions
(device label from the user agent, created/last-seen), revoke one, revoke all
others (rows deleted; the live socket of a revoked session closes with a code
the client maps to "signed out elsewhere" → join screen, distinct from 4003's
admin-removal semantics). Rate-limited, audited as metadata only. Done when: two
tabs, revoke from one, the other lands on the join screen with the right notice.

**F04 2FA (TOTP).** Hand-rolled RFC 6238 TOTP (crypto/hmac, stdlib only — no new
Go dependency, house rule): enrolment shows a secret + authenticator URI, the
first code confirms it, recovery codes are generated and shown once (the
existing recovery-codes UI is the model). Sign-in requires password + code when
enrolled; recovery code consumption is single-use and audited. Brute-force
guard: per-account and per-IP attempt budget on the code check. Done when: e2e
signs in with a code, with a wrong-code budget test, and the store test covers
recovery-code single use.

**F05 Ignore/block.** `blocked_users` (unique pair). Server-enforced effects:
direct chat from the blocked sender is dropped (the sender sees delivery, never
the block — anti-harassment requires not leaking block status); waves to the
blocker return the same "unavailable" answer as offline; the proximity pass
never forms a conversation group containing a blocked pair (a per-player set
check in the existing spatial pass — bounded by each player's block list, not an
all-pairs scan; invariant 3 holds). The blocker's client may dim the blocked
avatar (presentation only). Open design point for the slice spec: behaviour when
both stand in the same room (room groups are area-based, not pair-based) — v1
documents "room calls are unaffected", v1.1 may add per-recipient track muting
in the client. Done when: a blocked DM never arrives, a wave reports
unavailable, and two blocked people never share a proximity call (world test +
browser scenario).

**F06 Guest time windows.** Invites already carry a validity period; add an
optional active-hours window (e.g. weekdays 09:00–18:00 office-local) checked at
join/acceptance time, clear error when outside it. Done when: the store test
covers both edges of the window.

**F18 Status schedules.** A per-user recurring busy window (and a dated OOO
range) the server applies to presence, auto-restoring afterwards; busy/away
already refuse waves and automatic calls, so the enforcement point exists. Done
when: a schedule flips status at its boundary without a client action (world
test with a fake clock).

**F21 Profile links.** Optional bounded URL, validated, rendered as copyable
text (never an embed or iframe — XSS surface stays closed). Done when: the store
test rejects non-http(s) and oversized values.

### S2 — Perception of quality

**F07 Room occupancy at the door.** `ac` already broadcasts per-area counts
(at most every 2 s) and the minimap shows them. Extend presentation to the world
view: a room whose count > 0 gets a subtle door tint/label ("3 in meeting") and
the locked state already exists in `deny`/`lk`. Client-only; no protocol change.
Done when: two people in a room and a third sees the door indicator without
opening any panel, asserted in a browser scenario at two zooms.

**F08 Connection quality badge.** Combine the two signals the client already
receives (WebSocket reconnect backoff in `session.ts`; LiveKit connection state
/ quality events already handled in `MediaManager`) into one honest badge in the
office header: good / reconnecting / poor, with a toast on ws reconnect (today
reconnects are silent). No server change. Done when: the resilience scenario's
ws-drop step asserts the badge and toast appear and clear.

**F09 Authoritative meeting-stop.** Recorded known behaviour (status 2026-12-01):
while the meeting workspace is open the client drops movement intents but keeps
predicting locally, so positions can diverge until the next real input. Fix: on
workspace open the client emits one stop intent (all-zero `in`) and suspends
local prediction while open; the server stays authoritative as it already is.
Done when: the `meeting-layer` scenario asserts server and client positions
agree after opening the workspace and idling (the current scenario works around
the defect — the workaround is replaced by the red check).

### S3 — Space & charm (zero/near-zero network cost)

**F10 Map import/export + templates.** `GET /api/admin/map` and `PUT /api/map`
already round-trip the full map including hidden object content; add the editor
UX: export to a file, import with validation, and a curated set of original
starter templates published with the site (map JSON files in the repo, listed on
a site page; every map drawn by the project's own art code — invariant 10).
Done when: an export → modify → import round-trip preserves interactive-object
content (the documented redaction trap) and an imported template loads live for
everyone.

**F11 Day/night + seasons.** Client-only ambience: a palette/tint tied to the
viewer's real local time, recomputed at most once a minute (render-on-demand
must not wake for it; invariant: idle FPS unchanged — measured with the existing
idle scenario). Optional map property to fix a permanent mood. Done when: the
art preview shows the same scene at day/night, and the idle scenario's frame
measurements are unchanged.

**F12 Ambient sound zones.** A map area property pointing at a bounded,
validated audio URL; clients whose avatar is inside the area play it locally at
a low default volume with a personal toggle (the join click satisfies the
browser gesture requirement). No SFU involvement, zero server bandwidth. Only
original or documented-licence audio (invariant 10). Done when: walking into the
zone starts ambience and out stops it, with the toggle persisted; a volume
change is local-only.

**F13 Icebreaker board.** An object kind whose `obj` content is a
server-rotated prompt (deterministic by date from a fixed original list — no
stored user content). Done when: `use` near it shows today's prompt and the
rotation advances on the date boundary (world test with a fake clock).

**F17 Watch-together TV object (follow-on).** Reuses the spotlight machinery:
an admin places a TV object; a member presenting near it becomes the single
publisher of a TV room; people in the zone get subscribe-only audience tokens
(same pattern as the spotlight pad — invariants 5 and 6 hold: tokens scoped,
consent gates the publisher, leaving the zone revokes). This is the one S3 item
with real media cost; the slice spec must state a measured viewer target before
any audience size is advertised. Done when: a browser scenario with two viewers
receives the presenter's real RTP and the audience cannot publish.

### S4 — Multi-floor offices (big rock; needs its own ADR)

**F22.** The map format becomes a list of floors (areas, objects, tiles per
floor), each map-JSON migration wrapping existing single-floor maps unchanged.
Stairs/lifts are portals that carry a floor target; the world tracks a floor per
player; AOI, `w` frames, `self` and the `map` frame become floor-scoped
(entities on another floor are "left view"); hello carries the current floor;
the minimap renders the active floor with a switcher; walk-to routes across
floors through stairs. All movement stays server-authoritative (invariant 1);
no new per-frame traffic (invariant 2); the spatial grid stays per-floor
(invariant 3). This is the largest item in the backlog and the one that touches
the most verified behaviours — the full 33-scenario suite is its regression
net. Done when: a browser scenario walks a player up stairs, another browser on
the lower floor stops seeing them, the minimap switches, and a cross-floor
walk-to routes through stairs; `docs/protocol.md` and the world tests change in
the same commit (house rule).

### S5 — Screen-reader "office list mode" (big rock)

**F23.** A text-first alternative surface for the office: the roster becomes a
primary navigation (people with status/note/actions: walk to, wave, message;
rooms with occupancy/join/knock; your own location and controls), driven by the
existing ws messages — no new server surface beyond what F07 already adds. The
canvas stays available; list mode is a parallel door, not a replacement.
Focus management, full keyboard operation, and the modal contract follow the
a11y rules; automated axe checks stay at zero violations, and the recorded gap
("the map canvas is not usable with a screen reader") gets a manual
NVDA/VoiceOver/JAWS device matrix, honestly labelled as manual evidence.
Done when: a screen-reader user can find who is online, walk to someone, join a
room and hold a conversation without touching the canvas, verified by a recorded
manual session plus an automated keyboard-only scenario.

### S6 — Operator peace of mind

**F14 In-app admin health tab.** A small, safe set of runtime counters the
server already tracks or can cheaply expose (uptime, live ws sessions, live
conversations, recordings running, DB file size, last backup time) rendered in
the administration dialog for self-hosters who run no Prometheus. No user
content, no secrets, no per-second polling (one fetch on open + refresh button;
rate-limited). Done when: the tab renders real numbers against a running server
and the store/metrics tests cover the counter sources.

**F15 Scheduled announcements.** `ann` exists as an immediate admin action; add
a scheduled variant (time + text stored, fired once by a ticker, audited without
the text, cancellable before it fires, edit window closes at fire time). Done
when: a scheduled announcement arrives at its time in a browser scenario and a
cancellation before fire suppresses it.

**F16 Staged map edits.** Today an editor mistake goes live for everyone
instantly. Add drafts: the editor saves a draft (validated, stored), previews it
locally (client-side render of the draft only), and Apply publishes through the
existing `PUT /api/map` path. Drafts are per-admin, bounded in number and age.
Done when: a draft round-trip preserves object content, preview does not affect
other clients, and Apply goes live as today (editor scenario extended).

### S7 — First-run & load

**F19 Dialog code-splitting.** The minified bundle is over 900 kB (known
issue); split rarely used dialogs (admin, settings, editor, recordings) into
dynamic chunks. Done when: the built first-load transfer size is recorded
before/after in the round record with the same build command, and no scenario
regresses (dialogs must still work through their real controls).

**F20 Guided office tour.** A first-run interactive walk-through built on
existing primitives (walk-to, panel opens, a room entry): 5–6 steps, skippable,
never repeated unless asked, client-only. Done when: a fresh member completes
the tour through real controls and the skip persists.

## 4. Sequencing

~~~text
stabilize & secure round (in progress)
  └─ S1 Trust            — F01..F06, F18, F21   (revenue prerequisite)
       └─ S2 Perception  — F07, F08, F09        (rides the same resilience momentum)
            └─ S3 Space & charm — F10..F13      (self-hoster delight; F17 follow-on)
                 └─ S6 Operations — F14..F16
                      └─ S7 First-run & load — F19, F20
                           └─ S4 Multi-floor (F22) and S5 List mode (F23)
                              — big rocks, one at a time, each its own ADR + round
~~~

S1 and S2 are small enough to share a round if the review load allows; S4 and S5
never share a round with anything. A workstream spec may re-rank items inside
itself; it may not silently drop one — a drop is recorded here with a reason.

## 5. Cross-cutting rules for every workstream

- Red check first for every behaviour change; the whole 33-scenario suite green;
  three independent critics; evidence in `.gauntlet/` and the round record in
  [Status](../../status.md) — the standard gauntlet contract.
- New user-visible strings go through `web/src/i18n.ts`, never inline; new
  surfaces go through the a11y scenario and the phone audit widths (390x844,
  320x568).
- Protocol changes (F01, F02, F22 touch wire frames) update
  `web/src/net/protocol.ts`, `docs/protocol.md` and the world tests together.
- Schema changes ride numbered embedded migrations; a janitor rule is added
  wherever a new table accumulates rows (F15 schedules, F16 drafts, F05 blocks).
- A decision record in `docs/decisions/` for each architectural choice: F04
  (hand-rolled TOTP, no dependency), F05 (proximity group exclusion), F09
  (intent-drop semantics), F12 (client-side ambience), F17 (audience-token
  reuse), F22 (floors in the map format), F23 (list mode as a parallel door).
- No capacity or performance claim without a recorded measurement; targets stay
  labelled targets.

## 6. Review log

- Round 1 (2026-12-11, brainstorm in-session): document created from the
  self-questioning loop; backlog ranked; five feature workstreams plus two
  supporting ones defined; boundaries against the two existing plan documents
  recorded; big rocks isolated into their own future cycles.
