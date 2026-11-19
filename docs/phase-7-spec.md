# Phase 7 Specification (Proposed) — Real-Time Collaboration & LiveKit

Audit-first outcome: the existing media architecture is sound and deliberately lean (in-house JWTs, world-authoritative groups, reconciler-enforced isolation). **Phase 7 does not replace it.** The proposed scope closes the audited gaps only.

## 1. Proposed architecture
Keep: one media package, world-owned group membership, short tokens + reconciler, consent gates, Phase-6 area admission as the room boundary. Add the smallest missing pieces:

### A. Area capacity enforcement (server)
- The world enforces `Area.Capacity > 0` at **group-formation and movement admission**: a player may not *stand* in a full area (movement check alongside `allowedIn`), and a proximity group cannot exceed the area's capacity (members outside the area don't count).
- Acceptance: capacity 2 area admits 2, rejects the 3rd with a clear world message; editing capacity live reloads (map_rev path).

### B. Conversation-room policy hook (server)
- When a proximity group forms **inside a Phase-6 restricted room**, membership is intersected with `RoomAccess(...).Enter` (already transitively true because members stand in the area — this is a defense-in-depth assertion at group-formation time, closing the cross-wall nuance for restricted rooms).
- Acceptance: a player who loses area admission (revocation → eviction) is also dropped from the group's media snapshot in the same tick window.

### C. Media smoke-test without LiveKit (CI)
- A `TILEWORK_FAKE_SFU=1` mode in `internal/media` that accepts token issuance and no-ops participant operations, plus a browser scenario asserting the full UX contract (consent → group formation → conv join payload with scoped token → leave → revoke attempt). This makes the media path testable in CI without infrastructure.
- Acceptance: new scenario passes 5×; LiveKit-dependent suites remain the real-infrastructure tier.

### D. Screen-share resume + reconnect polish (client, small)
- On media reconnect while a screen share was active, re-acquire via a one-time prompt state instead of silently dropping the share badge. Pure client change.

## 2. Non-goals (explicit)
No LiveKit SDK dependency, no server-side recording, no data channels (`canPublishData` stays false), no per-room publish policies beyond CanPublish, no cross-wall proximity redesign, no paid services.

## 3. Requirements & acceptance criteria
1. Capacity enforced server-side, auditable via existing map-reload propagation.
2. Group membership ⊆ area admission at all times (assertion + test).
3. Fake-SFU smoke scenario green ×5 in CI; real LiveKit suites unchanged.
4. No regressions: all seven non-media suites + Go/tsc/lint/build stay green; media tokens unchanged in shape.
5. Tenant isolation unchanged: reconciler remains the enforcement boundary; revocation window stays ≤ MediaReconcile.

## 4. Tenant isolation & room-permission integration
Unchanged from Phases 4–6: tokens scoped per room/identity per office namespace; `RoomAccess` gates standing; B adds the formation-time assertion. No new trust in client input.

## 5. Failure & reconnection behavior
Existing: token re-request, replaced/evicted close codes, reconciler cleanup. Added: capacity-full and admission-revoked produce explicit user-visible states (world message / eviction) rather than silent failure.

## 6. Database / migration impact
**None.** Capacity already exists in the map model; no schema changes.

## 7. API & frontend changes
- No new REST endpoints. WS: no new events (capacity rejection reuses existing movement-denial message; B is server-internal).
- Frontend: capacity-full notice, screen-share resume prompt state, i18n keys.

## 8. Testing strategy
Go: capacity matrix (movement + group formation + live edit), formation-time assertion test, fake-SFU token/no-op tests. Browser: `media-smoke.mjs` (fake SFU) ×5 + full non-media sweep. Security review: Gemini round(s) verifying no isolation/revocation regression and that the fake mode cannot activate in production (env guard + config test).

## 9. Security review requirements
Adversarial review of: capacity bypass (racing joins), formation assertion vs. movement race, fake-SFU production guard, token unchanged scope, reconciler window unchanged.

## 10. Risks & rollback
Capacity enforcement could lock players out of previously crowded areas → default stays 0 (unlimited) and is opt-in per area; all changes are additive behind config/map fields; rollback = revert commit (no migrations).

## 11. Implementation phases
1. Capacity enforcement + tests → 2. Formation-time assertion + tests → 3. Fake-SFU mode + smoke scenario → 4. Client reconnect polish → 5. Full verification + Gemini rounds → 6. Report + release gate. Dependencies: none between 1–4 except shared files in world (sequential execution).
