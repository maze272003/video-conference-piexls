# P0+P1 roadmap: meetings suite, chat depth, org life — brainstorm & plan (v3)

Status: **plan, in GLM-5.3 review loop** (round 1: NOT SATISFIED — findings 1–14
applied; see §12 review log). References: Microsoft Teams, Discord. Builds on the
current architecture: Go server (SQLite, embedded migrations — latest 014), LiveKit SFU
(internal/media: per-room Twirp tokens 30 s TTL, participant removal via a hand-rolled
Twirp JSON client, reconciler), authoritative world sim (10–15 Hz batching), React UI +
PixiJS world, ws protocol (`net/protocol.ts` + `docs/protocol.md`), e2e harness (real
Chrome + `livekit-server --dev`).

Three headline features from the report, plus the P0/P1 backlog:

1. **Meeting recording** — Teams-style consent banner ("X started recording… by
   attending, you consent" + Dismiss), red indicator with timer, stored per-area
   recording, in-app playback, retention. **Audio-only MP4 first** (cheaper CPU/disk,
   ships the full consent + storage + lifecycle machinery; video is one egress field
   later — measured costs documented either way).
2. **Live transcription** — opt-in per speaker: each user's own speech is transcribed
   on their device and broadcast to the room. The **Transcript tab** shows lines
   attributed per speaker; **the line of whoever is currently speaking is
   highlighted** (all active speakers per LiveKit's speaker set).
3. **Slideable participant gallery** — Teams-style: big active speaker, a horizontally
   **slideable rail of every participant** (drag, wheel, page arrows, snap-per-page),
   grid and pinned layouts.

---

## 1. Current-state facts (verified against code)

- Media: `internal/media` mints per-conversation tokens (30 s) and removes unknown
  participants via a hand-rolled Twirp JSON client (`reconcile.go`); SFU rooms are
  `MediaPrefix() + ".r." + areaID` (room groups) and `.g<id>` (proximity groups) —
  **there is no per-workspace room**. `go.mod` has exactly two direct deps.
- Chat: office chat is persisted (`chat_messages(office_id, user_id, text, created_at)`,
  pruned to 500/office) — **no scope column, no server ids on the wire**; DM/group
  scopes (`g`/`d`) are delivered-only and ephemeral. Presence enum is
  `available|busy|away|invisible` (offline is the wire projection).
- Idle auto-away **already ships** (`session.ts`, 5 min → away); the whiteboard is
  already a bounded real-time stroke relay with persistence (`board.go`).
- Deploy: compose has tilework + livekit (no Redis) + caddy; the server runs distroless
  `nonroot` (uid 65532). **LiveKit egress requires Redis shared with livekit-server —
  neither exists today.**
- `PurgeExpiredSessions` exists and is never called; there is no janitor loop.

---

## 2. Phase 1 — Meetings suite (media)

### 2.1 Meeting recording (audio-first, per area)

**Model.** Recordings target a **map area's SFU room** (`MediaPrefix() + ".r." +
areaID`) for areas of kind room — never proximity groups. Only org admins and room
moderators (`RoomPerms.Moderate`) can start/stop. The handler refuses (409) unless the
world currently has a live room group for that area (starting an empty SFU room fails
in LiveKit).

**Egress.** Hand-rolled Twirp JSON client in `internal/media` (`StartRoomCompositeEgress`
with `audio_only: true`, `StopEgress`, `GetEgress`) — same pattern as
`removeParticipant`; **no new Go dependency**. Requires infra (decision recorded as an
ADR per repo rules):
- compose: a **redis** service; livekit config gains `redis:` (same DB — mandatory for
  egress dispatch); an **egress** service (official image, ships Chrome + GStreamer —
  capacity/size impact documented in the deploy README with measured numbers once
  running); a shared `EGRESS_DIR` volume. Volume permissions: egress writes as its own
  user while the server is `nonroot` (65532) — the egress service runs with a matching
  `user: "65532:65532"` and the volume is initialized group-writable (deploy note, F9).
- **Audio-only MP4 first**; video is a later one-field change with measured costs
  documented (the efficiency rules).

**Schema (migration 015).** `recordings(id, org_id, office_id, area_id, sfu_room,
egress_id, started_by, started_at, ended_at, file_path, size_bytes, status
running|completed|failed|deleted, error)` + index `(org_id, started_at)`.

**Consent + awareness.** The world gains a recording injection point (like `Announce`):
on start/stop it broadcasts `{t:"rec", on, by}` to the **room group's members** and the
room-group `conv` join payload carries `rec: {on, by}` for joiners. Per-user Dismiss
stores a local flag per recording id. Joining the *room area* is the consent act
(Teams semantics: attending = consenting; leaving is always possible). Start/stop are
audit-recorded (metadata only — invariant 9).

**Lifecycle (with review N2).** Start → egress id stored; the reconciler polls `GetEgress` (extends
`reconcileMedia`) → completed (marks row + size + file path) / failed (marks + error).
After an app restart the poll **re-adopts still-active egress ids** (livekit-server ↔
egress dispatch runs over Redis; the app is not in that path) and marks rows failed
only on not-found/aborted. World start re-seeds the in-memory recording state from
the `recordings` table (a joiner mid-recording still gets the banner). The org-level
delete route issues StopEgress for still-running rows instead of waiting for the
empty-room timeout.
Empty room → LiveKit ends the egress with the room → the poll notices; the server
never "auto-stops". **Map reloads (review N1)**: `doReloadMap` dissolves all room
groups — which would silently truncate a recording mid-meeting whenever a moderator
edits a room or permission. Chosen fix: **room groups survive map reloads when their
area survives with unchanged access** (groups remap by stable area ID instead of
index — this also stops needless call interruptions on every room edit); only a
changed access rule ends the group, and then the recording ends with an explicit
`{t:"rec", on:false, reason}` broadcast and the row marked ended. Red test: a
recording survives a map reload that keeps the area; it ends (with the broadcast)
when the area's access changes.

**Routes (house taxonomy).** `POST /api/orgs/{org}/workspaces/{ws}/rooms/{room}/recordings`
(start; `wsRef` + `roomPerms.Moderate` + live-room-group check), `POST .../recordings/{recording}/stop`,
`GET .../recordings/{recording}/media` (Range streaming via `http.ServeContent`,
path from the DB row only), room-scoped `GET .../recordings` (running + completed for
that room), and an org-level `GET /api/orgs/{org}/recordings` (list across rooms; org
role ≥ member for **completed** playback — the documented fallback for archived rooms).
`DELETE /api/orgs/{org}/recordings/{id}` (admin; issues StopEgress for running rows) sits next to the org list route.

**e2e/test.** A `FakeEgress` in `internal/media` (FakeSFU precedent) with deterministic
ids that writes a tiny real MP4 into `EGRESS_DIR` — exercises the file/Range/list paths
per-PR. The full real egress + Redis stack is exercised once via the compose job, not
per-PR. Red-first Go tests: start by member → 403; start with no live room group → 409;
stop by non-moderator → 403; playback by non-viewer → 403; completed-recording playback
by plain org member → 200; retention cleaner deletes files + rows.

### 2.2 Live transcription (voice-to-text with active-speaker highlight)

**UX.** Dock menu "Transcribe" (opt-in per user; the browser's mic permission is the
consent). Dock/panel tabs become People / Chat / **Transcript**: chronological lines
(avatar + name + text), **the line of every currently-active speaker highlighted**
(LiveKit speaker set), the speaker's own interim text rendered locally (greyed) until
final, avatar ring pulse. Joining users backfill the last 50 room lines. An indicator
lists who is transcribing.

**Design.**
- **Per-speaker local STT** (Web Speech API): zero server cost, exact attribution,
  opt-in only. Support matrix (corrected per review): Chrome ✓, Edge flaky (historical
  SpeechRecognition breakage — best-effort), Safari 14.1+ partial, Firefox/older
  headless → viewer mode. **Day-1 spike**: verify the production CSP (`connect-src`)
  does not block the speech service and `Permissions-Policy: microphone=(self)` allows
  it (same-origin page) before any UI ships; a manual device-matrix note ships with the
  feature (headless Chromium has no speech backend — CI never tests real STT).
- **Protocol**: in `{t:"tr", text}` (the plan's `s` collided with the uint32 input-seq
  field), byte-clamped ~1500 after `cleanText`; outbound `{t:"tr", u, n, x}`; dedicated
  rate bucket (1/s + burst) in the ws handler's per-kind pattern. Server persists to
  `transcripts` (migration 015: `id, org_id, office_id, area_id, user_id, text, ts` +
  index `(office_id, area_id, ts)`) — **room-scoped**; the world's transcript hook
  carries the speaker's current area (room groups only). Backfill on room-group join:
  last 50 rows for that area. Retention 30 days.
- **Attribution hygiene** (review findings): a speaker without headphones can leak
  others' speech — heuristic: drop the sender's outgoing line while LiveKit reports
  exactly one other participant as the sole active speaker; a headphone advisory ships
  in the menu. Simultaneous speakers: **highlight the whole active-speaker set's
  latest lines**, not one. Disconnect mid-utterance: accepted loss.
- **Consent/privacy**: only consenting speakers are transcribed (their own mic); the
  indicator shows who; works with or without recording. Invariant 9: transcripts are
  content (stored, never logged); audit rows `transcript.start/stop` only.

### 2.3 Slideable participant gallery + layouts

Unchanged from v1 (Speaker: large active-speaker/pinned tile + **slideable rail of all
room participants** — drag/wheel/arrows/snap; Grid; Focus), with the review additions:
- Tiles beyond the camera-subscription cap render **audio + avatar** (the subscription
  cap and adaptive stream stay authoritative) — documented behavior, matching Teams.
- Paging controls get accessible names and focus management (the a11y scenario stays at
  zero axe violations; new surfaces go through the a11y scenario + i18n dictionary).
- In-scope: room-based meetings (the room group). Free-proximity groups keep the
  current dock.

### 2.4 Devices + push-to-talk + moderator mute

Unchanged from v1: Settings → Media device selects (persisted), hold-V push-to-talk
(configurable, ignored while typing, LiveKit local `setMuted`), moderator server-side
mute via `UpdateParticipant` (`POST /api/orgs/{org}/workspaces/{ws}/rooms/{room}/mute/{user}`,
`RoomPerms.Moderate`, audit `room.mute`, ws feedback).

### ~~2.5 Go-live room share~~ — **cut from Phase 1** (review finding 6: the single
publishing connection per user cannot serve out-of-area viewers; it needs the
spotlight-style audience-token mechanism — a workstream of its own). Moved to §10
deferred. The existing screen share (proximity) stays as-is.

---

## 3. Phase 2 — Chat depth

### 3.0 Item zero: message identity + scope persistence (prerequisite — review finding 4)

Today only office chat is persisted (no scope column, no ids on the wire; DM/group are
ephemeral). Before any §3.x item:
- Migration 016 (chat): `chat_messages` gains `scope` ('o' office | 'c' channel),
  `to_user` (nullable, reserved), server ids already exist as the PK — **wire change**:
  `c` frames and hello history carry the server `id`; the client's local counter is
  retired. **DMs/group chat stay ephemeral (v1)** — documented in §10 (their persistence
  is a deliberate cut, saving a migration and a privacy surface).
- All §3.x features (unread, reactions, edit/delete, pins, attachments) apply to
  office chat + team channels only, and say so in their UI copy.

### 3.1 Unread badges + per-scope mute

`chat_reads(user_id, scope, last_read_at)` (PK `(user_id, scope)`) + `scope_mutes(user_id, scope)` — the scope key is **office-qualified**: `o:{officeID}` | `c:{channelID}` (a user can belong to multiple offices; a literal (user, o) row would conflate their unread states); ws `{t:"unread", scope, n}` on new messages; badges in
the sidebar for office chat (channels in phase 3 reuse it). Mutes suppress badges +
pings; mentions override mutes (§3.2). Scope strings are validated server-side against
real resources (review finding).

### 3.2 Mentions

Composer autocomplete against org members; message JSON carries `mentions: [ids]`
(≤ 20, membership-validated); notification-panel entry + ws ping per mentioned online
user; unread increments even when muted. `@room` (office scope) is admin/moderator-only
and rate-limited. No email (P2).

### 3.3 Reactions, edit, delete, quote-reply

`message_reactions(message_id, user_id, emoji)` unique `(message_id, user_id, emoji)` +
index on `message_id`; ws `{t:"mrx", mid, emoji, on}`. Edit/delete: author-only,
15-minute edit window, `{t:"med", mid, text}` / `{t:"mdel", mid}`. Quote-reply stores
`reply_to`; inset quote header + scroll-to. Full threads deferred.

### 3.4 Typing indicators — ephemeral `{t:"typing", scope}`, 2 s throttle, 4 s expiry,
`sendCopy` semantics (droppable), never persisted.

### 3.5 Attachments — `POST /api/upload` (10 MB cap, extension + magic-byte allowlist,
random stored names under `UPLOAD_DIR`), `attachments` table, `message_attachments`
join table (review note: join table over a JSON column), inline previews for images,
authed download route, orphan cleanup 7 days.

### 3.6 Topics + pins — `offices.topic` column; `pinned_messages(scope, message_id,
pinned_by, pinned_at)` (≤ 10/scope, moderator-gated). **Pinned rows are exempt from
the 500-row chat prune** (review finding 13). Pin strip at the top of the chat.

---

## 4. Phase 3 — Org life

### 4.1 ~~Idle auto-away~~ — **already ships** (`session.ts`, 5 min → away). Removed
from scope; a verification assertion is added to the mobile suite instead.

### 4.2 Status with emoji + expiry — `users.status_emoji, status_expires_at`;
auto-revert to `available`; roster carries both. (Presence enum correction from the
review: `available|busy|away|invisible` — `offline` is the wire projection.)

### 4.3 Scheduled events — `events` + `event_rsvps`; sidebar "Upcoming" (next 5),
create dialog (admins/moderators), RSVPs, ws reminder + bell 5 minutes before, Join
walks/enters.

### 4.4 Polls — `polls` + `poll_votes` (one vote per user, changeable); chat card with
live bars; close by creator/moderator.

### 4.5 Profile bio + local time — `users.bio` (≤ 280); member cards show bio +
viewer-relative local time.

### 4.6 Moderation — remove-from-call (LiveKit RemoveParticipant, audit `room.remove`,
10-minute rejoin cooldown via `room_cooldowns` checked on the token path) + **slow
mode** (`slow_modes(scope, interval_s, until)`, server-enforced per-scope chat interval
for non-moderators).

### 4.7 Usage analytics — hourly sampler over `world.AreaOccupancy()` (the exported,
world-goroutine-sanctioned API — not client `ac`) + a message counter on the existing
`OnChat` hook → `occupancy_hours(office_id, hour_bucket, max_p, avg_p, msg_count)` (PK
`(office_id, hour_bucket)` upsert). Administration → **Analytics** tab: 30-day peak/avg
occupancy + messages per room as plain bars.

### 4.8 PWA + web push — manifest + service worker; `push_subs` (per-user cap 5,
endpoint validated, VAPID config); payloads are **content-free** ("new activity" — they
transit Google/Mozilla push services); missed-activity summary on next open.

### 4.9 Team channels — **scoped to the team's workspace** (the architecture decision
per review finding 7): `channels(id, org_id, team_id, workspace_id, name, slug, created_by)` (single home workspace — the delivery scope), channel
chat uses scope `c:{channelID}` over the workspace's own ws (same delivery path as
rooms). Members in other workspaces see the channel listed with an unread count on
next entry; live delivery only in the channel's workspace — documented limitation.
Scope strings validated server-side (channel exists + membership). Team owners/admins
are channel moderators. (An org-scoped delivery bus remains a possible future
workstream; see §10.)

### 4.10 Whiteboard — the stroke relay, viewer cap, persistence and rate bucket
**already ship** (`board.go`); the delta is shapes/sticky notes + PNG snapshots
(`board_snapshots`) + a snapshot picker. Restated honestly.

---

## 5. Migrations

- **015_media.sql**: `recordings` (area-scoped, `egress_id`, `error`), `transcripts`
  (area-scoped) + indexes.
- **016_chat.sql**: `chat_messages` ALTERs (`scope`, `to_user`), `chat_reads` (PK
  `(user_id, scope)`), `scope_mutes`, `message_reactions` (unique triple + message
  index), `attachments` + `message_attachments`, `pinned_messages`, `offices.topic`.
- **017_orglife.sql**: `events`, `event_rsvps`, `polls`, `poll_votes`,
  `occupancy_hours` (PK `(office_id, hour_bucket)` upsert), `push_subs`,
  `room_cooldowns`, `slow_modes`, `channels`, `board_snapshots`, `users` ALTERs
  (bio, status_emoji, status_expires_at).

**Janitor loop** (new, single ticker): recordings > 30 days, transcripts > 30 days,
unattached uploads > 7 days, **plus the currently-dead `PurgeExpiredSessions`**.

---

## 6. Privacy, consent, invariants

Recording: banner to everyone + joiners (conv payload), attendance = consent, leaving
always available (invariant 6). Transcription: per-speaker opt-in with an on-air
indicator; content stored (invariant 9: never logged; audit metadata only). Uploads
validated (size + magic bytes + allowlist — repo rule). New traffic is per-utterance /
per-event / throttled — no per-frame additions (invariant 2). Moderator actions and
permissions are server-enforced (invariant 1). The gallery is client-side (invariant
7). No new Go dependency (the egress client is hand-rolled Twirp JSON — invariant 10 /
media-package charter). Protocol changes ship with `docs/protocol.md` + world tests
(repo rule).

---

## 7. Deployment & config (v2)

compose: **redis** service; livekit gains `redis:` (same DB — mandatory for egress
dispatch); **egress** service (official image — multi-GB, real CPU while encoding:
capacity documented with measured numbers in the deploy README + an ADR in
`docs/decisions/`); shared `EGRESS_DIR` volume with the uid/gid alignment note
(server `nonroot` 65532). Server env: `EGRESS_DIR`, `UPLOAD_DIR`,
`RECORDING_RETENTION_DAYS=30`, `TRANSCRIPT_RETENTION_DAYS=30`, `UPLOAD_MAX_BYTES`,
`VAPID_*` (optional). **Day-1 spikes**: CSP vs Web Speech (`connect-src`) against production headers; egress+Redis compose bring-up; Twirp claims per call (Start/Stop need `roomRecord`, Get needs `recorder` — the shared `twirp()` helper signs per-request); explicit `file_type: "MP4"` (audio-only otherwise defaults to OGG); pin the egress image version in lockstep with livekit-server v1.13.7; verify egress honors a server-chosen `filepath` on the shared volume. Test harness: `FakeEgress` (writes a
tiny real MP4); the real egress stack runs once in the compose CI job.

---

## 8. Test plan (per phase, red-first where behavior changes)

**Phase 1**: Go (FakeEgress): start/stop/list/authz matrix (member 403s, moderator
200s, no-live-room 409, archived-room playback fallback 200, retention cleaner); world
test: `{t:"rec"}` broadcast + conv `rec` payload on room join; ws `tr` clamp/rate;
gallery a11y (axe) + paging at 320 px and 1366 px; recording survives a map reload that keeps the area; recording ends with the rec-off broadcast when the area's access changes; restart re-adoption of live egress ids; transcript STT stubbed via
`evaluateOnNewDocument` (fake recognizer firing synthetic results — feasible, real STT
is manually device-matrixed); protocol.md + world tests for `{t:"rec"}`/`{t:"tr"}`;
i18n dictionary coverage; ADR for the egress/Redis architecture. **Phase 2**: store
tests (reads/mutes/reactions/edit-window/attachments/pins-exempt-from-prune); e2e:
unread badge flow, mention ping, edit/delete window, reaction toggle, paste image,
typing expiry. **Phase 3**: store tests (expiry revert, poll one-vote, cooldown,
slow-mode, rollup upsert); e2e: event reminder, poll bars, bio card, analytics tab;
a11y + i18n gates on every new surface.

---

## 9. Sequencing & effort

| Phase | Items | Effort |
|---|---|---|
| Prereq spikes | CSP/Web-Speech probe; egress+Redis compose bring-up | S (blocks Phase 1) |
| 1 Meetings | recording (audio-first), transcripts, gallery+layouts, devices+PTT, mod mute | L |
| 2 Chat depth | item 0 identity, unread+mutes, mentions, reactions/edit/delete/quote, typing, attachments, pins+topics | M–L |
| 3 Org life | status expiry, events, polls, bios, moderation, analytics, PWA, channels, whiteboard delta | L (channels largest) |

Deferred (§10): go-live room share (needs the audience-token mechanism — its own
workstream), DM persistence, read receipts, threads, SAML/SCIM, calendar sync,
server-side Whisper, S3 egress, native push.

---

## 10. Deferred / documented cuts

Go-live room share; DM persistence (DMs/group chat stay ephemeral in v1 — a deliberate
cut recorded here); full threads; read receipts; SAML/SCIM; external calendar sync;
server-side STT; S3 egress target; native mobile push.

---

## 11. Review log

- Round 1 (glm-5.3, max thinking): **NOT SATISFIED** — fact-check corrections adopted:
  SFU rooms are per-area (`prefix.r.areaID`), not per-workspace → recording is
  area-scoped with live-room-group gating; egress requires **Redis** (compose + livekit
  config + capacity/size documented + ADR) → added, with audio-only-MP4-first and a
  hand-rolled Twirp egress client (no new dependency); consent state rides the
  room-group conv join + `{t:"rec"}` broadcast (world injection point), not office
  hello; transcripts gained `area_id` + index and the world hook carries the area;
  Phase 2 gained **item 0 (message identity + scope persistence)** with DMs documented
  ephemeral; go-live cut to deferred (single-connection media model); channels scoped
  to the team's workspace (delivery-path decision) with server-side scope validation;
  egress client hand-rolled (no livekit/protocol dep); FakeEgress + compose-CI-once
  test strategy; pins exempt from the prune; audio+avatar beyond the camera
  subscription cap; `{t:"tr", text}`/`{t:"tr", u, n, x}` field fix + byte clamp +
  dedicated rate bucket; janitor adopts `PurgeExpiredSessions`; analytics sampler on
  `AreaOccupancy()` + OnChat; idle-away dropped (ships); whiteboard delta restated;
  route taxonomy nested per house style; archived-room playback fallback to org
  membership; CSP/headless STT day-1 spike; support matrix corrected (Edge flaky);
  presence enum facts corrected; a11y/i18n/protocol-doc gates added to the test plan.

- Round 2 (glm-5.3, max thinking): **SATISFIED** (conditional on N1–N6 — folded in).
  N1 major: map reloads dissolve room groups, silently truncating recordings — chosen
  fix: room groups survive reloads keyed by stable area ID (access-change still ends
  them, with an explicit rec-off broadcast + ended row + red test). N2: poll re-adopts
  live egress ids after restart; world start re-seeds recording state; org-level stop
  route issues StopEgress. N3: day-1 spike additions (per-call Twirp claims, explicit
  MP4 file type, egress image pinning, server-chosen filepath verification). N4:
  office-qualified unread/mute scope keys. N5: channels gain a workspace_id (single
  delivery home). N6: delete route nested, §-ref fixed, red tests for N1/N2 added to
  §8. **Review loop closed — the plan is implementable as written.**