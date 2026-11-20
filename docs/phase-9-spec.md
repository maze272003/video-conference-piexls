# Phase 9 Specification (Proposed) — Superadmin & Platform Operations

Audit-first result: there is no platform layer at all (only a metrics token). Phase 9 introduces a **minimal, fail-closed superadmin surface** that reuses the existing audit log, limiters, and org machinery. No new tables for roles; no org deletion; no speculative monitoring.

## 1. Executive summary
Essential: (A) a single platform-admin credential with strict separation from org roles; (B) a read-mostly platform console API (org directory + stats, user lookup, platform audit tail, email/job counters) + a small ops page; (C) org suspension/reactivation wired to the ALREADY-ENFORCED status field, with live-world eviction on suspend. Optional (each needs its own mini-spec): user disable, security-event reporting, richer dashboards, org deletion (explicitly excluded by default).

## 2. Superadmin authentication (A)
- `TILEWORK_PLATFORM_ADMINS`: comma-separated account emails (env/config, additive). A user on that list AND signed in gets platform endpoints; nobody else ever sees them (404, indistinguishable).
- **Separation guarantees**: platform endpoints authorize ONLY via this list — they never consult or mutate org roles; org owners get zero platform power; a platform admin acting inside an org is an ordinary member unless separately granted. No escalation path in either direction.
- Login is the normal account flow (rate-limited, recovery codes); optionally require the metrics token as a second header for mutations. All platform mutations audited with `org_id NULL` + `actor` + a `platform.*` action prefix.

## 3. Platform console (B) — read-mostly
- `GET /api/platform/overview`: counts (orgs active/suspended, users, online now via the Phase-8 registry aggregation), media/world counters from the existing metrics registry.
- `GET /api/platform/orgs?query=`: directory + search (slug/name/email of owner), per-org: status, member count, workspace count, created_at, last activity (latest audit row). Pagination.
- `GET /api/platform/users?query=`: account lookup by email/name: id, created, orgs count, last seen (sessions table), **never** passwords/hashes/recovery codes.
- `GET /api/platform/audit?before=`: tail of `audit_log` across orgs (the existing table; includes platform.* rows).
- `GET /api/platform/health`: job liveness (reconciler last-run age, revoke-queue depth, position-saver lag) + email counters (sent/errors from invitation rows) — all derived from existing state, no new instrumentation daemon.
- UI: a `/#platform` page (member-invisible unless the signed-in account is on the list): overview cards, org table with search, user lookup, audit tail. Reuses dept-section styling + i18n.

## 4. Suspension / reactivation (C)
- `POST /api/platform/orgs/{org}/suspend` `{reason}` and `/reactivate`: guards — reason required (≤300 runes, stored in audit detail, never messages), confirmation phrase in the UI; audited (`platform.org.suspend`).
- Effects on suspend: set `status='suspended'` (all existing enforcement then fails closed: join 404/unavailable, admission checks), evict every live member of that org's worlds (reuse `evict`), revoke nothing else. Reactivate simply flips back; members reconnect normally. **Idempotent, reversible, no data loss** — the anti-deletion stance.

## 5. What stays out (explicit)
Org deletion, user deletion/disable, password resets by admins, direct message/content access (never), new metrics infrastructure, any paid service.

## 6. Security requirements
Platform endpoints: admin-list-only, 404 for others, `adminLim`-style rate limit, all inputs validated, audit on every mutation, reasons stored, no secrets in logs, suspend requires the org to exist (404 otherwise), no cross-tenant leakage in directory (platform admins are the exception BY DESIGN and only see metadata, not content).

## 7. Database impact
**None.** Reuses `organizations.status`, `audit_log`, `sessions`, `org_invitations` counters. (Optional later: a `platform_admins` table — unnecessary for one env var.)

## 8. Testing strategy
- Go: admin-list authorization (404 for others, incl. org owners), directory search isolation of fields, user lookup never returns secrets, suspend→reactivate cycle with enforcement checks (join 404 → restored), audit rows written, rate limits, idempotency.
- Browser: `platform-ops.mjs` — admin sees console, searches org, suspends → victim org's join-info 404 and member evicted → reactivates → restored; an org owner CANNOT reach platform endpoints (404) and sees no console link. Five-run stability + full regression sweep.
- Security review: Gemini rounds (escalation attempts, tenant-boundary probes, audit completeness).

## 9. Implementation stages
1. Config + admin-list middleware + 404 discipline → 2. Read endpoints (+ tests) → 3. Suspend/reactivate + eviction (+ tests) → 4. Console UI → 5. e2e + sweep → 6. Gemini rounds → 7. report. Sequential; no file conflicts.

## 10. Risks & rollback
Risk: platform power creep → mitigated by read-mostly default, env-var admin list, full audit, and the explicit out-of-scope list. Rollback: revert commit; no data model changes; suspended orgs can be reactivated by SQL if the binary is rolled back mid-incident.

## 11. Acceptance criteria
Platform admin-list only; zero escalation between org and platform roles; suspend fully fails closed and evicts; reactivates cleanly; audit for every mutation; console invisible to non-admins; all existing suites green (8 Go packages, all browser scenarios, 5× stability); Gemini ship verdict.

## Essential vs optional
ESSENTIAL: A (credential + separation), B (console: overview/orgs/users/audit/health), C (suspend/reactivate). OPTIONAL mini-specs: user disable, security-event reports, dashboards beyond counters, org deletion (requires explicit human approval and a safeguard design).
