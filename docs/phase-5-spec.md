# Phase 5 Specification — Join Requests & Notifications

## 1. Data model
**Migration `012_join_requests.sql` (additive)**
- `CREATE UNIQUE INDEX join_requests_pending ON join_requests(org_id, user_id) WHERE status='pending';` (SQLite partial index — hard duplicate-pending guarantee incl. concurrent creates)
- `CREATE INDEX notifications_unread ON notifications(user_id, read_at) WHERE read_at IS NULL;` (unread count)
- `ALTER TABLE join_requests ADD COLUMN decided_at INTEGER;` — no: `reviewed_at` already exists. No extra columns needed.

**Join request lifecycle**: `pending → approved | rejected | cancelled` (terminal). `expired` is **computed** at read: pending older than 30 days renders/rejects as expired (approval of a stale request fails with 410, mirroring invitations). Re-request after any terminal state: allowed immediately (only one *pending* per (org,user) — enforced by the partial unique index); creation rate-limited via `authLim` per user.

**Notification record** = existing table. `kind` strings: `join.request` (to admins), `join.approved`, `join.rejected`, `invitation.accepted` (existing). `payload` = JSON `{title, org, entityId}` — rendered as untrusted text client-side; never tokens/secrets.

## 2. API (existing conventions: `{org}` slug-or-id via orgRef, writeJSON errors, orgLim/authLim)
| Method/Path | Auth | Role | Notes |
| --- | --- | --- | --- |
| `GET /api/orgs/{org}/join-info` | none | public | active orgs only: `{name, slug, allowJoinRequests}` — the minimal safe discovery (no directory, no member data) |
| `POST /api/orgs/{org}/join-requests` | user | non-member | body `{message?}`; 404 foreign/inactive, 409 if member or pending exists, 403 when `allowJoinRequests=false`; role fixed `member` |
| `GET /api/me/join-requests` | user | own | own requests w/ org name + status + timestamps |
| `POST /api/join-requests/{id}/cancel` | user | requester | pending→cancelled (guarded UPDATE) |
| `GET /api/orgs/{org}/join-requests?status=` | user | org owner/admin | admin review list (requester name/email, message, dates) |
| `POST /api/orgs/{org}/join-requests/{id}/approve` | user | org owner/admin | tx: guarded pending check + staleness + requester-still-non-member + membership insert (role `member`, never downgrade) + status flip + audit + requester notification |
| `POST /api/orgs/{org}/join-requests/{id}/reject` | user | org owner/admin | body `{message?}`; pending→rejected + requester notification |
| `GET /api/notifications?limit=&before=` | user | recipient | newest-first keyset pagination |
| `GET /api/notifications/unread` | user | recipient | `{count}` |
| `POST /api/notifications/{id}/read` | user | recipient | idempotent; other-user id ⇒ 404 |
| `POST /api/notifications/read-all` | user | recipient | idempotent |

Self-approval is structurally impossible: approvers must be members, requesters must be non-members.
Suspended org: join-info 404, create/approve → 403 `ErrUnavailable`. Team admins get nothing here (org scope).

## 3. Frontend
- **Join flow (org-less or multi-org users)**: OrgHome "Join an organization" panel — slug input → join-info card (name + joinable) → request button; "My requests" list (status, cancel). Members-only `allowJoinRequests=false` shows a closed state.
- **Admin review**: OrgHome "Join requests" section (owners/admins): pending list with requester name/email/message, approve/reject (optional reason), status filter.
- **Notification center**: bell in the office topbar + org-nav with unread badge; dropdown list (read/unread states, mark-one, mark-all, empty/loading/error states); click navigates via server-verified routes (own requests page / org dashboard) with safe fallback when the entity is gone; poll unread every 30 s + refetch on focus (durable refetch = source of truth; realtime bus documented as absent).
- All strings through i18n; reuse phase-2/3 CSS; keyboard accessible (buttons w/ aria-labels, focus trap n/a for dropdown).

## 4. Email
Post-commit, best-effort, non-blocking: `join.request` → org owners/admins (one email per admin, grouped payload), `join.approved`/`join.rejected` → requester. Reuse `mail.Config` + text templates; outcome logged only (no per-notification delivery rows — documented limitation, matches Phase 4 invitations' row-level tracking only where a row exists).

## 5. Authorization matrix
| Action | owner | admin | member | guest | non-member |
| --- | --- | --- | --- | --- | --- |
| create join request | — | — | — | — | ✓ (not member of that org; org active + allows) |
| view own / cancel own | ✓ (any authenticated user, own rows only) | | | | |
| list org requests / approve / reject | ✓ | ✓ | ✗ | ✗ | ✗ |
| list/read notifications | recipient only (any role) | | | | |
| cross-org anything | 404 (orgRef) everywhere | | | | |

## 6. Tests
- **Go store/httpapi**: create (dup-pending via unique index incl. concurrent), own-list/cancel, admin list/approve/reject (role matrix, cross-tenant 404, suspended 403, stale→410, member-already→409-safe, no role elevation, never downgrade), concurrent approve×2 → exactly one membership + one approved, approve-race-cancel, notifications (insert/list/unread/mark-one-ownership-404/mark-all/pagination/idempotency), join-info exposure limits.
- **Browser** `e2e/scenarios/join-requests-notifications.mjs`: scenarios A–L from the brief (request → admin review → approve → member; reject; cancel; duplicate prevention; cross-tenant denial; notification isolation between users; mark-one/mark-all; deleted-entity fallback; concurrent approval single membership; Phase-4 invitation still works). Five consecutive runs + full six-suite sweep.
- Gemini 3.8 Flash rounds 1–2 per the standing process.

## 7. Deferred / out of scope
Team-level join requests (schema ready; org-level only this phase), realtime push bus (polling fallback documented), notification preferences screen, digest emails.
