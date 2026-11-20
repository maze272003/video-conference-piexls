# Phase 10 Audit — Production Hardening & Launch

Audit-only. Baseline: main @ ba36ddf (Phases 1–9 shipped). Everything below was verified in the repository; nothing was deployed or executed against production infrastructure.

## 1. Production infrastructure (verified)
- **Docker**: multi-stage `deploy/Dockerfile` — pnpm web build → CGO-free Go cross-compile → **distroless/nonroot** runtime, `/data` volume, `:8080`. Multi-arch without emulation. `restart: unless-stopped` everywhere; a compose `healthcheck` shells `tilework -healthcheck`.
- **Compose tiers**: `local` (dev LiveKit), production `docker-compose.yml` (tilework + LiveKit + Caddy + Redis), `bench`. Dokploy: no dedicated config — the production compose + Caddyfile serve any Docker host (`deploy/README.md` documents the Oracle/bootstrap path: firewall ports 80/443/7881/3478, swap, Docker install).
- **Proxy/TLS**: Caddy terminates TLS for `$APP_DOMAIN` and `$LIVEKIT_DOMAIN` (automatic ACME), zstd/gzip, and **blocks `/metrics` from the outside** (404) while allowing internal scraping.
- **Config/secrets**: `config.Load` refuses insecure production defaults (validated across Phases; OAuth requires `PUBLIC_URL`, LiveKit needs full key/secret ≥32 chars, fake-SFU fails closed, legacy env rejected). Secrets arrive via environment; no secrets in code or logs (invariant upheld across all phases).
- **DB durability**: SQLite WAL, single writer, `/data` volume; **online backups** via `tilework -backup` (`VACUUM INTO` — transactionally consistent while running), documented in the README with copy-off-host guidance.
- **Startup/shutdown**: SIGTERM → context cancel → **10 s graceful drain** (`main.go:73-104`); health endpoints `/healthz` (liveness) and `/readyz` (readiness) exist.
- **Verified capability, not claim**: TURN over TLS on 443 is explicitly NOT configured; the TURN relay path behind strict NAT is documented as unverified.

## 2. Security (verified, no open findings known)
- Auth: opaque sessions, SHA-256-stored tokens, rate-limited login/register, recovery codes; OAuth optional.
- Tenant isolation: 404-indistinguishable org scoping on every route (re-verified in Phases 5–9 reviews); platform admin list strictly separated from org roles; room permission engine deny-by-default; ws admission re-checked per connection; LiveKit tokens scoped/short-TTL + reconciler; fake-SFU production-refused (tested).
- Injection/input: parameterized SQL throughout; input caps on every ws message; request body limits.
- Gaps by evidence: **no security headers** (CSP/HSTS beyond Caddy's TLS, X-Frame-Options, etc.) — the SPA is served without them; **no automated dependency scanning** (govulncheck/pnpm audit not wired); metrics token is optional (unauthenticated `/metrics` is blocked at the proxy but open inside the network).

## 3. Reliability & DR (the real gaps)
- Backups: the tooling is excellent (online, consistent, one command) but **nothing automates or tests it** — no cron/sidecar, no retention, and **restore is undocumented and untested** ("a backup strategy is not complete until restoration has been tested").
- RTO/RPO: unmeasured and unstated. SQLite single-file + the documented deploy means RPO = backup cadence, RTO = container restart + file restore; neither has a target.
- Crash recovery: WAL + `restart: unless-stopped` covers process/host restarts (worlds rebuild, clients reconnect — verified by the resilience suite); LiveKit failure degrades to no-media (documented); SMTP outage is non-blocking (post-commit goroutines, outcome logged).
- Disk exhaustion: swap documented; **no disk monitoring** — WAL growth under sustained write load is the realistic risk.
- Migration rollback: migrations are additive-only by convention; no down-migrations, rollback = previous binary + pre-upgrade backup.

## 4. Performance (measured vs theoretical)
- Measured and recorded in `bench/results/` (world json 15 Hz, browser perf, dead-reckoning, media) with hardware/network documented — the project's honesty rules are followed. Load generator ships (`cmd/loadgen`).
- Theoretical only (not problems, watch items): single-process SQLite write ceiling; world goroutine per office (measured fine at bench scales); avatar population rendering (browser-perf results exist); frontend bundle size never audited.

## 5. Production readiness verdict
Tilework can today be deployed reproducibly (multi-arch image, validated config, TLS, health checks, graceful shutdown, online backup tooling) and has run its full behavioral suite against Docker Compose (`TILEWORK_EXTERNAL_URL` mode). What stands between here and "operate it for real organizations with confidence": **backup automation + tested restore, security headers, dependency scanning, disk/health alerting, an incident/runbook page, and stated RTO/RPO targets** — all small, all essential, none speculative.

## 6. Findings summary
| Area | Status |
| --- | --- |
| Image/proxy/TLS/config validation/graceful shutdown/health | Working, verified |
| Online backup TOOLING | Working |
| Backup automation/retention/**tested restore** | **Missing** |
| Security headers | **Missing** |
| Dependency vulnerability scanning | **Missing** |
| Disk/uptime alerting | **Missing** (counters exist; no alerts) |
| Ops runbook / incident procedure | **Missing** (README is good but deploy-focused) |
| RTO/RPO targets | **Unstated** |
| TURN-TLS / strict-NAT media | Documented unverified |
