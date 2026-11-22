# 0019 — Meeting recording over LiveKit egress (audio-first)

Date: 2026-11-22
Status: accepted (roadmap `docs/p0-p1-roadmap-plan.md` §2.1, review rounds 1–2)

## Context

Phase 1 of the P0/P1 roadmap adds per-room meeting recording with Teams-style consent:
a banner to everyone in the room area, a red indicator, in-app playback and retention.
The media stack is a single LiveKit server plus the app's hand-rolled Twirp JSON client
(`internal/media`); adding a Go LiveKit SDK was already rejected once for tokens and
participant removal (ADR 0005/0008). Recording needs three more SFU calls:
`StartRoomCompositeEgress` (audio-only, MP4 file output), `StopEgress`, `GetEgress`.

## Decision

1. **Hand-rolled Twirp JSON egress client** inside `internal/media` (`egress.go`), the
   same pattern as `removeParticipant`: no new Go dependency.    Claims are per call —
   `roomRecord` scoped to the recording's room for start/stop/get (all three know the
   room) — egress RPCs are not covered by the `roomAdmin` grant the reconciler uses,
   and the exact claim the live server requires is confirmed in the day-1 spike
   (`file_type: "MP4"` is explicit — audio-only otherwise defaults to OGG; Twirp
   routes `/twirp/livekit.Egress/{StartRoomComposite,Stop,Get}Egress`).
2. **Infra**: compose gains a `redis` service and a `redis:` block in the LiveKit config
   (dispatch between livekit-server and the egress service runs over Redis — one shared
   DB, mandatory), an `egress` service pinned to the server's version, and a shared
   `EGRESS_DIR` volume. The egress container runs as uid/gid 65532 to match the
   distroless `nonroot` server; the volume is created group-writable. LiveKit
   self-hosting docs (verified 2026-11-22): egress needs 4 CPU / 4 GB per instance
   for room composite; `--cap-add=SYS_ADMIN` is mandatory since egress v1.7.6
   (Chrome sandboxing); config arrives via `EGRESS_CONFIG_FILE`/`EGRESS_CONFIG_BODY`;
   local runs need the redis.conf bind/protected-mode tweaks. Capacity/size numbers
   are documented in `deploy/README.md` once measured (honesty rules: targets are
   labelled as targets until then).
3. **Area scoping + lifecycle**: a recording targets `MediaPrefix() + ".r." + areaID`
   (room groups only) and requires a live room group (409 otherwise — an egress on a
   non-existent SFU room fails). The egress poll (5 s) is the single finalization path:
   user stops, empty rooms (LiveKit ends the egress with the room), failures and
   post-restart re-adoption all converge there. The world owns consent awareness
   (`{t:"rec"}` frames + the conv-join payload) and the N1 map-reload semantics: room
   groups survive a reload when their area survives with unchanged access, so a routine
   room edit no longer interrupts calls or recordings; a changed/removed area ends the
   group and the recording with an explicit rec-off (`reason:"area"`) and the row marked
   `ended` (or `completed` when the partial file is already final).
4. **Testing**: `FakeEgress` (deterministic ids, a tiny hand-built MP4 written on stop)
   covers the file/Range/list paths per-PR together with the fake SFU; the real
   egress + Redis stack is exercised once via the compose bring-up, not per-PR.

## Consequences

- **Performance**: audio-only room composite avoids the Chrome compositor (GStreamer
  path only), keeping per-recording CPU bounded; the cost that remains (egress
  container RAM, disk per recording hour) is a deploy-README measurement item, not a
  code property. The server-side poll is one `GetEgress` per running recording per 5 s.
- **Maintenance**: three JSON shapes and two claim sets are pinned by unit tests against
  an httptest Twirp stub; a LiveKit upgrade that changes them fails loudly there.
- **Install impact**: operators who do not set `TILEWORK_EGRESS_DIR` get the feature
  cleanly disabled (503 on start), so single-node installs without egress keep working.
