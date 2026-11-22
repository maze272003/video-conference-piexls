-- Phase 1 media: area-scoped meeting recordings and room-scoped transcripts.
-- Recordings target one meeting-room area (its SFU room) and are finalized by the
-- egress poll; status "ended" marks a recording stopped by an area/access change.

CREATE TABLE recordings (
  id         INTEGER PRIMARY KEY,
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  office_id  INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  area_id    TEXT NOT NULL,
  sfu_room   TEXT NOT NULL,
  egress_id  TEXT NOT NULL DEFAULT '',
  started_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at INTEGER NOT NULL,
  ended_at   INTEGER NOT NULL DEFAULT 0,
  file_path  TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','failed','ended','deleted')),
  error      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX recordings_org_started ON recordings(org_id, started_at);
CREATE INDEX recordings_room ON recordings(office_id, area_id, started_at);
-- One running recording per room area: the DB, not a check-then-act handler, decides
-- (two moderators clicking at once, or a double-click inside the limiter burst).
CREATE UNIQUE INDEX recordings_one_running ON recordings(office_id, area_id) WHERE status='running';

-- Room-scoped transcript lines (roadmap §2.2; written by the transcript hook).
CREATE TABLE transcripts (
  id        INTEGER PRIMARY KEY,
  org_id    INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  office_id INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  area_id   TEXT NOT NULL,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text      TEXT NOT NULL,
  ts        INTEGER NOT NULL
);
CREATE INDEX transcripts_room_time ON transcripts(office_id, area_id, ts);
