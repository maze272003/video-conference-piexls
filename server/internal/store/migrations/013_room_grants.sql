-- Phase 6: centralized room permissions. Additive only.
--
-- One grant row per (workspace office, map area, user). Legacy map-JSON access lists keep
-- working: the engine resolves them as member grants at read time, so existing rooms behave
-- identically without a data migration. Grant mutations bump offices.map_rev so live worlds
-- reload through the existing mechanism.

CREATE TABLE room_grants (
  id         INTEGER PRIMARY KEY,
  office_id  INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  area_id    TEXT NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('owner','moderator','member','guest')),
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (office_id, area_id, user_id)
);
CREATE INDEX room_grants_lookup ON room_grants(office_id, area_id);
