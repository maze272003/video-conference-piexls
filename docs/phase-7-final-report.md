# Phase 7 Final Report — Real-Time Collaboration, Media Reliability & Admission Enforcement

Baseline: main @ 75ad8a4 (uncommitted working tree — commit/push NOT authorized).

## 1. Executive summary
Four gap-closing workstreams on the audited-and-preserved media architecture: server-side area capacity, formation-time room authorization revalidation, a fail-closed fake-SFU test mode with the first CI-testable media coverage, and screen-share recovery. Three Gemini rounds (1 adversarial, 2 verification); final verdict **ship**.

## 2. Original audit findings (docs/phase-7-audit.md)
Working: token scoping/TTL, proximity groups, reconciler isolation, knock/lock, reconnect. Missing: capacity enforcement (field unused), CI-testable media coverage. Limitations: cross-wall proximity (closed for restricted rooms), screen-share resume. No duplicates, no known open vulnerabilities.

## 3–4. Implemented changes & architecture decisions
- **A. Capacity** (`world.go`, `prox.go`): `canEnterArea` enforces `Area.Capacity > 0` against the world-owned occupancy table (`areaOcc`) — connected players standing in the area count; players already inside keep moving when the limit drops (no eviction, documented); room-group joins respect capacity too. Race-safe by construction: all mutations run on the world goroutine; zero allocations in the movement path. Reload re-derives occupancy from pixel positions into a zeroed table (no double counting); evictions release occupancy before relocation; portal teleports and spawns go through `moveToArea`/admission-aware probing.
- **B. Formation-time authz** (`prox.go`): every proximity pass revalidates room-group membership against `canEnterArea` (Phase-6 `RoomAccess` resolver underneath) — a revoked grant drops the member within one pass (~4 Hz), no reload needed; formation checks admission before dwell.
- **C. Fake SFU** (`media/fakesfu.go`, `config.go`, `main.go`): `TILEWORK_FAKE_SFU=1` (dev/test) swaps the media client for a deterministic fake — enabled without key material, `fakesfu://test` URL, base64-marked `fakesfu.room.identity` pseudo-tokens (provably not JWTs), no-op revoke/reconcile, admin tokens refused. **Production startup fails closed** (`config.Load` errors). The e2e runner defaults OFF; the smoke scenario opts in.
- **D. Screen-share recovery** (`MediaManager.ts`, `MediaBar.tsx`, i18n): screen tracks get one `ended` listener (tracked, deduped, unbound on manual stop and leave); unexpected ends set `shareEnded` and show a manual-restart hint (browsers never allow silent restarts); duplicate-share prevention; generation guard on the event binding.

## 5–6. Files & new tests
Modified: world.go, prox.go, features.go, capacity_test.go, reload_occ_test.go (new), config.go, main.go, livekit.go, reconcile.go, fakesfu.go (new) + fakesfu_test.go (new), fakesfu_config_test.go (new), MediaManager.ts, MediaBar.tsx, store.ts, i18n.ts, e2e/run.mjs, e2e/scenarios/media-smoke.mjs (new), docs/phase-7-{audit,spec}.md.

## 7–10. Security / isolation / concurrency / safeguards
Deny-by-default unchanged; media authorization still gated transitively by area admission; fake mode changes transport only (never authorization) and cannot exist in production (tested); occupancy is world-goroutine-owned with the reload/teleport/spawn paths balanced and regression-tested (`TestReloadEvictionKeepsOccupancy`).

## 12–14. Commands & results (all executed)
`go vet ./...` clean · `go test ./... -count=1` **8/8 packages** · tsc / lint-web / vite build clean · Browser: auth 10/10, onboarding 12/12, admin 16/16, a11y 17/17, invitations 5/5, join-requests 14/14, room-permissions 12/12, **media-smoke 6/6 × 5 consecutive runs** (plus a 6th in the final sweep).

## 15. Environment limitations
`-race` NOT EXECUTED (no cgo); real-LiveKit suites (rooms/proximity/presence/…) NOT EXECUTED (no SFU binary) — the fake-SFU smoke proves the application contract, not LiveKit infrastructure.

## 16–18. Gemini (three rounds, all executed)
- **R1** (fix first: 2 blockers, 2 majors, 4 minors, 1 info): reload double-count, teleport occupancy desync, spawn probing bypass/false hint — all real; fixed (one fix exposed a cheating test fixture, now physically placing players).
- **R2** (do not ship): caught a dead admission pre-check in my own fix, the un-applied eviction-occLeave edit, and the missing upper-bound guard — all fixed with `TestReloadEvictionKeepsOccupancy`.
- **R3** (focused): all resolved, no new findings — **VERDICT: ship** (reviewer re-ran vet/tests/room-permissions).

## 19. Known limitations
Capacity granularity is per area with no admission queue; capacity edits propagate by reload (seconds); screen-share resume is manual by browser design; fake-SFU coverage is contract-level.

## 20. Deployment & rollback
No migrations, no new dependencies, no API changes. Deploy: rebuild binary + web bundle. Rollback: revert the commit (all changes additive; existing unlimited-capacity areas behave exactly as before). `TILEWORK_FAKE_SFU` must never be set in production (startup enforces it).

## 21. Final release recommendation: **SHIP**
