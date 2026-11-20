# Phase 10 Final Report — Production Hardening & Launch

Baseline: main @ ba36ddf (Phases 1–9 shipped). Working tree uncommitted — push pending explicit authorization.

## 1. Executive summary
Six essential hardening items, all delivered with executed evidence: completed security-header set (strict CSP **without** unsafe-eval — Pixi now runs its official no-eval path), dependency-scan gates in the gauntlet, backup automation with an **executed restore drill**, DB/WAL size metrics, an ops runbook with proposed-vs-verified RTO/RPO, and sample alerts. Zero migrations, zero runtime dependencies, no infrastructure changes. Gemini rounds 1–2 executed; final verdict **ship with documented minor issues** — the one open item (gauntlet gate placement) was fixed and re-verified afterwards.

## 2. Delivered (audit → spec: docs/phase-10-{audit,spec}.md)
- **Security headers** (`httpapi/server.go` + `headers_test.go`): CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; font-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri/form-action 'self'; object-src 'none'`), `X-Frame-Options: DENY`, HSTS (production only), on top of the existing nosniff/Referrer/Permissions headers. The test pins the restricted `connect-src` and rejects wildcards.
- **Pixi no-eval** (`web/src/main.tsx`): `import "pixi.js/unsafe-eval"` at the entry point — discovered the hard way: with strict CSP the office failed to boot with `Current environment does not allow unsafe-eval`; the official polyfill module fixed it and the strict policy stayed.
- **Dependency gates** (`scripts/gauntlet.sh`): `dep-govulncheck` and `dep-pnpm-audit` run with the static gates in every mode; honest NOT-EXECUTED messages (tool absent / `OFFLINE=1`).
- **Backup automation** (`deploy/backup.sh`): compose-file-correct invocation, optional `--env-file`, retention (14 d default), size sanity check, POSIX trap cleaning container-side leftovers.
- **Restore drill** (`e2e/restore-drill.mjs`, `deploy/restore-drill.md`): executed **three times**, all PASS — org created online → `VACUUM INTO` backup (270 336 bytes) → binary booted on the restored file → org, join-info and session data verified over HTTP; restore+boot **1 064–1 312 ms**; runs from any cwd.
- **Metrics** (`httpapi/metrics.go`): `tilework_db_file_bytes` / `tilework_db_wal_bytes` gauges (two `os.Stat` per scrape) + `deploy/alerts.md` sample rules (down, disk, WAL-stuck via `delta()`, revoke errors, backup freshness).
- **Runbook** (`docs/runbook.md`): targets table (RPO 24 h proposed / RTO crash ≤5 min by design / RTO restore ≤30 min, DB part drilled at ~1.1 s), incidents (app, backup failure, restore, bad deploy, LiveKit, SMTP — best-effort, no retry queue), release + rollback, security handling.

## 3. Test evidence (executed)
`go vet` clean · **8/8 Go packages** · tsc/lint-web/vite-build clean · `-race` NOT EXECUTED (no cgo) · gauntlet dep-gates PASS (static run) — other gauntlet gates fail on this Windows host for environment reasons only (pnpm/gofmt PATH, cgo, `\` vs `/` path separators in the site checker), unchanged from before Phase 10 · Browser under the strict CSP: auth 10/10, a11y 17/17, onboarding 12/12, admin 16/16, invitations 5/5, join-requests 14/14, room-permissions 12/12, presence-directory 8/8, platform-ops 14/14 · restore drill ×3 PASS. LiveKit-dependent suites NOT EXECUTED (no SFU binary). No production deployment was performed or is claimed.

## 4. Gemini (two rounds, honest)
- **R1** (fix first: 4 majors, 5 minors): leftover `connect-src *` from my own debugging (caught by the reviewer, not my bisect — a lesson in why independent review matters), backup.sh cron-path failure, drill cwd crash, gauntlet gate placement; minors incl. font-src, trap, polyfill placement, runbook SMTP wording, PromQL `increase()` on a gauge, missing drill doc. **All fixed.**
- **R2**: 9/10 resolved, verdict **ship with documented minor issues** — the gauntlet block had landed in the wrong branch; repaired afterwards into proper `gate dep-*` form, syntax-checked, and verified running (both dep gates PASS in a static run).

## 5. Known limitations
No HA (single process + SQLite — no availability claim made); RPO depends on operator cron; backup-freshness alerting needs the operator's own push; TURN-TLS behind strict NAT remains documented-unverified; gauntlet on Windows hosts has the environment gaps listed above (CI/Linux unaffected).

## 6. Rollback
All additive: revert the commit; the CSP can be emptied via one line if ever needed; no data model impact.

## 7. Release recommendation: **SHIP**
