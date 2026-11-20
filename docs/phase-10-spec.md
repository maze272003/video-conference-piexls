# Phase 10 Specification (Proposed) — Production Hardening & Launch

Consolidation, not expansion: close the six confirmed gaps with existing infrastructure, no new services, no paid tools.

## 1. Executive summary
Essential: (A) **backup automation + tested restore** (cron sidecar or host timer + a restore drill documented and executed once against a copy); (B) **security headers** middleware (CSP for the SPA, HSTS, frame/Referrer/MIME) at the Go layer so they hold on any proxy; (C) **dependency scanning** wired into the gauntlet (govulncheck + pnpm audit, fail on HIGH+); (D) **disk/health alerting hooks** (documented Prometheus scrape of the existing `/metrics` + a WAL/disk-size metric + a sample alert file); (E) **ops runbook** (`docs/runbook.md`: incident, backup/restore drill, release, rollback, maintenance); (F) **RTO/RPO targets stated** with proposed-vs-verified honesty. Optional: TURN-TLS config guide, bundle-size budget check, soak test.

## 2. A — Backup automation + restore testing
- `deploy/backup.sh`: host-side cron/systemd-timer wrapper running `tilework -backup` into a dated file, pruning beyond N days (default 14), with size sanity check. Documented for Compose and Dokploy.
- `deploy/restore-drill.md` + one **executed** drill recorded in the phase report: restore into a scratch volume, boot the binary, run a browser smoke against it (the e2e `TILEWORK_EXTERNAL_URL` mode), record wall-clock times → first real RTO/RPO data.
- Acceptance: drill executed and documented; backup runs unattended on a timer; restore verified to serve a known-good org.

## 3. B — Security headers
Go middleware on the static+API handler: `Content-Security-Policy` (self + LiveKit ws origins + inline styles already required by the app — audited before locking), `Strict-Transport-Security` (only when TLS/proxied), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`. Tests: header assertions for anonymous and authed requests; verify no functional regression across the browser suite (CSP breaks are caught there).

## 4. C — Dependency scanning
`scripts/gauntlet.sh` gains a static gate: `govulncheck ./...` and `pnpm audit --audit-level high` (both open-source, local). Fail the gate on HIGH/CRITICAL with a documented ignore list (with reasons) for unfixable advisories. Zero runtime dependencies added.

## 5. D — Alerting hooks (no new infrastructure)
- Add `tilework_db_wal_bytes` and `tilework_db_file_bytes` metrics (cheap stat calls on the metrics tick) — disk-exhaustion early warning.
- `deploy/alerts.md`: sample Prometheus rules (disk > 80%, readyz down, reconcile errors > 0, backup age > 26 h) for operators who already run a scraper; nothing is required to run Tilework.

## 6. E — Runbook + F — RTO/RPO
- `docs/runbook.md`: alert triage, backup failure, restore procedure (the drilled one), release/rollback (previous image tag + pre-upgrade backup), LiveKit outage behavior, SMTP outage behavior, suspension incident flow (Phase 9), maintenance window.
- Targets (proposed, to be verified by the drill): **RPO 24 h** with daily cron (≤ 1 h if hourly is chosen), **RTO ≤ 30 min** for host-level restore (image pull + volume restore + smoke), **RTO ≤ 5 min** for crash restart (no restore). Clearly labeled proposed-until-drilled.

## 7. Constraints honored
No microservices, no new runtime dependencies, no paid services, no destructive DB ops, additive-only; Phases 1–9 untouched except the header middleware and two metrics.

## 8. Testing strategy
Existing: unit/integration/browser suites, loadgen, resilience scenario. Added by this phase: header tests, scanner gates in CI, **backup/restore drill** (manual-once, documented), optional soak (multi-hour loadgen) and deployment smoke (`TILEWORK_EXTERNAL_URL` against the production compose) — the latter run only if the environment permits; never claimed without execution.

## 9. Acceptance criteria (measurable)
1. Security: headers present on all responses; scanners green (or documented ignores); no high advisories.
2. Durability: automated backups with retention; **restore drill executed and timed**.
3. Recovery: RTO/RPO stated with proposed-vs-verified labels.
4. Deployment: reproducible image build; config validation green in production mode; graceful shutdown verified.
5. Monitoring: WAL/disk metrics exported; sample alerts documented.
6. Regression: all 8 Go packages + full browser sweep + 5× stability on the new header/backup scenarios' suites remain green.
7. Operations: runbook reviewed and complete.

## 10. Stages, risks, rollback
Stages: headers (+tests) → scanners → backup script + drill → metrics + alerts doc → runbook → full verification → Gemini rounds → report. Risks: CSP breaking the SPA (mitigated by auditing inline styles first + full browser suite); drill environment availability (if no host is available, the drill is honestly reported as not executed). Rollback: all changes are additive (middleware flag-off, script removal, docs); no schema impact.

## Essential vs optional
ESSENTIAL: A–F above. OPTIONAL: TURN-TLS guide, bundle-size budget, soak test, uptime probing from outside.
