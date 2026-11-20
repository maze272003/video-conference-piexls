# Tilework Operations Runbook

Audience: whoever runs a Tilework deployment. Companion to `deploy/README.md` (setup) and `docs/phase-10-audit.md` (why these procedures exist).

## Targets (proposed vs verified)

| Objective | Target | Status |
| --- | --- | --- |
| RPO (data loss window) | 24 h with daily `deploy/backup.sh` (≤ 1 h if run hourly) | **Proposed** — depends on your cron cadence |
| RTO — crash restart (no restore) | ≤ 5 min | **Verified** by design: `restart: unless-stopped` + `/healthz`; worlds rebuild, clients reconnect (resilience suite) |
| RTO — host-level restore | ≤ 30 min (image pull + backup copy + boot) | **Partially verified**: the database part was drilled at **~1.1 s** restore+boot (`e2e/restore-drill.mjs`, PASS); image pull/DNS is your infrastructure |
| Availability | single-host, best effort | Single process + SQLite: no HA claim is made |

## Daily operations
- **Backups**: `deploy/backup.sh` on cron (example in the script header). Verify: a `backup ok:` line and a non-trivial file size; the script refuses to prune when a backup looks wrong. Copy files off-host.
- **Health**: `/healthz` (liveness), `/readyz` (ready to serve). Scrape `/metrics` from inside the Docker network (Caddy blocks it externally).
- **Disk**: watch `tilework_db_file_bytes` and `tilework_db_wal_bytes`. WAL that grows monotonically between observations = long-lived write transactions; investigate before the disk fills. Sample alert rules: `docs/../deploy/alerts.md`.

## Incidents
- **App down**: `docker compose ps` → logs (`docker compose logs tilework`). Crash restart is automatic; if it crash-loops, roll back (below).
- **Backup failure**: check disk space first, then container health. Never delete old backups by hand to "fix" space — lower retention and archive off-host.
- **Restore**: stop the app, replace `/data/tilework.db` with a backup file (keep the bad file!), start. The drill (`e2e/restore-drill.mjs`) is the executable proof this works — run it after any major version change.
- **Bad deployment**: `docker compose down` → `docker tag`/pin the previous image → `up -d` → `/readyz`. With a pre-upgrade backup, full recovery = rollback + restore procedure. Migrations are additive-only; a previous binary against a newer schema is the documented fallback (unknown columns are ignored by SQLite reads of older code paths only if they were additive — when in doubt, restore the pre-upgrade backup instead).
- **LiveKit outage**: office, chat, presence keep working; media groups fail to connect (tokens still issue). Restart the `livekit` service; no app action needed.
- **SMTP outage**: invitations fall back to showing the link to the inviter. Join-request and decision emails are best-effort with **no retry queue** — failures are logged and the notification is dropped; re-trigger delivery by re-sending the invitation or re-running the decision action.
- **Abusive organization**: Phase 9 console → suspend (reason required, members evicted, everything fails closed) → reactivate when resolved. Everything is in the platform audit tail.

## Release procedure
1. Gates green locally (`scripts/gauntlet.sh`) — including the dependency-scan gate (govulncheck / pnpm audit when the tools and network are available; the gate reports NOT EXECUTED honestly otherwise).
2. Build and push the multi-arch image with a new tag; update the compose tag.
3. Take a pre-upgrade backup (`deploy/backup.sh` once, out of schedule).
4. `docker compose up -d` → `/readyz` → smoke (`TILEWORK_EXTERNAL_URL=… node e2e/run.mjs auth` from a workstation).
5. On any doubt: rollback procedure above. Record the release in your own changelog; the platform audit tail records operational actions.

## Security incident handling
- Rotate `LIVEKIT_API_SECRET`, `TILEWORK_ADMIN_TOKEN`, `TILEWORK_PLATFORM_ADMINS` membership and OAuth secrets via environment; restart.
- Sessions can be invalidated by rotating the token hashes (`sessions` table) — destructive, do it deliberately.
- Audit trail: `audit_log` is append-only through the app; export a copy before any investigation touching the DB directly.
