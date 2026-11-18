# Phase 4 — Organization & Team Invitations: Audit, Specification & Plan

Baseline: main @ d42b6c8 (Phases 1–3 shipped). Reviewer: Gemini 3.8 Flash ×2. No paid features.

## 1. Architecture audit (Stage 1 findings — actual code)

| Area | State |
| --- | --- |
| `org_invitations` (008) | **Schema exists, zero code uses it.** Columns: token_hash BLOB UNIQUE, org_id, team_id NULL, invited_email, invited_by, role (admin/member/guest/owner), type (org/team/org_team), max_uses/uses, status (pending/accepted/revoked/expired), message, expires_at, accepted_at/by, revoked_at, email_sent/error. Missing vs brief: `revoked_by` |
| `join_requests` (008) | Table only; Phase 5 scope — untouched |
| `notifications` (008) | Table only; no store helpers yet |
| Legacy `invites` | Office-level; `hashToken` = SHA-256 (32B), revoked/uses/expires pattern — reuse conventions |
| Email/SMTP | **Does not exist.** No config, no sender. `net/smtp` (stdlib) + env config will be added; dev mode logs instead of sending |
| Existing invite UI | AdminDialog invites tab manages LEGACY office invites only |
| Auth/onboarding | Email+password accounts, `?invite=` param already takes routing precedence (Phase 2) |

## 2. Specification

### Lifecycle (statuses kept from 008)
`pending → accepted | revoked | expired | exhausted`
- accepted/expired/revoked are terminal; "exhausted" is computed (`uses >= max_uses`) — no extra status column.
- Expiration evaluated server-side on every read (`expires_at > now AND status='pending'`).

### Migration `011_invitations.sql` (additive)
- `ALTER TABLE org_invitations ADD COLUMN revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL;`
- Indexes: `(org_id, status)`, `(team_id)`, `(invited_email)`, `(expires_at)`; token_hash already UNIQUE-indexed.

### Domain (store/org-invitations.go)
- `CreateInvitation(orgID, teamID *int64, type, email, role, maxUses, ttl, message, inviter)` — tx: team∈org validation, role allow-list (org: admin/member/guest — owner only via direct grant, never invitation; team: owner/admin/member), token = 32 crypto-random bytes (hex URL-safe), stores SHA-256 only.
- `InvitationByTokenHash`, `PreviewInvitation(token)` (public: org/team names, role, inviter name, expiry, status — NO email), `AcceptInvitation(token, userID)` — single tx: pending+unexpired+uses<max → existing-membership conflict check (409) → create org membership (role from invite; NEVER downgrade an existing member's higher role) → team membership if type team/org_team → `uses+=1`, status→accepted, accepted_at/by → audit + notification rows. Concurrent over-acceptance blocked by `UPDATE … WHERE uses<max_uses` guarded by the row lock inside the tx.
- `RevokeInvitation(orgID, invID, by)` (status pending→revoked, revoked_at/by), `ListInvitations(orgID[, teamID])` (status computed: expired/exhausted derived), `ResendInvitation` (new token? No — same row, new raw token emailed? Brief: resend re-sends the SAME invitation link; keeps token. Regenerating = revoke+create. Choose: resend re-emails the existing link; only pending resends allowed).
- Expiration sweep: pending+`expires_at<=now` treated as expired at read time (no background job needed).

### Authorization matrix
- Create/list/revoke/resend org invitations: `authz.PermOrgInvite` (owner/admin).
- Team invitations: `CanManageTeam(orgRole, teamRole)`; role ≤ inviter's own grant (team admin may invite member/admin but not owner).
- Public preview/accept: unauthenticated preview allowed (token = capability); accept requires an authenticated account OR registration-with-token (email must match invited_email when set).

### API (httpapi/invitations.go)
- `POST /api/orgs/{org}/invitations` (create; body: email?, teamId?, type, role, maxUses, ttlDays, message) → returns the acceptance URL once (raw token, never stored).
- `GET /api/orgs/{org}/invitations` (+`?team=`), `POST …/{id}/resend`, `DELETE …/{id}` (revoke).
- Public: `GET /api/invitations/{token}` (preview), `POST /api/invitations/{token}/accept` (auth), `POST /api/auth/register` gains optional `invite` token → registration + atomic acceptance + auto-switch.
- Rate limits: creation via orgLim; preview/accept via authLim.

### Email (internal/mail + config)
- Config: `SMTP_HOST/PORT/USER/PASS/FROM`, `EMAIL_FROM_NAME`; absent host ⇒ dev mode (log the link server-side at INFO without the token? The link must reach the invitee — dev mode logs full link to server log only; production without SMTP ⇒ create works, email_sent=0, email_error recorded, UI shows the copyable link).
- Sender: stdlib `net/smtp` (PLAIN/STARTTLS), templates = two small text/html builders; `email_sent/email_error` recorded per send; send AFTER the tx commits (non-fatal).
- Notifications: rows for the invited user (when the email matches an existing account) + org admins on acceptance.

### Frontend
- OrgPage: Invitations section (list with status/uses/expiry, create dialog w/ role+team+maxUses+expiry, copy-link, revoke, resend) — replaces the legacy invites tab surface for orgs.
- TeamPage: same, team-scoped.
- Join flow: `/` + `?invite=<token>` → preview card (org/team name, role, inviter, expiry, sign-in/register CTA) → accept → auto-switch → dashboard. Registration carries the token through.

## 3. Test plan
- Store: create/accept/revoke/expire/limits, role non-downgrade, team∈org, concurrent over-accept (two tx), token hash-only storage, email-match enforcement, cross-tenant 404s.
- HTTP: permission matrix (member/guest/team-admin/org-admin), expired/revoked/exhausted 410/409, preview shape (no email leak), registration-with-invite e2e.
- Browser `invitations.mjs`: Scenario A org invite via UI link → second browser accepts → appears in members; Scenario B team invite → team-scoped access only; Scenario C revoked/expired rejected; Scenario D switching between two orgs; Scenario E legacy regression untouched.
- Gemini ×2 as before.

## 4. Execution order
1 spec (this doc) → 2 migration 011 + store + tests → 3 HTTP API + tests → 4 accept/registration integration → 5 mail + notifications → 6 UI → 7 browser scenario + full sweep → 8 Gemini r1 → 9 fixes → 10 Gemini r2 → 11 report + push.

Estimated surface: migration 011, `store/invitation.go` (+tests), `httpapi/invitation.go` (+tests), `internal/mail/mail.go`, `config.go` (+5 env vars), `web/src/ui/Invitations.tsx` + JoinScreen/AuthScreen invite wiring, i18n, CSS, `e2e/scenarios/invitations.mjs`.
