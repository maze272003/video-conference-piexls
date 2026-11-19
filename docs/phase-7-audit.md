# Phase 7 Audit — Real-Time Collaboration & LiveKit

Baseline: main @ 75ad8a4 (Phases 1–6 shipped). Audit-only; no code changed.

## 1. LiveKit integration & token generation (server/internal/media/livekit.go, 197 lines)
- **In-house HS256 JWT signing** (no LiveKit server SDK dependency): tokens scoped to exactly one room + one identity, `roomJoin`, `canSubscribe` always true, `canPublish` only when the world grants it (sources limited to mic/camera/screen_share/screen_share_audio), `canPublishData` false, TTL ~5 min (config `TokenTTL`, production docs say 30 s + SFU leeway), `nbf` backdated 10 s.
- **Revocation model** (documented invariant): tokens are short; enforcement is server-side via a bounded revoke queue (`revokeJob`) + `Reconcile` running every `MediaReconcile` (10 s) per world, which removes SFU participants absent from the world's authoritative `MediaMembers` snapshot. `internal/media` remains the only LiveKit-speaking package (convention upheld).
- Metrics: Issued/Revoked/RevokeErrors counters (Prometheus).

## 2. Audio/video room lifecycle (world + ws)
- Conversation rooms = **proximity groups formed by the authoritative world**; `sendConvJoin` delivers {url, token, room} when a group forms; leaving proximity ends membership; the reconciler then removes the SFU participant. Knock/lock exists for private offices (doors.go), spotlight adds separate SFU rooms (spotMembers).
- `tok` ws event re-requests a token (reconnect path); the server re-sends the current group join if the player is still in one.

## 3. Screen sharing (web/src/media/MediaManager.ts, 389 lines)
- `getDisplayMedia` with capability detection (`canShareScreen`), user-facing failure reasons, screen badges over avatars, screen audio support via publish sources. No server-side policy beyond `CanPublish` — anyone who may publish may share a screen (same grant).

## 4. Presence & speaking indicators
- World broadcasts presence (positions/areas); the client derives speaking state locally (speakingTimer) and renders indicators/badges. No server-side speaker tracking (not needed — SFU-side active speakers are client-consumed).

## 5. Room capacity
- **Area `Capacity` exists in the map model but is NOT enforced** anywhere (no world code reads it for admission). Groups are bounded by `MaxGroup` (config) globally, not per-area.

## 6. Reconnection & recovery
- Client: unexpected media drop keeps server membership and re-requests a token (`tok`) → rejoin. WS-level: replaced/evicted/slow close codes with reasons (4001/4003/4002); the world drops stale connections. Server restart: groups rebuild as players remain proximate; SFU rooms are reconciled away.
- Gap: no automatic resume of an in-progress screen share after a media reconnect (user must re-share) — client-side nicety, low priority.

## 7. Multi-tenant media isolation
- SFU room names are namespaced per office (`inst` installation id + office), identities are server-assigned, tokens are single-room/single-identity, and the reconciler removes unknown participants per office prefix. Phase 4–6 audits found no bypass; admission to groups is gated transitively by workspace admission (ws connect re-checks `CanJoinWorkspace` + archive state on every connection) and by area admission (`allowedIn` → Phase 6 `RoomAccess` resolver).
- **Phase 6 integration**: no direct `RoomAccess` call in the media path — by design: you cannot stand in a room you cannot enter, so you cannot join its conversation group. Verified during Phase 6; cross-wall proximity remains a documented nuance.

## 8. World protocol ↔ media sessions
- The world owns group membership authoritatively; media sessions are pure consumers. `tok` is the only media-related ws event. No client-supplied room names or identities anywhere (server-generated).

## 9. Test coverage
- Go: `media_test.go` (token scope/TTL/signing), world group tests, reconciler covered indirectly. Browser: `proximity`, `rooms`, `consent`, `presence`, `spotlight`, `features`, `access`, `social` — **all require a real LiveKit server; NOT EXECUTED in this environment** (documented every phase). Static verification only.

## 10. Findings summary
| Area | Status |
| --- | --- |
| Token generation/scoping/short TTL | Working, tested |
| Proximity A/V groups + reconciler isolation | Working (LiveKit-dependent suites not run here) |
| Screen share + capability fallbacks | Working (client) |
| Knock/lock private offices | Working |
| Reconnect (token re-request, replaced-connection codes) | Working |
| Area capacity enforcement | **Missing** (model field unused) |
| Cross-wall proximity (two areas, one group) | **Architectural limitation** (documented) |
| Per-room media policy beyond CanPublish | Not present (by design so far) |
| Media e2e in CI without LiveKit | **Missing** (no fake-SFU harness) |
| Screen-share resume after reconnect | Minor gap |
| Duplicate implementations | None found (one media package, one manager) |
| Security vulnerabilities | None known open; reconciler lag (≤10 s) is the documented revocation window |
