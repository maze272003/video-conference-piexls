# Phase 5 Audit — Join Requests & Notifications

Baseline: main @ 963625c (Phases 1–4 shipped). Working tree clean. No Graphify/convex present in this repository; AI guidelines = AGENTS.md (repo root).

## 1. Current architecture (verified in code)
- Go + SQLite (WAL, embedded migrations `store/migrations/00{1..9}` + `011_invitations.sql`), `internal/store` owns SQL, `internal/httpapi` owns routes/handlers (`mux.HandleFunc` method+path patterns), `internal/authz` the permission table, `internal/mail` stdlib SMTP w/ dev fallback.
- Sessions: opaque cookie, SHA-256-stored, org-bound (`sessions.org_id`); `orgRef` resolves `{org}` (slug-or-id) and enforces membership (404 for foreign).
- Roles: org owner > admin > member > guest; team owner/admin/member; `authz.Can`, `CanManageTeam`; guests denied team/dept membership everywhere.
- Audit: `auditOrg` → org-scoped rows; notification rows written directly inside the invitation acceptance tx (`invitation.go`).

## 2. Existing schema (migration 008)
- **`join_requests`**: id, org_id, team_id (NULL), user_id, requested_role CHECK(member|guest), message, status CHECK(pending|approved|rejected|cancelled|expired), reviewed_by/at, review_message, created_at. Indexes: (org_id,status,id), (user_id). **Zero code uses it.**
- **`notifications`**: id, org_id (NULL), user_id, kind, payload TEXT, read_at, created_at. Index (user_id,id). **No read API, no helpers beyond the invitation write; no UI.**
- `organizations.allow_join_requests` exists and is editable in org settings (Phase 2) but gates nothing yet.

## 3. Integration points to reuse
- Invitation acceptance tx pattern (guarded `UPDATE ... WHERE status='pending'`, membership insert w/ role non-downgrade, audit+notification in-tx) — the approval transaction mirrors it.
- `mail.Config` + post-commit send with outcome recorded; rate limiters `authLim`/`orgLim`; `writeJSON` error conventions (400/401/403/404/409/410/429).
- UI: OrgHome dashboard sections, OrgSwitcher dropdown, office topbar, i18n dictionary, phase-2/3 CSS classes.

## 4. Gaps / risks
1. No public org discovery — join flow needs a minimal safe by-slug lookup (no directory).
2. The office WebSocket is a world/game protocol, not a user pub/sub — **no general post-commit realtime channel exists**. Per the brief's fallback rule: durable polling/refetch (bell badge + focus/interval refetch) instead of new broker infra.
3. No background email queue — same as Phase 4: post-commit best-effort send, outcome logged.
4. `requested_role` allows guest|member; approvals must never grant owner/admin.
5. Duplicate pending requests need a partial unique index (none today).

## 5. Recommended boundaries
- Org-level join requests only; `team_id` stays NULL (schema already supports a future team flow — documented deferral, per brief §5).
- Expired = computed at read (30-day TTL), consistent with invitations; no cron.
- Notifications: one system (existing table), recipient-owned reads, untrusted-payload rendering, no secrets in payloads.
