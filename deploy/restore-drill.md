# Restore drill

The executable proof lives in `e2e/restore-drill.mjs` — run `node e2e/restore-drill.mjs`
from a checkout. It creates an organization in a scratch database, takes an online
backup with `tilework -backup` (VACUUM INTO), boots the binary against the restored
file, and verifies over HTTP that the organization, join-info and session data survived.
Recorded executions: 2026-11-20 PASS (270336 bytes, restore+boot 1064 ms) and
(270336 bytes, 1197 ms).

## Manual volume restore (production)

1. Stop the app: `docker compose stop tilework` (from `deploy/`).
2. Copy the backup into place, keeping the bad file:
   ```sh
   docker compose cp tilework:/data/tilework.db /var/backups/tilework/bad-$(date +%s).db
   docker compose cp /var/backups/tilework/<backup>.db tilework:/data/tilework.db
   ```
3. Start and verify: `docker compose start tilework` then `curl -f http://127.0.0.1:8080/readyz`
   (inside the network) and the join-info of a known organization.

The drill exists so this page never rots: run it after any storage or migration change.
