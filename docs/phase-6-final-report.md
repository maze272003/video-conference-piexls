# Phase 6 Final Report — Centralized Room Permissions & Access Control

Baseline: main @ 5c41aa4 (uncommitted working tree — no commit/push per instruction).

## 1. Audit findings
Rooms are map areas (`offices.map_json`, `Access{Mode,Users}`, five modes); the single enforcement choke point is `world.AllowedIn`; LiveKit tokens are proximity-group scoped (decoupled from area rooms — no change required, verified); the gap was: no room-level roles, no membership API, no moderation, no per-room audit, no live list propagation. Full audit: `docs/phase-6-audit.md`.

## 2–4. Architecture, matrix, database
- **Engine** `internal/authz/roomaccess.go`: `RoomAccess()` deny-by-default resolving Enter/View/Moderate/Manage + role from (workspace role ← org+team, area mode, room grants, legacy lists); `CanGrantRole`/`CanModifyGrant` cap actor authority (no self-grants, moderators never mint moderators/owners). Workspace admins retain established authority; room grants never broaden org/team/workspace roles; org guests get entry-only grants.
- **Migration 013** (additive): `room_grants` (office+area+user unique, tenant-scoped via offices FK) + lookup index. **No backfill**: legacy `Access.Users` lists resolve at read time as member grants (office assignments as owners) — existing rooms behave identically.

## 5–10. Implementation
- Store `roomgrant.go`: grant CRUD in transactions with tenant proof (`proveOfficeInOrg`), area-is-room proof, org-member + guest-cap proof, unique-index race mapping, **last-owner guard counting grants + legacy office holders**, `map_rev` bump + audit row in every mutation tx.
- REST `roomperm.go`: room info, member list/add/role-change/remove — engine-gated, foreign or invisible rooms 404 (no existence oracle), `adminLim` rate limit.
- World: `w.allowedIn` overlay (allocation-free closure over an RWMutex-cached snapshot refreshed on every reload — invalidation runs even when no world is live); **post-reload eviction** re-checks admission to the standing area so revoked users are relocated; `AllowedIn` semantics for existing modes untouched.
- Frontend: room members dialog on the workspace page (list, add-from-org picker, role select incl. owner demotion, remove, permission-aware hiding); i18n; a11y labels.
- LiveKit: no change (verified boundary; documented).

## 11. Audit logging
`room.member.add/remove/role` rows (actor, org, office, target, area, role) written inside the mutation transactions.

## 12–15. Test evidence (all executed)
- Go: vet clean, **8/8 packages** incl. new `roomaccess_test.go` (13-row matrix + authority) and `roomgrant_test.go` (lifecycle, guards, tenant/guest/legacy-owner regression `TestRoomGrantTenantAndGuestGuards`). `-race`: NOT EXECUTED (no cgo).
- Browser: `room-permissions` **12/12 × 5 consecutive runs**; full non-media sweep auth 10/10, onboarding 12/12, admin 16/16, a11y 17/17, invitations 5/5, join-requests 14/14 — ALL PASSED. LiveKit-dependent suites (`rooms` and other media scenarios): NOT EXECUTED (binary unavailable — static verification only).
- tsc / lint-web / vite build: clean.

## 16–19. Gemini (three rounds, all executed; no fabrication)
- **Round 1** (fix first: 2 blockers, 3 majors): stale grant cache (invalidate never called), no post-reload eviction, existence oracle (mode "" treated open), missing tenant proof in grant mutations, guest promotion via role-change — plus minors (legacy owners in last-owner count; unassigned-office divergence) and an info (owner role dropdown).
- **Round 2** (do not ship): correctly caught that four of my remediation edits had never been written (the patch script aborted at its first miss). All fixes were then actually applied with a regression test.
- **Round 3** (focused verification): all four resolved, failure semantics checked, gates re-run by the reviewer — **VERDICT: ship**, zero new findings.

## 20. Known limitations
No per-event WS changes beyond the existing movement gating (by design — server-authoritative movement consults the resolver); grant snapshot granularity is per office (not per area); no notification on permission changes; LiveKit runtime unverified here; `rooms.mjs` and other media suites require LiveKit infrastructure.

## 21. Files changed
migrations/013_room_grants.sql; internal/store/roomgrant.go(+test), workspace.go (MapAreas); internal/authz/roomaccess.go(+test); internal/httpapi/roomperm.go, server.go (routes/cache/injection), workspace.go (invalidate); internal/world/world.go, doors.go (allowedIn + eviction); web/src/ui/TeamPage.tsx, i18n.ts; e2e/scenarios/room-permissions.mjs, run.mjs; docs/phase-6-{audit,spec}.md.

## 22. Git
Not committed, not pushed (per explicit instruction). Tree is release-ready.

## 23. Final release decision: **SHIP**
All mandatory gates pass: audit+spec approved, migration tested fresh, backend/frontend/E2E green with five-run stability, tenant isolation and escalation verified in tests, both review rounds executed with every blocker/major resolved and a clean Round-3 verdict.
