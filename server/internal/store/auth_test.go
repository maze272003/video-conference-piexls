package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"
)

// pre007 is the schema of migrations 001..006, verbatim, so the upgrade path of 007
// (accounts) can be tested against a database in the old single-office format.
const pre007 = `
CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
CREATE TABLE offices (
  id         INTEGER PRIMARY KEY,
  slug       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  map_json   TEXT NOT NULL,
  map_rev    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE users (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  avatar_json TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE TABLE memberships (
  office_id INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role      TEXT NOT NULL CHECK (role IN ('admin','member')),
  last_x    REAL,
  last_y    REAL,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (office_id, user_id)
);
CREATE TABLE sessions (
  token_hash BLOB PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  office_id  INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expires ON sessions(expires_at);
CREATE TABLE invites (
  id         INTEGER PRIMARY KEY,
  office_id  INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  token_hash BLOB NOT NULL UNIQUE,
  role       TEXT NOT NULL CHECK (role IN ('admin','member')),
  max_uses   INTEGER NOT NULL DEFAULT 1,
  uses       INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  revoked    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE chat_messages (
  id         INTEGER PRIMARY KEY,
  office_id  INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX chat_office_id ON chat_messages(office_id, id);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY,
  office_id   INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action      TEXT NOT NULL,
  target_id   INTEGER,
  target_name TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
CREATE INDEX audit_office_id ON audit_log(office_id, id);
CREATE TABLE whiteboards (
  office_id  INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  board_key  TEXT NOT NULL,
  data       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (office_id, board_key)
);
`

// TestAccountsMigrationUpgradesAnExistingDatabase builds a pre-accounts database with live
// data, runs store.Open (which applies migration 007) and verifies nothing is lost.
func TestAccountsMigrationUpgradesAnExistingDatabase(t *testing.T) {
	path := filepath.Join(t.TempDir(), "old.db")
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=foreign_keys(1)")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(pre007); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	seed := []string{
		`INSERT INTO schema_migrations(version, applied_at) VALUES (1,?),(2,?),(3,?),(4,?),(5,?),(6,?)`,
		`INSERT INTO offices(id,slug,name,map_json,created_at) VALUES (7,'default','Old Office','{}',?)`,
		`INSERT INTO users(id,name,avatar_json,created_at) VALUES (11,'Ana','{"sk":1}',?)`,
		`INSERT INTO memberships(office_id,user_id,role,last_x,last_y,joined_at) VALUES (7,11,'admin',10.5,20.25,?)`,
		`INSERT INTO sessions(token_hash,user_id,office_id,created_at,expires_at) VALUES (? ,11,7,?,?)`,
		`INSERT INTO invites(id,office_id,token_hash,role,max_uses,uses,expires_at,created_at) VALUES (1,7,?,'member',3,1,?,?)`,
	}
	steps := [][]any{nil, {now}, {now}, {now}, append([]any{hashToken("legacy-token")}, now, now+3600), append([]any{hashToken("")}, now+99, now)}
	for i, q := range seed {
		args := steps[i]
		if args == nil {
			args = []any{now, now, now, now, now, now}
		}
		if _, err := db.Exec(q, args...); err != nil {
			db.Close()
			t.Fatalf("seed %d: %v", i, err)
		}
	}
	db.Close()

	s, err := Open(path) // applies migration 007 on top of the old database
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ctx := context.Background()

	// the pre-existing session still resolves, with its office, role and saved position
	se, err := s.LookupSession(ctx, "legacy-token")
	if err != nil {
		t.Fatalf("legacy session: %v", err)
	}
	if se.UserID != 11 || se.OfficeID == nil || *se.OfficeID != 7 || se.Role != "admin" {
		t.Fatalf("legacy session content: %+v", se)
	}
	if se.LastX == nil || *se.LastX != 10.5 || se.LastY == nil || *se.LastY != 20.25 {
		t.Fatalf("legacy position: %+v", se)
	}

	// the old invite still works
	inv, err := s.ConsumeInvite(ctx, "\x01\x02")
	if err != nil || inv.OfficeID != 7 || inv.Role != "member" {
		t.Fatalf("legacy invite: %v %v", inv, err)
	}

	// accounts can be created and hold sessions without any office
	uid, _, err := s.CreateAccount(ctx, "fresh@example.com", "longenough1", "Fresh", []byte(`{"sk":2}`))
	if err != nil {
		t.Fatal(err)
	}
	tok, err := s.CreateAccountSession(ctx, uid, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	se2, err := s.LookupSession(ctx, tok)
	if err != nil || se2.OfficeID != nil || se2.Role != "" {
		t.Fatalf("office-less session: %+v %v", se2, err)
	}

	// an account can join the migrated office, and the admin keeps admin
	if role, err := s.EnsureMember(ctx, 7, uid, ""); err != nil || role != "member" {
		t.Fatalf("ensure member: %s %v", role, err)
	}
	if role, err := s.EnsureMember(ctx, 7, 11, ""); err != nil || role != "admin" {
		t.Fatalf("legacy admin must keep the role: %s %v", role, err)
	}
}
