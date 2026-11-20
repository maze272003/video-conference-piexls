# Phase 11 Test Plan (Stage 2 proposal — awaiting approval)

## Principles
Execution-only evidence; PASS/FAIL/BLOCKED/NOT EXECUTED honestly; expected security rejections classified, not suppressed; no test weakened to pass; fixes follow the defect lifecycle (repro → root cause → minimal fix → regression → suites).

## New scenario work (all in the existing runner style, added to `e2e/scenarios/`)
| ID | Scenario file | Scope | Method |
| --- | --- | --- | --- |
| M1 | `membership-sync.mjs` | Multi-org independence + switching (Journey 2 minus OAuth: invitation via link, password identity) | 3 contexts: owner A, user C in org B invited to A; verify both memberships, switch back/forth, no leakage |
| M2 | — (extends M1) | **Approval while online** (Journey 4): B logged in on dashboard; A approves; B's switcher gains org A without re-login (poll/focus path — may surface a real product gap → defect, then fix per matrix) | 2 contexts + notification/badge polling |
| M3 | — | Offline approval → fresh login shows membership (Journey 3 tail) + logout/login persistence | 2 contexts |
| M4 | — | Multi-tab: two tabs of B converge after approval | 3 pages |
| M5 | `membership-revocation.mjs` | Remove B from org A (endpoint audit first — if absent, register as product decision, test team-level revocation + platform suspension instead, both already enforce eviction) | 2 contexts |
| I1 | `invitation-navigation.mjs` | Real link journeys: fresh tab, refresh mid-preview, back/forward, second tab, auth-retention (password), already-used/expired/revoked links | 1 owner + N victim contexts |
| I2/I3 | — | OAuth invitation legs | **NOT EXECUTED without Google creds**; handler-level state/redirect tests via Go (`oauth state`, invite retention through the `/auth/google` redirect param plumbing) |
| I4 | Go tests | OAuth state validation, mismatch policy, CSRF, redirect allowlist | unit/integration |
| N1 | lib instrumentation + `network-audit.mjs` | Structured response/error capture with scenario-tagged allowlist; run across the core journeys; report unexplained failures | runner hook + one scenario |
| V1 | `responsive.mjs` | 10-viewport matrix (emulated, both orientations): navigation, modals, tables, forms, org switcher, notification panel; no horizontal overflow on core pages | CDP viewport emulation |
| S1 | — (extends V1) | The 20 scrolling cases where applicable (body, nested panels, modals, dropdown, member/invite/request lists, directory, office viewport) | same |
| V2 | — (extends V1) | Journey 5 on the 390×844 profile: login → dashboard → switch → invitation accept → join approval → directory → office enter/move (touchpad) → logout | same |
| F1 | `failure-recovery.mjs` | Journey 6: offline mid-acceptance/mid-join-request (CDP network offline), restore, verify no duplicate state; double-submit; back-navigation during wizard | CDP offline emulation |
| R1 | — | Screen-share client states: ended-hint visibility + no duplicate share when toggled rapidly (contract-level; real capture needs permissions — emulated where possible, else NOT EXECUTED honestly) | office context |
| R2 | — | Rejoin position persistence + live map-reload propagation through the UI | 2 contexts |
| P1 | Go | /readyz + metrics gauges presence assertions | unit |

## Execution order (Stages 3–7)
1. Stage 3: add N1 instrumentation; baseline-run all existing suites (no app changes).
2. Stage 4: run new scenarios in the order M → I → F → R → P; capture evidence; log defects.
3. Stage 5: fix defects P0→P3 with regressions; rerun affected + related suites.
4. Stage 6: V1/S1/V2 viewport matrix; fix confirmed mobile issues (CSS-level, bounded).
5. Stage 7: full regression (all suites ×1, new scenarios ×5 stability where flake-prone).
6. Stage 8: independent Gemini review of fixes + results; Stage 9: final report (NO-SHIP/SHIP per gates).

## Environment constraints to carry into the final report
Real Google OAuth, real LiveKit, Firefox/WebKit, physical devices, `-race`: **NOT EXECUTED/BLOCKED** as detailed in the audit — never mocked as PASS.

## Estimated scenario inventory
Existing: 118 checks across 10 core suites (+art/tooling scenarios). New: ~14 scenario files / ~60 checks. Total ≈ 180 executed checks, plus the matrix rows marked NOT EXECUTED documented with reasons.
