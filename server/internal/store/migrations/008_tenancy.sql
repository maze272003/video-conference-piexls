-- Tenancy: organizations become the tenant root; offices become workspaces. Everything here
-- is additive or a data-preserving backfill: existing users, offices, memberships, sessions,
-- invites, chat and audit rows keep working. The earliest admin of a migrated office becomes
-- the organization owner; other admins stay admins; members stay members.

CREATE TABLE organizations (
  id                  INTEGER PRIMARY KEY,
  slug                TEXT NOT NULL UNIQUE,
  name                TEXT NOT NULL,
  description         TEXT NOT NULL DEFAULT '',
  logo_spec           TEXT NOT NULL DEFAULT '',
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','archived')),
  allow_join_requests INTEGER NOT NULL DEFAULT 0,
  onboarding_done     INTEGER NOT NULL DEFAULT 0,
  created_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at          INTEGER NOT NULL
);

CREATE TABLE organization_members (
  org_id    INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role      TEXT NOT NULL CHECK (role IN ('owner','admin','member','guest')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX organization_members_user ON organization_members(user_id);

CREATE TABLE departments (
  id         INTEGER PRIMARY KEY,
  org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  slug       TEXT NOT NULL,
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, slug)
);

CREATE TABLE department_members (
  dept_id   INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role      TEXT NOT NULL CHECK (role IN ('admin','member')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (dept_id, user_id)
);

CREATE TABLE teams (
  id                  INTEGER PRIMARY KEY,
  org_id              INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  department_id       INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  slug                TEXT NOT NULL,
  name                TEXT NOT NULL,
  description         TEXT NOT NULL DEFAULT '',
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  allow_join_requests INTEGER NOT NULL DEFAULT 0,
  created_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at          INTEGER NOT NULL,
  UNIQUE (org_id, slug)
);

CREATE TABLE team_members (
  team_id   INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role      TEXT NOT NULL CHECK (role IN ('owner','admin','member')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user ON team_members(user_id);

-- The first office becomes the default organization of the installation; every existing
-- office joins it as a workspace.
INSERT INTO organizations (slug, name, description, status, created_at)
SELECT slug, name, '', 'active', strftime('%s','now')
FROM offices WHERE id = (SELECT MIN(id) FROM offices);

-- Memberships migrate one row per USER (a user in several offices gets a single org
-- membership): the earliest admin of the whole installation becomes owner, every other admin
-- becomes admin, everyone else member.
INSERT INTO organization_members (org_id, user_id, role, joined_at)
SELECT o.org, g.user_id,
       CASE
         WHEN g.user_id = (SELECT m3.user_id FROM memberships m3 WHERE m3.role = 'admin'
                           ORDER BY m3.joined_at, m3.user_id LIMIT 1) THEN 'owner'
         WHEN EXISTS (SELECT 1 FROM memberships m4 WHERE m4.user_id = g.user_id AND m4.role = 'admin') THEN 'admin'
         ELSE 'member'
       END,
       g.first_join
FROM (SELECT user_id, MIN(joined_at) AS first_join FROM memberships GROUP BY user_id) g
CROSS JOIN (SELECT MIN(id) AS org FROM organizations) o;

ALTER TABLE offices ADD COLUMN org_id INTEGER REFERENCES organizations(id);
UPDATE offices SET org_id = (SELECT MIN(id) FROM organizations) WHERE org_id IS NULL;
ALTER TABLE offices ADD COLUMN team_id INTEGER REFERENCES teams(id);
ALTER TABLE offices ADD COLUMN access TEXT NOT NULL DEFAULT 'team' CHECK (access IN ('team','org'));
ALTER TABLE offices ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
-- Workspace slugs are unique per (org, team). offices.slug stays globally unique (a legacy
-- constraint of the 001 schema that SQLite cannot drop without rebuilding every referencing
-- table), so it is kept as an internal globally-unique alias and ws_slug is the route slug
-- users see. Workspaces resolve by ws_slug; the store keeps both in sync.
ALTER TABLE offices ADD COLUMN ws_slug TEXT;
UPDATE offices SET ws_slug = slug;
CREATE UNIQUE INDEX offices_ws_slug ON offices(org_id, COALESCE(team_id, 0), ws_slug);
CREATE INDEX offices_org ON offices(org_id);

-- Saved positions move out of memberships (they are per workspace, not per organization).
CREATE TABLE workspace_positions (
  office_id INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  x         REAL,
  y         REAL,
  PRIMARY KEY (office_id, user_id)
);
INSERT INTO workspace_positions (office_id, user_id, x, y)
SELECT office_id, user_id, last_x, last_y FROM memberships WHERE last_x IS NOT NULL;

-- Sessions gain the active organization (existing sessions join the default org).
ALTER TABLE sessions ADD COLUMN org_id INTEGER REFERENCES organizations(id);
UPDATE sessions SET org_id = (SELECT MIN(id) FROM organizations);

-- Audit rows gain organization scope; office becomes optional (org actions have no office),
-- which SQLite cannot express with ALTER, so the table is rebuilt and copied in full.
CREATE TABLE audit_log_new (
  id          INTEGER PRIMARY KEY,
  office_id   INTEGER REFERENCES offices(id) ON DELETE CASCADE,
  org_id      INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT NOT NULL,
  target_id   INTEGER,
  target_name TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
INSERT INTO audit_log_new (id, office_id, org_id, actor_id, action, target_id, target_name, detail, created_at)
SELECT id, office_id, NULL, actor_id, action, target_id, target_name, detail, created_at FROM audit_log;
DROP TABLE audit_log;
ALTER TABLE audit_log_new RENAME TO audit_log;
-- existing rows all belong to the default organization (the only one this migration creates)
UPDATE audit_log SET org_id = (SELECT MIN(id) FROM organizations) WHERE office_id IS NOT NULL;
CREATE INDEX audit_office_id ON audit_log(office_id, id);
CREATE INDEX audit_org_id ON audit_log(org_id, id);

CREATE TABLE org_invitations (
  id           INTEGER PRIMARY KEY,
  token_hash   BLOB NOT NULL UNIQUE,
  org_id       INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id      INTEGER REFERENCES teams(id) ON DELETE CASCADE,
  invited_email TEXT,
  invited_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  role         TEXT NOT NULL CHECK (role IN ('admin','member','guest','owner')),
  type         TEXT NOT NULL CHECK (type IN ('org','team','org_team')),
  max_uses     INTEGER NOT NULL DEFAULT 1,
  uses         INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  message      TEXT NOT NULL DEFAULT '',
  expires_at   INTEGER NOT NULL,
  accepted_at  INTEGER,
  accepted_by  INTEGER,
  revoked_at   INTEGER,
  email_sent   INTEGER NOT NULL DEFAULT 0,
  email_error  TEXT NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL
);
CREATE INDEX org_invitations_org ON org_invitations(org_id, status, id);

CREATE TABLE join_requests (
  id             INTEGER PRIMARY KEY,
  org_id         INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id        INTEGER REFERENCES teams(id) ON DELETE CASCADE,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requested_role TEXT NOT NULL DEFAULT 'member' CHECK (requested_role IN ('member','guest')),
  message        TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled','expired')),
  reviewed_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at    INTEGER,
  review_message TEXT NOT NULL DEFAULT '',
  created_at     INTEGER NOT NULL
);
CREATE INDEX join_requests_review ON join_requests(org_id, status, id);
CREATE INDEX join_requests_user ON join_requests(user_id);

CREATE TABLE notifications (
  id         INTEGER PRIMARY KEY,
  org_id     INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  payload    TEXT NOT NULL DEFAULT '',
  read_at    INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX notifications_user ON notifications(user_id, id);
