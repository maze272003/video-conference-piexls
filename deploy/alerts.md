# Sample alert rules for a Prometheus scraper inside the Docker network

Copy into your existing Prometheus; Tilework runs fine without any scraper.

~~~yaml
groups:
  - name: tilework
    rules:
      - alert: TileworkDown
        expr: up{job="tilework"} == 0 or probe_success{job="tilework-readyz"} == 0
        for: 2m
        annotations:
          summary: "Tilework is not answering /healthz or /readyz"
      - alert: TileworkDiskGrowing
        expr: tilework_db_file_bytes + tilework_db_wal_bytes > 80 * 1024 * 1024 * 1024 / 10
        for: 30m
        annotations:
          summary: "Database + WAL above ~8 GB-equivalent threshold; check disk and long transactions"
      - alert: TileworkWALStuck
        expr: delta(tilework_db_wal_bytes[2h]) > 512 * 1024 * 1024
        annotations:
          summary: "WAL grew >512 MB in 2h — a write transaction may be stuck; investigate before the disk fills"
      - alert: TileworkMediaReconcileErrors
        expr: increase(tilework_media_revoke_errors_total[15m]) > 10
        annotations:
          summary: "Media revocation is failing; check LiveKit connectivity"
      - alert: TileworkBackupStale
        expr: time() - tilework_backup_last_success_timestamp_seconds > 26 * 3600
        annotations:
          summary: "No successful backup in 26h — check deploy/backup.sh cron"
~~~

Notes: metric names for media counters follow the existing `/metrics` output (`tilework_*
`); the backup-freshness metric requires a `touch`-file exporter or pushing the timestamp
from `backup.sh` into your monitoring — the script prints a machine-readable `backup ok`
line to make that trivial. Thresholds are starting points, not gospel.
