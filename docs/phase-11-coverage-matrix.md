# Phase 11 Coverage Matrix (Stage 1)

Legend — Coverage: ✅ existing suite · 🟡 partial · ❌ none. New Req: planned Phase-11 scenario (see test plan IDs). Status column filled during Stage 4.

| Phase | Feature | Role | Scenario | Coverage | New Req | Status | Defect |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Org creation/ownership | owner | create → owner role, session switches | ✅ auth/onboarding | — | | |
| 1 | Multi-org + switching | member | belong 2 orgs, switch, both intact | 🟡 auth | M1 | | |
| 1 | Tenant isolation (IDOR) | outsider | foreign org/user/room/notification ids → 404 | ✅ invitations/room-perms/presence | — | | |
| 1 | Suspension enforcement | platform | suspend → join 404, ws refused, reactivate | ✅ platform-ops | — | | |
| 1 | Slug uniqueness, dup membership | owner | dup slug/org member rejected | ✅ store tests | — | | |
| 2 | Onboarding wizard all paths | new user | create-org / skip / join / invite entry | ✅ onboarding (12) | — | | |
| 2 | Refresh/back/multi-tab during wizard | new user | state survives | 🟡 | O2 | | |
| 2 | Departments CRUD | admin | create/update/members | ✅ admin | — | | |
| 3 | Teams/workspaces/rooms CRUD | admin | create/edit/archive, team vs org scope | ✅ admin | — | | |
| 3 | Position persistence + map reload | member | rejoin at last position, reload propagates | 🟡 admin | R2 | | |
| 4 | Invitation lifecycle | owner | create/preview/expire/revoke/limits/email-link | ✅ invitations (5) | — | | |
| 4 | Link navigation end-to-end | recipient | real link → preview → auth → accept → destination | ✅ invitations | I1 (OAuth variant NOT EXECUTED) | | |
| 4 | Google OAuth invitation flow | recipient | Journey 1 | ❌ (no creds) | I2 | NOT EXECUTED | |
| 4 | Existing-user OAuth join | member | Journey 2 | ❌ (no creds) | I3 | NOT EXECUTED | |
| 4 | Account mismatch/state security | recipient | wrong identity, bad state | 🟡 (unit-level) | I4 (unit+browser around handlers) | | |
| 4 | Concurrent acceptance | two recipients | one wins, atomic | ✅ Go tests | — | | |
| 5 | Join-request state machine | user/admin | pending→approved/rejected/cancelled/expired | ✅ join-requests (14) | — | | |
| 5 | Notifications ownership/pagination | user | isolate, unread, read-one/all | ✅ join-requests | — | | |
| 5 | **Approval while user online** | member | switcher/badge update without re-login | ❌ | M2 (Journey 4) | | |
| 5 | **Offline approval → login sync** | member | Journey 3 tail | 🟡 | M3 | | |
| 5 | **Multi-tab convergence** | member | both tabs reflect membership | ❌ | M4 | | |
| 5 | **Membership revocation mid-session** | admin/member | access invalidated, ws eviction | ❌ (org-level removal endpoint absent — audit) | M5 | | |
| 6 | Room permission matrix | all roles | enter/view/moderate/manage + grants | ✅ room-permissions (12) | — | | |
| 6 | Live revocation → eviction | member | grant removed → dropped from group | ✅ Go + e2e | — | | |
| 7 | Capacity/occupancy/teleport/spawn | member | limits + reload integrity | ✅ Go + media-smoke | — | | |
| 7 | Media contract (consent→group→token) | member | fake-SFU smoke ×5 | ✅ media-smoke | — | | |
| 7 | Real LiveKit A/V, screen share live | member | real SFU | ❌ | — | NOT EXECUTED (no SFU) | |
| 7 | Screen-share ended/restart states | member | ended hint, no dup tracks | 🟡 client-only paths | R1 | | |
| 8 | Presence + room directory | member | online list, occupancy, permission pills | ✅ presence-directory (8) | — | | |
| 8 | Guest/foreign restrictions | guest/outsider | hidden/denied | ✅ presence-directory | — | | |
| 9 | Platform console + suspend cycle | platform admin | overview/search/users/audit/suspend/reactivate | ✅ platform-ops (14) | — | | |
| 9 | Org owner denial | owner | platform routes 404 | ✅ platform-ops | — | | |
| 10 | Security headers (no wildcards) | anonymous | full CSP set pinned | ✅ headers_test | — | | |
| 10 | Backup/restore | operator | online backup + boot-on-restored | ✅ restore-drill ×3 | — | | |
| 10 | Health/metrics | operator | /healthz /readyz /metrics + gauges | 🟡 | P1 | | |
| 11 | Network allowlist instrumentation | all | structured capture, classify expected vs defect | ❌ | N1 | | |
| 11 | Viewport matrix (10 profiles × orientations) | all | responsive + scrolling (20 cases) | ❌ | V1/S1 | | |
| 11 | Mobile office journey (Journey 5) | member | login→…→office→logout on phone profile | ❌ | V2 | | |
| 11 | Failure injection (offline mid-mutation etc.) | all | Journey 6 | 🟡 resilience | F1 | | |
| 11 | Browser matrix Firefox/WebKit | all | — | ❌ | — | NOT EXECUTED (not installed) | |
