# Phase 11 Audit — Comprehensive QA & Launch Validation (Stage 1)

Audit-only. Baseline verified: `main` @ `bc6bac3` == `origin/main`, working tree clean. No source modified in this stage.

## 1. What exists (verified)
- **Backend** (Go, 8 packages): auth (password + optional GitHub/Google OAuth with state validation), org/tenant scoping (`orgRef` 404 discipline), teams/workspaces/rooms, Phase-4 invitations (SHA-256 tokens, atomic acceptance), Phase-5 join requests + notifications, Phase-6 room-permission engine (`authz.RoomAccess`, `room_grants`), Phase-7 capacity + fake-SFU, Phase-8 presence/room directory, Phase-9 platform ops (admin-list, suspend/reactivate), Phase-10 security headers + backup tooling + DB/WAL metrics.
- **Frontend** (React/TS/Vite): login/register (tabbed), OAuth buttons, onboarding wizard, org dashboard (teams/workspaces/departments/invitations/join-requests/settings/online-now), workspace page (rooms + members dialog + directory badges), office (Pixi world, media bar, touchpad, minimap), notification bell, org switcher, `#platform` console.
- **Tests**: 26 e2e scenarios (9 core suites + media-smoke + art/capture/etc.), Go unit/integration per package, `restore-drill.mjs`, tsc/lint/vite build, gauntlet with dep-scan gates.
- **Infrastructure**: multi-stage distroless Docker image, compose (local/production/bench), Caddy TLS, `/healthz` `/readyz` `/metrics`, runbook, backup.sh, alerts.

## 2. Environment capabilities and hard limits (honest)
| Capability | Status |
| --- | --- |
| Browser automation (Chromium via CDP) | Available — all suites run this way |
| Real Google OAuth | **BLOCKED** — no Google client credentials in this environment; flows are implemented (`auth.go` requires `TILEWORK_OAUTH_GOOGLE_*` + `PUBLIC_URL`) but cannot be executed for real. Strategy: exhaustive state/redirect unit+browser tests around the handlers + honest NOT EXECUTED for the live Google leg |
| Real LiveKit | **NOT EXECUTED** — no SFU binary; fake-SFU contract coverage only (Phase 7) |
| Firefox / WebKit | **NOT EXECUTED** — runner is Chromium-CDP based; no browsers installed |
| Physical devices | None — viewport **emulation only** |
| `-race` | NOT EXECUTED (no cgo) |
| SMTP | Dev fallback (invite link returned to inviter) — real SMTP leg simulated by design |

## 3. Coverage assessment (features → current tests)
Well covered: auth lifecycle, onboarding, admin office ops, a11y, invitations (accept/expire/revoke/limits), join-request lifecycle + notification isolation, room permissions (matrix incl. cross-tenant), presence/directory, platform ops, media contract (fake-SFU), capacity/occupancy, restore.

**Gaps found in Stage 1 mapping** (candidates for Stage 4+ work, not yet judged defects):
1. **Membership-sync journeys (Part D)**: approval/acceptance is verified backend-side and by *manual refresh*; no test drives approval while the user is *online* (switcher/badge updating without re-login), multi-tab convergence, or org-member removal mid-session (team-member removal exists; **no organization-member removal endpoint found** — switcher shows only own orgs).
2. **Invitation link journeys**: token-through-auth retention is tested for password registration; the OAuth path (invite → Continue with Google → callback preserves invite) is untestable here but its state/redirect plumbing can be tested without Google.
3. **Network instrumentation**: lib.mjs captures console/pageerror only; no structured network log with allowlist classification.
4. **Mobile/scrolling**: no viewport-matrix scenario; a11y suite runs desktop only. TouchPad exists for the office.
5. **Failure injection**: resilience.mjs covers ws drop/restore; no API-failure/offline-mid-mutation scenarios.
6. **Suite count drift**: baseline counts in the brief (e.g. invitations 5) match current, verified this stage.

## 4. Risks & dependencies
- OAuth credentials would unblock Journey 1/2's Google legs; without them those stay NOT EXECUTED (never mocked as PASS).
- Mobile fixes (Part G) may require CSS work — bounded by existing theme; no redesign.
- Network/scrolling scenarios add runtime; keep suites independent.

## 5. Recommendation
Proceed to Stage 2 with: coverage matrix (docs/phase-11-coverage-matrix.md), test plan (docs/phase-11-test-plan.md), device matrix (docs/phase-11-device-matrix.md), opened defect register (docs/phase-11-defect-register.md). No application code changes are requested by Stage 1 findings except as Stage 4–6 evidence demands.
