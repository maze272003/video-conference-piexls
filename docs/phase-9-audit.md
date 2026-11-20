# Phase 9 Audit — Superadmin & Platform Operations

Audit-only (no implementation). Baseline: main @ e6803ec (Phases 1–8 shipped).

## 1. What "admin" means today (verified)
- **`httpapi/admin.go` = office-admin, not platform-admin**: `adminSession` requires the session's *office* role `admin` (legacy office membership). Endpoints: office audit list, announce, member removal, office invites, map/announce actions. Every action is org-scoped through the audit log (`audit_log.org_id`).
- **The only platform-wide credential is `TILEWORK_METRICS_TOKEN`**, gating `/metrics` (Prometheus text; open in dev, token-or-404 in production). `/healthz` is a public liveness string.
- **No superadmin role, table, or bootstrapping exists**; `users` has no platform flag; no `/api/platform/*` surface.

## 2. Organization lifecycle (verified)
- `organizations.status` ∈ active|suspended|archived is **consumed** everywhere (join-info 404, join-requests `ErrUnavailable`, workspace admission) but **produced by nothing**: no endpoint sets suspension; the only writes are creation (`active`) and office archival (per-workspace `offices.archived`, org-owner gated from Phase 3). Suspension today is a dormant schema capability.
- No org deletion anywhere (correct — destructive and out of scope so far). No org directory/search beyond per-member `WorkspacesForCaller`.

## 3. User accounts
- Accounts: email+password (+ optional GitHub/Google OAuth), recovery codes, profile/avatar editing, multi-org membership. **No account lookup, disable, or deletion by anyone.** Sessions can be cut per-office by eviction; no global session revocation for one user.

## 4. Statistics, dashboards, observability
- `/metrics` (Prometheus): world populations, issued/revoked media tokens, reconcile removals, HTTP counters, process metrics. `loadgen` + `bench/` provide measured capacity numbers. **No human operational dashboard** anywhere; the org dashboard is member-facing only.
- Background jobs: media reconciler ticker (10 s), revoke queue (bounded 4096), position-saver worker, per-office world goroutines. Failures appear as log lines and metrics counters only — no surfaced job status.

## 5. Audit & security events
- `audit_log` is org-scoped (org_id nullable for legacy office actions) with per-office viewer (`GET /api/admin/audit`, office admin). **No platform-wide audit viewer.** Security-relevant events recorded: joins, invites, join decisions, room grants, org CRUD.

## 6. Email delivery
- Invitation emails: per-row `email_sent`/`email_error` (Phase 4) visible in the org invitations list. Join/decision emails: best-effort goroutines, outcome **logged only**. No aggregate delivery diagnostics.

## 7. Abuse controls (verified, healthy)
- Limiters: `authLim` (per IP/user), `orgLim`, `adminLim`; demo-mode caps; message-length caps everywhere; input validation at every boundary; production config fail-closed defaults. No suspicious-activity detection (by design so far — free platform, minimal data).

## 8. Tenant isolation
- Engine-verified across Phases 1–8 (orgRef/wsRef 404 discipline, authz.RoomAccess, workspace admission, reconciler-enforced media). A platform layer must ride ON these, never beside them.

## 9. Findings summary
| Area | Status |
| --- | --- |
| Platform superadmin | **Missing** (only metrics token exists) |
| Org suspension/reactivation | Schema + enforcement ready; **no producer** |
| Org directory/search, platform stats | **Missing** |
| User account lookup/management | **Missing** |
| Platform audit viewer | **Missing** (per-office viewer exists) |
| Email diagnostics | Partial (invitation rows only) |
| Background-job visibility | Metrics only |
| Health/status | `/healthz` + `/metrics` only |
| Rate limits / isolation / audit infra | Present and reusable |
| Destructive org deletion | Absent by design — keep requiring explicit approval |
