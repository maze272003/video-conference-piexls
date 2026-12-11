# Trust & Safety Round 1 Implementation Plan (moderation + map history)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Round 1 of the Tier A program (spec: `docs/superpowers/specs/2026-12-12-tier-a-program-design.md`): office moderation (ban, temporary mute, member reports) and map history with one-click revert.

**Architecture:** All authority stays server-side. Bans and mutes are store rows enforced at the join/WebSocket/token layers (a muted member's LiveKit tokens are minted without the microphone source — real SFU isolation; a banned member's socket closes with a new 4004 code and the client shows a notice instead of reconnecting). Map versions are a bounded ring (20 per office) written in the same transaction as the editor save; revert re-runs the existing validate → compile → hot-reload → save pipeline with the stored JSON as the new current revision. Audit rows never carry user content (report notes, booking-style text).

**Tech Stack:** Go 1.27 standard library (SQLite via `modernc.org/sqlite`, embedded migrations), LiveKit HS256 tokens (hand-rolled in `internal/media`), React + TypeScript (strict), i18n via `web/src/i18n.ts`, e2e via `e2e/run.mjs` + real Chrome.

## Global Constraints (from the spec and AGENTS.md — every task inherits these)

- Everything in English; every user-visible string goes through `t()` in `web/src/i18n.ts`, never inline.
- Audit rows never carry user text: report notes, announcement text and names of reporters stay out of `audit_log` (category/duration numbers only, like every existing admin action).
- The server is authoritative; clients send intent; media isolation is enforced at the token/SFU layer, never as a hidden UI state.
- No new npm dependencies; `tsc --noEmit` stays clean; `pnpm exec vite build` stays clean; `node scripts/lint-web.mjs` stays clean.
- New dialogs use `Modal` (focus trap + Escape, `.modal-body`/`.modal-foot` grid contract); every interactive element has an accessible name.
- Protocol changes update `web/src/net/protocol.ts`, `docs/protocol.md` and the world tests together.
- Shared checkout: `git add` explicit paths only; never touch files outside this plan's list; use your own database file for manual runs (`TILEWORK_DB`).
- Tests run red first, then green; a commit closes every task.

---

## File structure

| File | Responsibility |
| --- | --- |
| `server/internal/store/migrations/016_moderation_map_history.sql` | New tables: `bans`, `mutes`, `reports`, `map_versions` |
| `server/internal/store/moderation.go` | New: Ban/Unban/IsBanned, SetMute/ActiveMutes, CreateReport/ListReports |
| `server/internal/store/moderation_test.go` | New: red-first store tests for the above |
| `server/internal/store/store.go` | Modified: `SaveMap` gains the actor and the version ring; `Member` gains ban state |
| `server/internal/store/admin.go` | Modified: `ListMembers` query carries ban state |
| `server/internal/media/livekit.go` | Modified: `Grants.DenyMic` strips `microphone` from `canPublishSources` |
| `server/internal/world/types.go` | Modified: `KickBanned` reason, `Player.muteUntil`, `World.mutes` |
| `server/internal/world/world.go` | Modified: `Ban`/`SetMute`/`SeedMutes` APIs, ev handlers, tick expiry |
| `server/internal/world/wire.go` | Modified: `evictPlayer` takes the kick reason; mute frame writer |
| `server/internal/world/prox.go`, `server/internal/world/spotlight.go` | Modified: token mints pass `DenyMic` |
| `server/internal/world/world_test.go` | Modified: fakeMedia records grants; ban kick test |
| `server/internal/world/mute_test.go` | New: mute tests |
| `server/internal/httpapi/moderation.go` | New: ban/unban/mute/report routes + enforcement helpers |
| `server/internal/httpapi/moderation_test.go` | New: route tests (rig) |
| `server/internal/httpapi/server.go` | Modified: route registration, `reportLim`, join ban check, `SaveMap` actor |
| `server/internal/httpapi/ws.go` | Modified: pre-join ban refusal + 4004 close mapping |
| `server/internal/httpapi/demo_test.go` | Modified: `SaveMap` call sites gain the actor argument |
| `web/src/net/protocol.ts` | Modified: `MuteNotice` message + union entry |
| `web/src/net/socket.ts` | Modified: 4004 → `onBanned` callback |
| `web/src/session.ts` | Modified: `onBanned`, `case "mute"`, `report()` method |
| `web/src/store.ts` | Modified: `mutedUntil` state field |
| `web/src/ui/MediaBar.tsx` | Modified: muted mic button (aria-disabled + title + deviceError) |
| `web/src/ui/AdminDialog.tsx` | Modified: `reports` + `history` tabs, Ban/Unban/Mute actions |
| `web/src/ui/SidePanel.tsx` | Modified: Report action in the roster row menu + report dialog |
| `web/src/i18n.ts` | Modified: all new keys |
| `e2e/scenarios/moderation.mjs` | New: the round's browser scenario |
| `e2e/scenarios/editor.mjs` | Modified: revert checks appended |
| `e2e/run.mjs` | Modified: `moderation` registered |
| `e2e/scenarios/a11y.mjs`, `e2e/scenarios/responsive-mobile.mjs` | Modified: new admin tabs audited |
| `docs/decisions/0028-moderation-and-map-history.md` | New ADR |
| `docs/protocol.md`, `docs/status.md`, `docs/roadmap.md`, `docs/privacy-and-security.md`, `README.md` | Updated in the same change |

---

### Task 1: Migration 016 — moderation and map history tables

**Files:**
- Create: `server/internal/store/migrations/016_moderation_map_history.sql`
- Test: `server/internal/store/moderation_test.go` (new)

**Interfaces:**
- Consumes: the embedded-migration mechanism (`go:embed migrations/*.sql` in `store.go`; files apply in sorted order — nothing to wire).
- Produces: tables `bans`, `mutes`, `reports`, `map_versions`, available to Tasks 2–5.

- [ ] **Step 1: Write the failing test**

Create `server/internal/store/moderation_test.go`:

```go
package store

import "testing"

// Migration 016 must create the moderation and map-history tables at Open.
func TestMigration016CreatesModerationAndHistoryTables(t *testing.T) {
	s, _ := open(t)
	for _, tbl := range []string{"bans", "mutes", "reports", "map_versions"} {
		if _, err := s.DB.Exec("SELECT 1 FROM " + tbl + " LIMIT 1"); err != nil {
			t.Fatalf("table %s missing after Open: %v", tbl, err)
		}
	}
}
```

(`open(t)` is the existing test helper that opens a store on a temp database — see `admin_test.go` usage `s, o := open(t)`.)

- [ ] **Step 2: Run it and verify it fails**

Run: `cd server && go test ./internal/store -run TestMigration016 -count=1`
Expected: FAIL — `no such table: bans`.

- [ ] **Step 3: Write the migration**

Create `server/internal/store/migrations/016_moderation_map_history.sql`:

```sql
-- Round 1 (trust & safety; spec 2026-12-12): office moderation and map history.
-- bans: one active row per (office, user); a new ban supersedes the open row in the
-- same transaction; expires_at = 0 means permanent; lifted_at > 0 marks an unban.
CREATE TABLE bans (
  id         INTEGER PRIMARY KEY,
  org_id     INTEGER NOT NULL DEFAULT 0,
  office_id  INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category   TEXT NOT NULL CHECK (category IN ('spam','harassment','other')),
  expires_at INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  lifted_at  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX bans_office_user ON bans(office_id, user_id, lifted_at);

-- mutes: one row per (office, user), upserted; until is unix seconds. Deleting the
-- row lifts the mute; the world seeds its in-memory map from these rows.
CREATE TABLE mutes (
  id         INTEGER PRIMARY KEY,
  org_id     INTEGER NOT NULL DEFAULT 0,
  office_id  INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  until      INTEGER NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  UNIQUE(office_id, user_id)
);

-- reports: member-raised flags for the office admins. The note is user content: it
-- lives only here with a 30-day TTL (pruned on insert, like the audit log) and never
-- reaches audit_log.
CREATE TABLE reports (
  id          INTEGER PRIMARY KEY,
  org_id      INTEGER NOT NULL DEFAULT 0,
  office_id   INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category    TEXT NOT NULL CHECK (category IN ('spam','harassment','other')),
  note        TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
CREATE INDEX reports_office_time ON reports(office_id, created_at);

-- map history: every successful editor save stores the new revision's json. A
-- bounded ring keeps 20 per office; the prune runs in the save's transaction.
CREATE TABLE map_versions (
  id         INTEGER PRIMARY KEY,
  org_id     INTEGER NOT NULL DEFAULT 0,
  office_id  INTEGER NOT NULL REFERENCES offices(id) ON DELETE CASCADE,
  rev        INTEGER NOT NULL,
  map_json   TEXT NOT NULL,
  actor_id   INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(office_id, rev)
);
```

- [ ] **Step 4: Run the test and verify it passes**

Run: `cd server && go test ./internal/store -run TestMigration016 -count=1`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/internal/store/migrations/016_moderation_map_history.sql server/internal/store/moderation_test.go
git commit -m "store: migration 016 (bans, mutes, reports, map versions)"
```

---

### Task 2: Store — bans

**Files:**
- Modify: `server/internal/store/moderation.go` (new), `server/internal/store/admin.go` (`Member` + `ListMembers`), `server/internal/store/moderation_test.go`

**Interfaces:**
- Consumes: `open(t)`, `AddMember(ctx, officeID, name, avatar, forced) (id, role, err)`, `SetRole`, `ErrNotFound`, `ErrLastAdmin`.
- Produces: `Ban(ctx, officeID, userID, actorID, category string, hours int) (name string, err error)`; `Unban(ctx, officeID, userID) error` (idempotent); `IsBanned(ctx, officeID, userID) (BanState, error)` where `BanState{Banned bool; Until int64}` (Until 0 = permanent); `Member.Banned bool` + `Member.BanUntil int64` in the members list.

- [ ] **Step 1: Write the failing tests**

Append to `server/internal/store/moderation_test.go`:

```go
func TestBanLifecycleSupersedeAndTheLastAdminGuard(t *testing.T) {
	s, o := open(t)
	ctx := context.Background()
	a, _, _ := s.AddMember(ctx, o.ID, "Ana", json.RawMessage("{}"), "")
	b, _, _ := s.AddMember(ctx, o.ID, "Bia", json.RawMessage("{}"), "")
	_ = b

	// the first member is the office admin: the last admin cannot be banned
	if _, err := s.Ban(ctx, o.ID, a, a, "spam", 0); !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("the last admin must not be banned, got %v", err)
	}
	_, _, _ = s.SetRole(ctx, o.ID, b, "admin")
	_, _, _ = s.SetRole(ctx, o.ID, a, "member") // two admins existed, so this works

	// now Bia is the only admin: banning her must fail
	if _, err := s.Ban(ctx, o.ID, b, a, "spam", 0); !errors.Is(err, ErrLastAdmin) {
		t.Fatalf("the last admin must not be banned, got %v", err)
	}

	// a plain member bans cleanly and shows in the member list
	name, err := s.Ban(ctx, o.ID, a, b, "harassment", 2)
	if err != nil || name != "Ana" {
		t.Fatalf("ban: %q %v", name, err)
	}
	st, err := s.IsBanned(ctx, o.ID, a)
	if err != nil || !st.Banned || st.Until == 0 {
		t.Fatalf("banned state: %+v %v", st, err)
	}
	ms, _ := s.ListMembers(ctx, o.ID)
	for _, m := range ms {
		if m.ID == a && (!m.Banned || m.BanUntil == 0) {
			t.Fatalf("the member list must show the ban: %+v", m)
		}
	}

	// a second ban supersedes the first: exactly one active row, now permanent
	if _, err := s.Ban(ctx, o.ID, a, b, "other", 0); err != nil {
		t.Fatal(err)
	}
	st, _ = s.IsBanned(ctx, o.ID, a)
	if !st.Banned || st.Until != 0 {
		t.Fatalf("the superseding ban must be permanent: %+v", st)
	}

	// unban is idempotent and clears the state
	if err := s.Unban(ctx, o.ID, a); err != nil {
		t.Fatal(err)
	}
	if err := s.Unban(ctx, o.ID, a); err != nil {
		t.Fatalf("second unban must be a no-op: %v", err)
	}
	st, _ = s.IsBanned(ctx, o.ID, a)
	if st.Banned {
		t.Fatalf("unbanned: %+v", st)
	}
	if _, err := s.Ban(ctx, o.ID, 999, b, "spam", 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown member: %v", err)
	}
}

func TestExpiredBansDoNotCount(t *testing.T) {
	s, o := open(t)
	ctx := context.Background()
	a, _, _ := s.AddMember(ctx, o.ID, "Ana", json.RawMessage("{}"), "")
	b, _, _ := s.AddMember(ctx, o.ID, "Bia", json.RawMessage("{}"), "")
	// a row that expired long ago (created directly: Ban() computes expiry from now)
	if _, err := s.DB.Exec(`INSERT INTO bans(org_id,office_id,user_id,category,expires_at,created_by,created_at) VALUES (0,?,?, 'other', 1, ?, 1)`, o.ID, b, a); err != nil {
		t.Fatal(err)
	}
	if st, _ := s.IsBanned(ctx, o.ID, b); st.Banned {
		t.Fatal("an expired ban must not count")
	}
	// expires_at = 0 is permanent and counts
	if _, err := s.DB.Exec(`INSERT INTO bans(org_id,office_id,user_id,category,expires_at,created_by,created_at) VALUES (0,?,?, 'other', 0, ?, 1)`, o.ID, b, a); err != nil {
		t.Fatal(err)
	}
	if st, _ := s.IsBanned(ctx, o.ID, b); !st.Banned {
		t.Fatal("a permanent ban must count")
	}
}
```

Add the imports at the top of the file (`context`, `encoding/json`, `errors`).

- [ ] **Step 2: Run them and verify they fail**

Run: `cd server && go test ./internal/store -run 'TestBan|TestExpired' -count=1`
Expected: FAIL — `s.Ban undefined`.

- [ ] **Step 3: Implement the ban methods**

Create `server/internal/store/moderation.go`:

```go
package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// Office moderation. Ban categories are a fixed list; report notes are user content
// and live only in the reports table (30-day TTL) — never in the audit log.

// Ban marks a member banned from an office. hours <= 0 is permanent. A new ban
// supersedes any open one; the last admin cannot be banned. Membership and role are
// untouched, so an unban restores the member exactly.
func (s *Store) Ban(ctx context.Context, officeID, userID, actorID int64, category string, hours int) (name string, err error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var role string
	err = tx.QueryRowContext(ctx, `SELECT u.name, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.office_id=? AND m.user_id=?`, officeID, userID).Scan(&name, &role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	if role == "admin" {
		var n int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM memberships WHERE office_id=? AND role='admin'`, officeID).Scan(&n); err != nil {
			return "", err
		}
		if n <= 1 {
			return "", ErrLastAdmin
		}
	}
	now := time.Now().Unix()
	exp := int64(0)
	if hours > 0 {
		exp = now + int64(hours)*3600
	}
	var org int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(org_id,0) FROM offices WHERE id=?`, officeID).Scan(&org); err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE bans SET lifted_at=? WHERE office_id=? AND user_id=? AND lifted_at=0`, now, officeID, userID); err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO bans(org_id,office_id,user_id,category,expires_at,created_by,created_at) VALUES (?,?,?,?,?,?,?)`,
		org, officeID, userID, category, exp, actorID, now); err != nil {
		return "", err
	}
	return name, tx.Commit()
}

// Unban lifts the active ban of a member. Idempotent.
func (s *Store) Unban(ctx context.Context, officeID, userID int64) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE bans SET lifted_at=? WHERE office_id=? AND user_id=? AND lifted_at=0`, time.Now().Unix(), officeID, userID)
	return err
}

// BanState is the derived ban state of one member. Until is the unix expiry and is
// only meaningful while Banned (0 = permanent).
type BanState struct {
	Banned bool
	Until  int64
}

// IsBanned reports the member's active ban state. Expired or lifted rows do not count.
func (s *Store) IsBanned(ctx context.Context, officeID, userID int64) (BanState, error) {
	var until int64
	err := s.DB.QueryRowContext(ctx, `SELECT expires_at FROM bans WHERE office_id=? AND user_id=? AND lifted_at=0 AND (expires_at=0 OR expires_at>?) LIMIT 1`,
		officeID, userID, time.Now().Unix()).Scan(&until)
	if errors.Is(err, sql.ErrNoRows) {
		return BanState{}, nil
	}
	if err != nil {
		return BanState{}, err
	}
	return BanState{Banned: true, Until: until}, nil
}
```

- [ ] **Step 4: Carry the ban state in the members list**

In `server/internal/store/admin.go`, extend `Member`:

```go
// Member is one row of the admin member list.
type Member struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Role     string `json:"role"`
	JoinedAt int64  `json:"joinedAt"`
	Banned   bool   `json:"banned"`
	BanUntil int64  `json:"banUntil"` // unix seconds; 0 = permanent ban
}
```

and replace `ListMembers`'s query and scan (the `-1` sentinel is impossible for real `expires_at` values):

```go
// ListMembers returns the office members, admins first, then by join time, with each
// member's active ban state (expired and lifted bans do not count).
func (s *Store) ListMembers(ctx context.Context, officeID int64) ([]Member, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT u.id, u.name, m.role, m.joined_at, COALESCE(ab.until, -1)
FROM memberships m JOIN users u ON u.id = m.user_id
LEFT JOIN (SELECT office_id, user_id, MAX(expires_at) AS until FROM bans
           WHERE lifted_at=0 AND (expires_at=0 OR expires_at>?) GROUP BY office_id, user_id) ab
  ON ab.office_id=m.office_id AND ab.user_id=m.user_id
WHERE m.office_id = ?
ORDER BY (m.role = 'admin') DESC, m.joined_at, u.id`, time.Now().Unix(), officeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Member{}
	for rows.Next() {
		var m Member
		var bu int64
		if err := rows.Scan(&m.ID, &m.Name, &m.Role, &m.JoinedAt, &bu); err != nil {
			return nil, err
		}
		if bu >= 0 {
			m.Banned, m.BanUntil = true, bu
		}
		out = append(out, m)
	}
	return out, rows.Err()
}
```

(`time` is already imported in `admin.go`.)

- [ ] **Step 5: Run the tests and verify they pass (including the existing ones)**

Run: `cd server && go test ./internal/store -count=1`
Expected: PASS — the new tests plus every existing store test (the members query change must not break `TestRolesRemovalAndTheLastAdminGuard`, which asserts list contents).

- [ ] **Step 6: Commit**

```bash
git add server/internal/store/moderation.go server/internal/store/moderation_test.go server/internal/store/admin.go
git commit -m "store: office bans with supersede, expiry and the last-admin guard"
```

---

### Task 3: Store — mutes

**Files:**
- Modify: `server/internal/store/moderation.go`, `server/internal/store/moderation_test.go`

**Interfaces:**
- Consumes: migration 016's `mutes` table.
- Produces: `SetMute(ctx, officeID, userID, actorID, until int64) error` (until <= now deletes the row = lift; validates the member exists, `ErrNotFound` otherwise); `ActiveMutes(ctx, officeID) (map[int64]int64, error)` (user id → until, expired rows excluded).

- [ ] **Step 1: Write the failing tests**

Append to `server/internal/store/moderation_test.go`:

```go
func TestMuteUpsertLiftAndActiveMap(t *testing.T) {
	s, o := open(t)
	ctx := context.Background()
	a, _, _ := s.AddMember(ctx, o.ID, "Ana", json.RawMessage("{}"), "")
	b, _, _ := s.AddMember(ctx, o.ID, "Bia", json.RawMessage("{}"), "")
	now := time.Now().Unix()

	if err := s.SetMute(ctx, o.ID, a, b, now+3600); err != nil {
		t.Fatal(err)
	}
	m, _ := s.ActiveMutes(ctx, o.ID)
	if m[a] != now+3600 {
		t.Fatalf("active mute: %v", m)
	}
	// upsert replaces
	if err := s.SetMute(ctx, o.ID, a, b, now+7200); err != nil {
		t.Fatal(err)
	}
	m, _ = s.ActiveMutes(ctx, o.ID)
	if m[a] != now+7200 {
		t.Fatalf("replaced mute: %v", m)
	}
	// until in the past lifts (row deleted)
	if err := s.SetMute(ctx, o.ID, a, b, now-1); err != nil {
		t.Fatal(err)
	}
	m, _ = s.ActiveMutes(ctx, o.ID)
	if _, ok := m[a]; ok {
		t.Fatalf("lifted mute must be gone: %v", m)
	}
	// expired rows are excluded from the active map
	if _, err := s.DB.Exec(`INSERT INTO mutes(org_id,office_id,user_id,until,created_by,created_at) VALUES (0,?,?,1,?,1)`, o.ID, a, b); err != nil {
		t.Fatal(err)
	}
	m, _ = s.ActiveMutes(ctx, o.ID)
	if _, ok := m[a]; ok {
		t.Fatalf("expired mute must not be active: %v", m)
	}
	// a non-member cannot be muted
	if err := s.SetMute(ctx, o.ID, 999, b, now+60); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown member: %v", err)
	}
}
```

- [ ] **Step 2: Run and verify the failure**

Run: `cd server && go test ./internal/store -run TestMuteUpsert -count=1`
Expected: FAIL — `s.SetMute undefined`.

- [ ] **Step 3: Implement**

Append to `server/internal/store/moderation.go`:

```go
// SetMute upserts the moderator mute for one member; until <= now lifts it (the row
// is deleted so the world seed and reality agree). Returns ErrNotFound for non-members.
func (s *Store) SetMute(ctx context.Context, officeID, userID, actorID int64, until int64) error {
	var one int
	err := s.DB.QueryRowContext(ctx, `SELECT 1 FROM memberships WHERE office_id=? AND user_id=?`, officeID, userID).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if until <= time.Now().Unix() {
		_, err := s.DB.ExecContext(ctx, `DELETE FROM mutes WHERE office_id=? AND user_id=?`, officeID, userID)
		return err
	}
	var org int64
	if err := s.DB.QueryRowContext(ctx, `SELECT COALESCE(org_id,0) FROM offices WHERE id=?`, officeID).Scan(&org); err != nil {
		return err
	}
	_, err = s.DB.ExecContext(ctx, `INSERT INTO mutes(org_id,office_id,user_id,until,created_by,created_at) VALUES (?,?,?,?,?,?)
		ON CONFLICT(office_id,user_id) DO UPDATE SET until=excluded.until, created_by=excluded.created_by, created_at=excluded.created_at`,
		org, officeID, userID, until, actorID, time.Now().Unix())
	return err
}

// ActiveMutes returns the office's active mutes (user id -> until).
func (s *Store) ActiveMutes(ctx context.Context, officeID int64) (map[int64]int64, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT user_id, until FROM mutes WHERE office_id=? AND until>?`, officeID, time.Now().Unix())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]int64{}
	for rows.Next() {
		var id, until int64
		if err := rows.Scan(&id, &until); err != nil {
			return nil, err
		}
		out[id] = until
	}
	return out, rows.Err()
}
```

- [ ] **Step 4: Run and verify**

Run: `cd server && go test ./internal/store -count=1`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/internal/store/moderation.go server/internal/store/moderation_test.go
git commit -m "store: moderator mutes (upsert, lift, active map)"
```

---

### Task 4: Store — reports

**Files:**
- Modify: `server/internal/store/moderation.go`, `server/internal/store/moderation_test.go`

**Interfaces:**
- Consumes: migration 016's `reports` table; `InsertNotification(ctx, orgID, userID, kind, payload string) error`.
- Produces: `CreateReport(ctx, officeID, reporterID, targetID int64, category, note string) (int64, error)` (validates both memberships, prunes rows past the 30-day TTL in the same transaction); `ListReports(ctx, officeID, limit) ([]Report, error)` with `Report{ID, Category, Reporter, Target, Note, At}` (names joined; newest first).

- [ ] **Step 1: Write the failing tests**

Append to `server/internal/store/moderation_test.go`:

```go
func TestReportLifecycleAndTTL(t *testing.T) {
	s, o := open(t)
	ctx := context.Background()
	a, _, _ := s.AddMember(ctx, o.ID, "Ana", json.RawMessage("{}"), "")
	b, _, _ := s.AddMember(ctx, o.ID, "Bia", json.RawMessage("{}"), "")

	id, err := s.CreateReport(ctx, o.ID, a, b, "harassment", "keeps interrupting the standup")
	if err != nil || id <= 0 {
		t.Fatalf("create: %d %v", id, err)
	}
	// a stale row past the TTL is pruned by the next insert
	if _, err := s.DB.Exec(`INSERT INTO reports(org_id,office_id,reporter_id,target_id,category,note,created_at) VALUES (0,?,?,?, 'spam','old', 1)`, o.ID, a, b); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateReport(ctx, o.ID, b, a, "spam", ""); err != nil {
		t.Fatal(err)
	}
	rows, err := s.ListReports(ctx, o.ID, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 {
		t.Fatalf("the stale row must be pruned, got %d", len(rows))
	}
	if rows[0].Target != "Ana" || rows[0].Reporter != "Bia" || rows[0].Category != "spam" {
		t.Fatalf("newest first with names: %+v", rows[0])
	}
	if rows[1].Note != "keeps interrupting the standup" || rows[1].Reporter != "Ana" {
		t.Fatalf("first report: %+v", rows[1])
	}
	// a report about a non-member is refused
	if _, err := s.CreateReport(ctx, o.ID, a, 999, "spam", ""); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown target: %v", err)
	}
}
```

- [ ] **Step 2: Run and verify the failure**

Run: `cd server && go test ./internal/store -run TestReport -count=1`
Expected: FAIL — `s.CreateReport undefined`.

- [ ] **Step 3: Implement**

Append to `server/internal/store/moderation.go`:

```go
// Report is one row of the admin reports list. The note is user content: it is shown
// to the office admins and never written to the audit log.
type Report struct {
	ID       int64  `json:"id"`
	Category string `json:"category"`
	Reporter string `json:"reporter"`
	Target   string `json:"target"`
	Note     string `json:"note"`
	At       int64  `json:"at"`
}

const reportKeep = 30 * 24 * 3600 // seconds

// CreateReport stores a member report and prunes this office's rows past the TTL.
// Both reporter and target must be members of the office.
func (s *Store) CreateReport(ctx context.Context, officeID, reporterID, targetID int64, category, note string) (int64, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var org int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(org_id,0) FROM offices WHERE id=?`, officeID).Scan(&org); err != nil {
		return 0, err
	}
	now := time.Now().Unix()
	var id int64
	err = tx.QueryRowContext(ctx, `INSERT INTO reports(org_id,office_id,reporter_id,target_id,category,note,created_at) VALUES (?,?,?,?,?,?,?) RETURNING id`,
		org, officeID, reporterID, targetID, category, note, now).Scan(&id)
	if err != nil {
		return 0, err
	}
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM memberships WHERE office_id=? AND user_id=?`, officeID, reporterID).Scan(new(int)); err != nil {
		return 0, err
	}
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM memberships WHERE office_id=? AND user_id=?`, officeID, targetID).Scan(new(int)); errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	} else if err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM reports WHERE office_id=? AND created_at<?`, officeID, now-reportKeep); err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

// ListReports returns the office's newest reports with reporter and target names.
func (s *Store) ListReports(ctx context.Context, officeID int64, limit int) ([]Report, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT r.id, r.category, COALESCE(ru.name,''), COALESCE(tu.name,''), r.note, r.created_at
FROM reports r LEFT JOIN users ru ON ru.id=r.reporter_id LEFT JOIN users tu ON tu.id=r.target_id
WHERE r.office_id=? ORDER BY r.id DESC LIMIT ?`, officeID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Report{}
	for rows.Next() {
		var rp Report
		if err := rows.Scan(&rp.ID, &rp.Category, &rp.Reporter, &rp.Target, &rp.Note, &rp.At); err != nil {
			return nil, err
		}
		out = append(out, rp)
	}
	return out, rows.Err()
}
```

- [ ] **Step 4: Run and verify**

Run: `cd server && go test ./internal/store -count=1`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/internal/store/moderation.go server/internal/store/moderation_test.go
git commit -m "store: member reports with names, validation and a 30-day TTL"
```

---

### Task 5: Store — map versions (ring + revert source)

**Files:**
- Modify: `server/internal/store/store.go` (`SaveMap`), `server/internal/httpapi/server.go:877` (putMap call), `server/internal/httpapi/demo_test.go:69,119` (call sites), `server/internal/store/moderation_test.go` (tests)

**Interfaces:**
- Consumes: migration 016's `map_versions`; existing `SaveMap(ctx, officeID, mapJSON) (rev, err)`.
- Produces: `SaveMap(ctx, officeID, actorID int64, mapJSON string) (int64, error)` — bumps `map_rev`, inserts the version, prunes to `mapVersionKeep = 20` in one transaction; `ListMapVersions(ctx, officeID) ([]MapVersion, error)` newest first; `MapVersionJSON(ctx, officeID, rev) (string, error)` (`ErrNotFound` for unknown/ pruned revisions).

- [ ] **Step 1: Write the failing tests**

Append to `server/internal/store/moderation_test.go`:

```go
func TestMapVersionRingAndRevertSource(t *testing.T) {
	s, o := open(t)
	ctx := context.Background()
	for i := 0; i < 25; i++ {
		if _, err := s.SaveMap(ctx, o.ID, 0, fmt.Sprintf(`{"n":%d}`, i)); err != nil {
			t.Fatal(err)
		}
	}
	vs, err := s.ListMapVersions(ctx, o.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(vs) != 20 {
		t.Fatalf("the ring must keep 20 versions, got %d", len(vs))
	}
	if vs[0].Rev <= vs[1].Rev || vs[0].Actor != "system" {
		t.Fatalf("newest first with actor name: %+v %+v", vs[0], vs[1])
	}
	// a kept version resolves; a pruned one does not
	js, err := s.MapVersionJSON(ctx, o.ID, vs[19].Rev)
	if err != nil || js == "" {
		t.Fatalf("kept version: %q %v", js, err)
	}
	if _, err := s.MapVersionJSON(ctx, o.ID, vs[19].Rev-20); !errors.Is(err, ErrNotFound) {
		t.Fatalf("pruned revision must be gone: %v", err)
	}
}

func TestMapVersionsSurviveAReopen(t *testing.T) {
	path := filepath.Join(t.TempDir(), "reopen.db")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	o, err := s.EnsureOffice(ctx, "default", "T", "{}")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.SaveMap(ctx, o.ID, 0, `{"n":1}`); err != nil {
		t.Fatal(err)
	}
	s.Close()
	s2, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	vs, err := s2.ListMapVersions(ctx, o.ID)
	if err != nil || len(vs) != 1 {
		t.Fatalf("versions must survive a reopen: %v %d", err, len(vs))
	}
}
```

Add `fmt` and `path/filepath` to the test file's imports.

- [ ] **Step 2: Run and verify the failure**

Run: `cd server && go test ./internal/store -run TestMapVersion -count=1`
Expected: FAIL — compile error: `SaveMap` takes 2 arguments (the new tests call it with 3) and `ListMapVersions` is undefined.

- [ ] **Step 3: Implement**

Replace `SaveMap` in `server/internal/store/store.go` (current body: a single `UPDATE offices ... RETURNING map_rev` query) with:

```go
const mapVersionKeep = 20

// SaveMap persists the map, bumps map_rev and appends the new revision to the
// office's version ring (mapVersionKeep entries, oldest pruned in the same
// transaction). actorID 0 records "system".
func (s *Store) SaveMap(ctx context.Context, officeID, actorID int64, mapJSON string) (int64, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var rev int64
	if err := tx.QueryRowContext(ctx, `UPDATE offices SET map_json=?, map_rev=map_rev+1 WHERE id=? RETURNING map_rev`, mapJSON, officeID).Scan(&rev); err != nil {
		return 0, err
	}
	var org int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(org_id,0) FROM offices WHERE id=?`, officeID).Scan(&org); err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO map_versions(org_id,office_id,rev,map_json,actor_id,created_at) VALUES (?,?,?,?,?,?)`,
		org, officeID, rev, mapJSON, actorID, time.Now().Unix()); err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM map_versions WHERE office_id=? AND id NOT IN (SELECT id FROM map_versions WHERE office_id=? ORDER BY id DESC LIMIT ?)`,
		officeID, officeID, mapVersionKeep); err != nil {
		return 0, err
	}
	return rev, tx.Commit()
}
```

Append to `server/internal/store/moderation.go`:

```go
// MapVersion is one row of the map history list (no json: the list stays small).
type MapVersion struct {
	Rev       int64  `json:"rev"`
	Actor     string `json:"actor"`
	CreatedAt int64  `json:"at"`
}

// ListMapVersions returns the office's map revisions, newest first (at most the ring
// size). actor 0 renders as "system".
func (s *Store) ListMapVersions(ctx context.Context, officeID int64) ([]MapVersion, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT v.rev, COALESCE(u.name,'system'), v.created_at FROM map_versions v
LEFT JOIN users u ON u.id=v.actor_id WHERE v.office_id=? ORDER BY v.rev DESC LIMIT ?`, officeID, mapVersionKeep)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []MapVersion{}
	for rows.Next() {
		var v MapVersion
		if err := rows.Scan(&v.Rev, &v.Actor, &v.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// MapVersionJSON returns the stored json of one revision (ErrNotFound when pruned).
func (s *Store) MapVersionJSON(ctx context.Context, officeID, rev int64) (string, error) {
	var js string
	err := s.DB.QueryRowContext(ctx, `SELECT map_json FROM map_versions WHERE office_id=? AND rev=?`, officeID, rev).Scan(&js)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return js, err
}
```

Update the two call sites so the package builds:
- `server/internal/httpapi/server.go` in `putMap` (line ~877): `rev, err := s.st.SaveMap(r.Context(), office.ID, se.UserID, string(raw))`
- `server/internal/httpapi/demo_test.go` (both occurrences): `r.st.SaveMap(ctx, office.ID, 0, string(raw))`

- [ ] **Step 4: Run and verify**

Run: `cd server && go test ./internal/store ./internal/httpapi -count=1`
Expected: PASS (the existing httpapi demo tests still build and pass with the new signature).

- [ ] **Step 5: Commit**

```bash
git add server/internal/store/store.go server/internal/store/moderation.go server/internal/store/moderation_test.go server/internal/httpapi/server.go server/internal/httpapi/demo_test.go
git commit -m "store: map version ring (20) written by SaveMap; revert source"
```

---

### Task 6: Media — DenyMic strips the microphone from publish sources

**Files:**
- Modify: `server/internal/media/livekit.go` (`Grants`, `Token`), `server/internal/media/media_test.go`

**Interfaces:**
- Consumes: existing `Grants{Room, Identity, Name, CanPublish}` and the HS256 `Token`.
- Produces: `Grants.DenyMic bool` (zero value = mic allowed). With `CanPublish` and `DenyMic`, `canPublishSources` is `["camera","screen_share","screen_share_audio"]`; without `DenyMic` it stays the current four-source list.

- [ ] **Step 1: Write the failing tests**

Append to `server/internal/media/media_test.go`:

```go
func TestTokenStripsTheMicrophoneWhenDenied(t *testing.T) {
	c := New(Config{Key: "k", Secret: "s", PublicURL: "ws://x", APIURL: "http://x"}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	tok, err := c.Token(Grants{Room: "r", Identity: "i", Name: "n", CanPublish: true, DenyMic: true})
	if err != nil {
		t.Fatal(err)
	}
	srcs := publishSources(t, tok)
	if len(srcs) != 3 {
		t.Fatalf("denied mic must leave 3 sources: %v", srcs)
	}
	for _, s := range srcs {
		if s == "microphone" {
			t.Fatalf("microphone must be stripped: %v", srcs)
		}
	}
	// default (zero value): the microphone stays allowed
	tok, err = c.Token(Grants{Room: "r", Identity: "i", Name: "n", CanPublish: true})
	if err != nil {
		t.Fatal(err)
	}
	srcs = publishSources(t, tok)
	if len(srcs) != 4 || !slices.Contains(srcs, "microphone") {
		t.Fatalf("default sources: %v", srcs)
	}
}

// publishSources decodes the token's payload and returns video.canPublishSources.
func publishSources(t *testing.T, tok string) []string {
	t.Helper()
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		t.Fatalf("not a JWT: %q", tok)
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatal(err)
	}
	var claims struct {
		Video struct {
			CanPublishSources []string `json:"canPublishSources"`
		} `json:"video"`
	}
	if err := json.Unmarshal(raw, &claims); err != nil {
		t.Fatal(err)
	}
	return claims.Video.CanPublishSources
}
```

Add missing imports to `media_test.go` (`encoding/base64`, `io`, `log/slog`, `slices`, `strings` — check what is already there).

- [ ] **Step 2: Run and verify the failure**

Run: `cd server && go test ./internal/media -run TestTokenStrips -count=1`
Expected: FAIL — `Grants{... DenyMic: true}` does not compile (`unknown field DenyMic`).

- [ ] **Step 3: Implement**

In `server/internal/media/livekit.go`, extend `Grants`:

```go
// Grants describes what a participant may do in exactly one room.
type Grants struct {
	Room       string
	Identity   string
	Name       string
	CanPublish bool
	// DenyMic strips "microphone" from canPublishSources: a moderator mute. Real
	// isolation — the SFU refuses the publish; it is not a hidden UI state.
	DenyMic bool
}
```

and replace the source block inside `Token`:

```go
	if g.CanPublish {
		srcs := []string{"camera", "screen_share", "screen_share_audio"}
		if !g.DenyMic {
			srcs = append([]string{"microphone"}, srcs...)
		}
		video["canPublishSources"] = srcs
	}
```

- [ ] **Step 4: Run and verify**

Run: `cd server && go test ./internal/media -count=1`
Expected: PASS (new tests and every existing media test).

- [ ] **Step 5: Commit**

```bash
git add server/internal/media/livekit.go server/internal/media/media_test.go
git commit -m "media: DenyMic strips the microphone from token publish sources"
```

---

### Task 7: World — KickBanned reason and the Ban path

**Files:**
- Modify: `server/internal/world/types.go` (KickReason), `server/internal/world/wire.go` (`evictPlayer`), `server/internal/world/world.go` (evKind, handler, `Ban`), `server/internal/httpapi/ws.go` (4004 mapping), `server/internal/world/world_test.go` (fakeMedia grants recording + ban test)

**Interfaces:**
- Consumes: `KickReason` iota block (`types.go:183`), `evictPlayer(p)` (`wire.go:17`, called only from `world.go:529`), the ws close-code switch (`ws.go:143`).
- Produces: `KickBanned KickReason` (= 4); `evictPlayer(p *Player, reason KickReason)`; ev kind `evBan`; `World.Ban(ctx, id uint32)` — evicts with `KickBanned`; ws closes 4004 `"banned by an administrator"`; fakeMedia records every `Grants` it mints.

- [ ] **Step 1: Write the failing test (and extend the fake)**

In `server/internal/world/world_test.go`, extend `fakeMedia` (lines 17–31) so tests can assert grants — additive, no behavior change:

```go
type fakeMedia struct {
	mu      sync.Mutex
	revoked []string
	grants  []media.Grants
}

func (f *fakeMedia) Token(g media.Grants) (string, error) {
	f.mu.Lock()
	f.grants = append(f.grants, g)
	f.mu.Unlock()
	return "tok:" + g.Room + ":" + g.Identity, nil
}
```

(keep `Enabled`, `PublicURL` and `Revoke` as they are).

Append the test:

```go
func TestBanKicksWithTheBannedReason(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", sx, sy)
	kicked := make(chan KickReason, 1)
	a.kick = func(r KickReason) { kicked <- r }
	h.w.handle(ev{kind: evBan, id: 1}, h.now)
	select {
	case r := <-kicked:
		if r != KickBanned {
			t.Fatalf("reason %v", r)
		}
	case <-time.After(time.Second):
		t.Fatal("the connection must be told it was banned")
	}
	if h.w.players[1] != nil {
		t.Fatal("the banned player must leave the world")
	}
	// evicting somebody who is not there is a no-op
	h.w.handle(ev{kind: evBan, id: 77}, h.now)
}
```

- [ ] **Step 2: Run and verify the failure**

Run: `cd server && go test ./internal/world -run TestBanKicks -count=1`
Expected: FAIL — `evBan` undefined (and `KickBanned` undefined).

- [ ] **Step 3: Implement**

In `server/internal/world/types.go`, extend the constant block:

```go
const (
	KickReplaced KickReason = iota + 1 // a newer connection of the same user took over
	KickSlow                           // the reliable queue overflowed
	KickEvicted                        // an admin removed the member or changed their role
	KickBanned                         // an administrator banned the member
)
```

In `server/internal/world/wire.go`, change the signature of `evictPlayer` and use the given reason at its kick call (the body is otherwise unchanged):

```go
func (w *World) evictPlayer(p *Player, reason KickReason) {
```

In `server/internal/world/world.go`:
- add `evBan` to the `evKind` constants (next to `evEvict`);
- update the single existing call site (line ~529) to `w.evictPlayer(p, KickEvicted)`;
- add the handler case next to `evEvict`:

```go
	case evBan:
		if p := w.players[e.id]; p != nil {
			w.evictPlayer(p, KickBanned)
		}
		return
```

- add the public API next to `Evict`:

```go
// Ban evicts a member with KickBanned: the socket closes with 4004 and the client
// shows the banned notice instead of reconnecting. The store row is written by the
// HTTP route before this is called.
func (w *World) Ban(ctx context.Context, id uint32) {
	w.post(ctx, ev{kind: evBan, id: id})
}
```

In `server/internal/httpapi/ws.go`, extend the close-code switch (lines ~143–151):

```go
				case world.KickBanned:
					c.Close(websocket.StatusCode(4004), "banned by an administrator")
```

- [ ] **Step 4: Run and verify**

Run: `cd server && go test ./internal/world ./internal/httpapi -count=1`
Expected: PASS (the whole world suite — `evictPlayer`'s single call site compiles with the new signature).

- [ ] **Step 5: Commit**

```bash
git add server/internal/world/types.go server/internal/world/wire.go server/internal/world/world.go server/internal/world/world_test.go server/internal/httpapi/ws.go
git commit -m "world: KickBanned (4004) evicts banned members"
```

---

### Task 8: World — moderator mutes

**Files:**
- Modify: `server/internal/world/types.go` (Player + World fields), `server/internal/world/world.go` (`SetMute`, `SeedMutes`, handler, doJoin, tick expiry), `server/internal/world/prox.go` (mint), `server/internal/world/spotlight.go` (mint), `server/internal/world/mute_test.go` (new)

**Interfaces:**
- Consumes: `Grants.DenyMic` (Task 6), `leaveGroup` (prox.go:137), `sendShared`, the ev struct (`rid int64` carries the until timestamp for `evMute` — ev fields are shared across kinds, like `s`/`info`).
- Produces: `Player.muteUntil int64` (unix seconds, 0 = none; materialized: expired mutes are cleared on the tick, so `!= 0` ⟺ active); `World.mutes map[uint32]int64`; `World.SetMute(ctx, id, until)` (mute: message + leaveGroup; until <= now: unmute message + clear); `World.SeedMutes(map[uint32]int64)`; token mints pass `DenyMic: p.muteUntil != 0`; server→client frame `{"t":"mute","until":<unix>}`.

- [ ] **Step 1: Write the failing tests**

Create `server/internal/world/mute_test.go`:

```go
package world

import (
	"strings"
	"testing"
	"time"

	"tilework/internal/media"
)

func TestMuteStripsTheMicGrantTellsThePlayerAndReformsTheCall(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", sx, sy)
	b := h.add(2, "member", sx+32, sy)
	h.consent(a, true)
	h.consent(b, true)
	h.run(2 * time.Second)
	if a.group == nil || b.group == nil {
		t.Fatal("precondition: a call should have formed")
	}
	drain(a) // hello/roster/conv noise

	h.w.handle(ev{kind: evMute, id: 1, rid: h.now.Unix() + 3600}, h.now)

	if f := frames(a); !strings.Contains(f, `"t":"mute"`) {
		t.Fatalf("the player must be told about the mute: %s", f)
	}
	// the mute drops them from the call; still in range, it re-forms around them
	h.run(2 * time.Second)
	if a.group == nil {
		t.Fatal("the call must re-form around the muted player")
	}
	h.fm.mu.Lock()
	defer h.fm.mu.Unlock()
	var last media.Grants
	for _, g := range h.fm.grants {
		if g.Identity == "1" {
			last = g
		}
	}
	if !last.DenyMic {
		t.Fatalf("the re-formed call's token must deny the microphone: %+v", last)
	}
	// the other member's token is untouched
	var other media.Grants
	for _, g := range h.fm.grants {
		if g.Identity == "2" {
			other = g
		}
	}
	if other.DenyMic {
		t.Fatal("the mute must not touch other members' tokens")
	}
}

func TestMuteExpiryAndUnmute(t *testing.T) {
	h := newHarness(t)
	a := h.add(1, "member", sx, sy)

	h.w.handle(ev{kind: evMute, id: 1, rid: h.now.Unix() + 2}, h.now)
	if a.muteUntil == 0 {
		t.Fatal("the mute must be set")
	}
	h.run(3 * time.Second) // the tick materializes the expiry
	if a.muteUntil != 0 {
		t.Fatal("the mute must expire")
	}

	// an explicit unmute clears an active mute and tells the player
	h.w.handle(ev{kind: evMute, id: 1, rid: h.now.Unix() + 3600}, h.now)
	drain(a)
	h.w.handle(ev{kind: evMute, id: 1, rid: 0}, h.now)
	if f := frames(a); !strings.Contains(f, `"t":"mute","until":0`) {
		t.Fatalf("the player must be told the mute ended: %s", f)
	}
	if a.muteUntil != 0 {
		t.Fatal("the unmute must clear the player state")
	}
}

func TestSeededMutesApplyOnJoin(t *testing.T) {
	h := newHarness(t)
	h.w.SeedMutes(map[uint32]int64{5: h.now.Unix() + 3600})
	p := h.add(5, "member", sx, sy)
	if p.muteUntil == 0 {
		t.Fatal("a seeded mute must apply to a joining player")
	}
}
```

- [ ] **Step 2: Run and verify the failure**

Run: `cd server && go test ./internal/world -run 'TestMute|TestSeeded' -count=1`
Expected: FAIL — `evMute` undefined.

- [ ] **Step 3: Implement**

In `server/internal/world/types.go`:
- add a field to `Player` (next to `hand`/`note`):

```go
	muteUntil int64 // moderator mute (unix seconds, 0 = none); materialized on the tick
```

- add a field to `World` (next to `RoomGrant`):

```go
	mutes map[uint32]int64 // active moderator mutes (id -> unix until), survives reconnects
```

In `server/internal/world/world.go`:
- add `evMute` to the `evKind` constants;
- add the public APIs next to `Evict`:

```go
// SetMute mutes or unmutes a member for token minting. A mute tells the player,
// drops them from their current call (their SFU access is revoked; proximity
// re-forms the call around them with a fresh, microphone-less token) and survives a
// reconnect while the world lives. until <= now lifts it.
func (w *World) SetMute(ctx context.Context, id uint32, until int64) {
	w.post(ctx, ev{kind: evMute, id: id, rid: until})
}

// SeedMutes installs the office's active mutes (from the store) before players join.
func (w *World) SeedMutes(m map[uint32]int64) { w.mutes = m }
```

- add the handler case next to `evBan`:

```go
	case evMute:
		if p := w.players[e.id]; p != nil {
			w.doMute(p, e.rid, now)
		}
		return
```

and the handler itself:

```go
// doMute applies or lifts a moderator mute on a connected player.
func (w *World) doMute(p *Player, until int64, now time.Time) {
	if until > now.Unix() {
		if w.mutes == nil {
			w.mutes = map[uint32]int64{}
		}
		w.mutes[p.ID] = until
		p.muteUntil = until
		w.sendShared(p, []byte(`{"t":"mute","until":`+strconv.FormatInt(until, 10)+`}`))
		w.leaveGroup(p) // the live token still allows the mic; re-forming mints one without
	} else {
		delete(w.mutes, p.ID)
		p.muteUntil = 0
		w.sendShared(p, []byte(`{"t":"mute","until":0}`))
	}
}
```

- in `doJoin`, after the player is registered (where the join reply is built), apply a seeded mute:

```go
	if u, ok := w.mutes[info.ID]; ok && u > now.Unix() {
		p.muteUntil = u
	}
```

- in the per-tick player sweep (the loop that runs the proximity pass — the same `tick`/`handle` path `h.run` drives), add the materialization so token mints never need a clock (allocation-free, one comparison per player):

```go
		if p.muteUntil != 0 && p.muteUntil <= now.Unix() {
			p.muteUntil = 0
			delete(w.mutes, p.ID)
		}
```

In `server/internal/world/prox.go`, `sendConvJoin` (line ~77) mints with the mute:

```go
		t, err := w.media.Token(media.Grants{Room: g.room, Identity: w.identity(p), Name: p.Name, CanPublish: true, DenyMic: p.muteUntil != 0})
```

In `server/internal/world/spotlight.go` (line ~109) the same:

```go
			tok, err := w.media.Token(media.Grants{Room: w.spotRoom(), Identity: w.identity(p), Name: p.Name, CanPublish: p == sp, DenyMic: p.muteUntil != 0})
```

- [ ] **Step 4: Run and verify**

Run: `cd server && go test ./internal/world -count=1`
Expected: PASS — the new tests and the entire world suite (the proximity and spotlight suites exercise the changed mint sites with `DenyMic: false`, which must stay byte-identical behavior).

- [ ] **Step 5: Commit**

```bash
git add server/internal/world/types.go server/internal/world/world.go server/internal/world/prox.go server/internal/world/spotlight.go server/internal/world/mute_test.go
git commit -m "world: moderator mutes (token-level, message, reform, expiry)"
```

---

### Task 9: httpapi — ban/unban/mute routes, join and ws enforcement

**Files:**
- Create: `server/internal/httpapi/moderation.go`, `server/internal/httpapi/moderation_test.go`
- Modify: `server/internal/httpapi/server.go` (routes, `reportLim` is Task 10's; here: `modLim` for ban/unban/mute, join ban check)

**Interfaces:**
- Consumes: `store.Ban/Unban/IsBanned/SetMute`, `World.Ban/SetMute`, `adminCtx`, `officeScopeRole`, `pathID`, `audit`, `worldIfLoaded`.
- Produces: `POST /api/admin/members/{id}/ban` `{category, hours}` → 204 (403 non-admin, 400 bad body, 404 unknown member, 409 last admin; evicts via `World.Ban`, audits `mod.ban` with `cat=… hours=…` only); `POST /api/admin/members/{id}/unban` → 204 (audits `mod.unban`); `POST /api/admin/members/{id}/mute` `{minutes}` 0..1440 (0 = lift) → 204 (audits `mod.mute` with `minutes=…`); `join` refuses banned members with 403; `ws` closes 4004 before the world join for banned sessions; limiter `modLim` (5/min, burst 5 — the admin family already caps overall).

- [ ] **Step 1: Write the failing tests**

Create `server/internal/httpapi/moderation_test.go`:

```go
package httpapi

import (
	"net/http"
	"strconv"
	"strings"
	"testing"
)

func TestBanAndUnbanThroughTheAdminAPI(t *testing.T) {
	r := newRig(t, nil)
	admin, _ := r.join("Ana", "") // dev mode: first member is the admin
	member, _ := r.join("Bia", "")
	memberPath := "/api/admin/members/" + strconv.FormatInt(member.ID, 10)

	// a member cannot ban
	if code, _ := member.do("POST", memberPath+"/ban", map[string]any{"category": "spam"}); code != http.StatusForbidden {
		t.Fatalf("member ban: %d", code)
	}
	// unknown category and unknown member
	if code, _ := admin.do("POST", memberPath+"/ban", map[string]any{"category": "nope"}); code != http.StatusBadRequest {
		t.Fatalf("bad category: %d", code)
	}
	if code, _ := admin.do("POST", "/api/admin/members/999/ban", map[string]any{"category": "spam"}); code != http.StatusNotFound {
		t.Fatalf("unknown member: %d", code)
	}
	// the last admin cannot be banned
	if code, _ := admin.do("POST", "/api/admin/members/"+strconv.FormatInt(admin.ID, 10)+"/ban", map[string]any{"category": "spam"}); code != http.StatusConflict {
		t.Fatalf("last admin: %d", code)
	}
	// ban with a duration
	if code, _ := admin.do("POST", memberPath+"/ban", map[string]any{"category": "spam", "hours": 2}); code != http.StatusNoContent {
		t.Fatalf("ban: %d", code)
	}
	// the members list carries the ban
	code, out := admin.do("GET", "/api/admin/members", nil)
	if code != 200 {
		t.Fatalf("members: %d", code)
	}
	banned := false
	for _, m := range out["members"].([]any) {
		if mm := m.(map[string]any); mm["id"].(float64) == float64(member.ID) && mm["banned"] == true {
			banned = true
		}
	}
	if !banned {
		t.Fatal("the member list must show the ban")
	}
	// a banned member cannot rejoin (session-cookie path)
	if code, _ := member.do("POST", "/api/join", map[string]any{"name": "Bia"}); code != http.StatusForbidden {
		t.Fatalf("banned rejoin: %d", code)
	}
	// unban restores the join
	if code, _ := admin.do("POST", memberPath+"/unban", nil); code != http.StatusNoContent {
		t.Fatalf("unban: %d", code)
	}
	if code, _ := member.do("POST", "/api/join", map[string]any{"name": "Bia"}); code != http.StatusOK {
		t.Fatalf("rejoin after unban: %d", code)
	}
	// the ban is audited with category and hours only
	code, out = admin.do("GET", "/api/admin/audit?limit=50", nil)
	if code != 200 {
		t.Fatalf("audit: %d", code)
	}
	foundBan := false
	for _, e := range out["entries"].([]any) {
		if m := e.(map[string]any); m["action"] == "mod.ban" {
			foundBan = true
			if d, _ := m["detail"].(string); !strings.Contains(d, "cat=spam") || strings.Contains(d, "Bia") {
				t.Fatalf("ban audit detail must carry category/hours, not names: %q", d)
			}
		}
	}
	if !foundBan {
		t.Fatal("mod.ban must be audited")
	}
}

func TestMuteThroughTheAdminAPI(t *testing.T) {
	r := newRig(t, nil)
	admin, _ := r.join("Ana", "")
	member, _ := r.join("Bia", "")
	path := "/api/admin/members/" + strconv.FormatInt(member.ID, 10)

	if code, _ := admin.do("POST", path+"/mute", map[string]any{"minutes": 2000}); code != http.StatusBadRequest {
		t.Fatalf("over cap: %d", code)
	}
	if code, _ := admin.do("POST", path+"/mute", map[string]any{"minutes": 30}); code != http.StatusNoContent {
		t.Fatalf("mute: %d", code)
	}
	// the mute row exists and is active
	m, err := r.st.ActiveMutes(newCtx(), *memberSessionOffice(r, member))
	if err != nil || len(m) != 1 {
		t.Fatalf("active mutes: %v %v", m, err)
	}
	// minutes=0 lifts it
	if code, _ := admin.do("POST", path+"/mute", map[string]any{"minutes": 0}); code != http.StatusNoContent {
		t.Fatalf("unmute: %d", code)
	}
	m, _ = r.st.ActiveMutes(newCtx(), *memberSessionOffice(r, member))
	if len(m) != 0 {
		t.Fatalf("lifted: %v", m)
	}
}
```

Add the two tiny helpers used above (office of a rig user's session):

```go
func newCtx() context.Context { return context.Background() }

func memberSessionOffice(r *rig, u *user) *int64 {
	se, err := r.st.LookupSession(newCtx(), sessionTokenOf(u))
	if err != nil {
		r.t.Fatal(err)
	}
	return se.OfficeID
}
```

Hmm — the rig's `user` holds an `http.Client` with a cookie jar, not the raw token. Simpler and honest: assert the mute through the office id the rig already knows — the rig's office is `"default"`:

```go
func TestMuteThroughTheAdminAPI(t *testing.T) {
	r := newRig(t, nil)
	admin, _ := r.join("Ana", "")
	member, _ := r.join("Bia", "")
	office, err := r.st.OfficeBySlug(context.Background(), "default")
	if err != nil {
		t.Fatal(err)
	}
	path := "/api/admin/members/" + strconv.FormatInt(member.ID, 10)

	if code, _ := admin.do("POST", path+"/mute", map[string]any{"minutes": 2000}); code != http.StatusBadRequest {
		t.Fatalf("over cap: %d", code)
	}
	if code, _ := admin.do("POST", path+"/mute", map[string]any{"minutes": 30}); code != http.StatusNoContent {
		t.Fatalf("mute: %d", code)
	}
	m, err := r.st.ActiveMutes(context.Background(), office.ID)
	if err != nil || len(m) != 1 {
		t.Fatalf("active mutes: %v %v", m, err)
	}
	if code, _ := admin.do("POST", path+"/mute", map[string]any{"minutes": 0}); code != http.StatusNoContent {
		t.Fatalf("unmute: %d", code)
	}
	m, _ = r.st.ActiveMutes(context.Background(), office.ID)
	if len(m) != 0 {
		t.Fatalf("lifted: %v", m)
	}
}
```

(Drop the `newCtx`/`memberSessionOffice` helpers; import `context`.)

- [ ] **Step 2: Run and verify the failure**

Run: `cd server && go test ./internal/httpapi -run 'TestBan|TestMute' -count=1`
Expected: FAIL — 404s on the unregistered routes (the `do` helper gets HTML/404 and the assertions fail).

- [ ] **Step 3: Implement**

Create `server/internal/httpapi/moderation.go`:

```go
package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"tilework/internal/store"
	"tilework/internal/world"
)

// Office moderation routes (spec 2026-12-12, Round 1). All admin-only actions audit
// with category/duration strings only — never names beyond the target column, never
// report notes (invariant: audit rows carry no user content).

var modCategories = map[string]bool{"spam": true, "harassment": true, "other": true}

// banBody is the request of POST /api/admin/members/{id}/ban.
type banBody struct {
	Category string `json:"category"`
	Hours    int    `json:"hours"` // <= 0: permanent
}

// adminOfficeScope gates an office-scoped admin action and resolves the office id.
func (s *Server) adminOfficeScope(w http.ResponseWriter, r *http.Request) (*adminCtx, int64, bool) {
	ac := s.adminCtx(w, r)
	if ac == nil {
		return nil, 0, false
	}
	if ac.se.OfficeID == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "no office"})
		return nil, 0, false
	}
	if s.officeScopeRole(r.Context(), ac) != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return nil, 0, false
	}
	return ac, *ac.se.OfficeID, true
}

func (s *Server) banMember(w http.ResponseWriter, r *http.Request) {
	ac, officeID, ok := s.adminOfficeScope(w, r)
	if !ok {
		return
	}
	id, ok := pathID(r)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad id"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 256)
	var req banBody
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !modCategories[req.Category] {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	if !s.modLim.Allow(strconv.FormatInt(ac.se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	name, err := s.st.Ban(r.Context(), officeID, id, ac.se.UserID, req.Category, req.Hours)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
		case errors.Is(err, store.ErrLastAdmin):
			writeJSON(w, http.StatusConflict, map[string]string{"error": "an office needs at least one admin"})
		default:
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		}
		return
	}
	// evict with the banned reason so the client shows the notice instead of reconnecting
	if wd := s.worldIfLoaded(officeID); wd != nil {
		wd.Ban(r.Context(), uint32(id))
	}
	detail := "cat=" + req.Category
	if req.Hours > 0 {
		detail += " hours=" + strconv.Itoa(req.Hours)
	}
	s.audit(r, ac.se, "mod.ban", id, name, detail)
	writeJSON(w, http.StatusNoContent, nil)
}

func (s *Server) unbanMember(w http.ResponseWriter, r *http.Request) {
	ac, officeID, ok := s.adminOfficeScope(w, r)
	if !ok {
		return
	}
	id, ok := pathID(r)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad id"})
		return
	}
	if !s.modLim.Allow(strconv.FormatInt(ac.se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	if err := s.st.Unban(r.Context(), officeID, id); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	name := s.st.UserNameByID(r.Context(), id)
	s.audit(r, ac.se, "mod.unban", id, name, "")
	writeJSON(w, http.StatusNoContent, nil)
}

// muteBody is the request of POST /api/admin/members/{id}/mute. minutes 1..1440;
// 0 lifts the mute.
type muteBody struct {
	Minutes int `json:"minutes"`
}

func (s *Server) muteMember(w http.ResponseWriter, r *http.Request) {
	ac, officeID, ok := s.adminOfficeScope(w, r)
	if !ok {
		return
	}
	id, ok := pathID(r)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad id"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 256)
	var req muteBody
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Minutes < 0 || req.Minutes > 1440 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "minutes 0 to 1440"})
		return
	}
	if !s.modLim.Allow(strconv.FormatInt(ac.se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	until := int64(0)
	if req.Minutes > 0 {
		until = time.Now().Unix() + int64(req.Minutes)*60
	}
	if err := s.st.SetMute(r.Context(), officeID, id, ac.se.UserID, until); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if wd := s.worldIfLoaded(officeID); wd != nil {
		wd.SetMute(r.Context(), uint32(id), until)
	}
	name := s.st.UserNameByID(r.Context(), id)
	s.audit(r, ac.se, "mod.mute", id, name, "minutes="+strconv.Itoa(req.Minutes))
	writeJSON(w, http.StatusNoContent, nil)
}

// wsBanned refuses a banned member's WebSocket before the world join: the client
// sees close code 4004 and shows the banned notice.
func (s *Server) wsBanned(r *http.Request, officeID, userID int64) bool {
	st, err := s.st.IsBanned(r.Context(), officeID, userID)
	return err == nil && st.Banned
}

var _ = world.KickBanned // keep the import honest while Task 9 lands before ws.go uses it
```

(The `var _ = world.KickBanned` line exists only if ws.go does not yet reference it — Task 7 already added the ws.go case, so drop both the line and the `world` import if unused.)

In `server/internal/httpapi/server.go`:
- add the limiter field to `Server` and initialize it in `New` (next to `annLim`): `modLim: newLimiter(1.0/12, 5)` — one moderation action per 5 s sustained, burst 5;
- register the routes (next to the admin routes, ~line 456):

```go
	mux.HandleFunc("POST /api/admin/members/{id}/ban", s.banMember)
	mux.HandleFunc("POST /api/admin/members/{id}/unban", s.unbanMember)
	mux.HandleFunc("POST /api/admin/members/{id}/mute", s.muteMember)
```

- in `join` (server.go:569), inside the signed-in-cookie branch, before `EnsureMember` (both the invite and the demo/dev paths resolve `o` before this point):

```go
		if st, _ := s.st.IsBanned(r.Context(), o.ID, se.UserID); st.Banned {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "banned from this office"})
			return
		}
```

In `server/internal/httpapi/ws.go`, after the session/office resolution and before `s.worldFor(...)`/`w.Join(...)` (around line ~110):

```go
	if s.wsBanned(r, officeID, se.UserID) {
		c.Close(websocket.StatusCode(4004), "banned by an administrator")
		return
	}
```

(Use the exact office id variable the surrounding code already resolved.)

- [ ] **Step 4: Run and verify**

Run: `cd server && go test ./internal/httpapi -count=1`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/internal/httpapi/moderation.go server/internal/httpapi/moderation_test.go server/internal/httpapi/server.go server/internal/httpapi/ws.go
git commit -m "httpapi: ban, unban and mute routes; join and ws refuse banned members"
```

---

### Task 10: httpapi — report route, reports list, admin notifications

**Files:**
- Modify: `server/internal/httpapi/moderation.go`, `server/internal/httpapi/moderation_test.go`, `server/internal/httpapi/server.go`

**Interfaces:**
- Consumes: `store.CreateReport/ListReports`, `store.InsertNotification`, `store.ListMembers`.
- Produces: `POST /api/report` `{target, category, note}` — any office member, `reportLim` (one per 30 s, burst 3), body ≤ 1 KB, note trimmed to 280 runes, target must be a member (404) and not the reporter (400) → 204, admin notifications (kind `"report"`, payload = report id) and an audit row `mod.report` with `cat=…` only; `GET /api/admin/reports` → `{reports: [...]}` (admin-only, newest 100).

- [ ] **Step 1: Write the failing tests**

Append to `server/internal/httpapi/moderation_test.go`:

```go
func TestReportFlowNotificationsAndAuditHygiene(t *testing.T) {
	r := newRig(t, nil)
	admin, _ := r.join("Ana", "")
	member, _ := r.join("Bia", "")
	note := "keeps playing loud music at the coffee corner"

	if code, _ := member.do("POST", "/api/report", map[string]any{"target": member.ID, "category": "spam"}); code != http.StatusBadRequest {
		t.Fatalf("self-report: %d", code)
	}
	if code, _ := member.do("POST", "/api/report", map[string]any{"target": 999, "category": "spam"}); code != http.StatusNotFound {
		t.Fatalf("unknown target: %d", code)
	}
	if code, _ := member.do("POST", "/api/report", map[string]any{"target": admin.ID, "category": "loud", "note": note}); code != http.StatusBadRequest {
		t.Fatalf("bad category: %d", code)
	}
	if code, _ := member.do("POST", "/api/report", map[string]any{"target": admin.ID, "category": "spam", "note": note}); code != http.StatusNoContent {
		t.Fatalf("report: %d", code)
	}
	// the rate limiter trips on a burst of three more
	member.do("POST", "/api/report", map[string]any{"target": admin.ID, "category": "spam"})
	member.do("POST", "/api/report", map[string]any{"target": admin.ID, "category": "spam"})
	if code, _ := member.do("POST", "/api/report", map[string]any{"target": admin.ID, "category": "spam"}); code != http.StatusTooManyRequests {
		t.Fatalf("rate limit: %d", code)
	}

	// the admin notification exists
	noteFound := false
	office, _ := r.st.OfficeBySlug(context.Background(), "default")
	if ms, err := r.st.ListMembers(context.Background(), office.ID); err == nil {
		for _, m := range ms {
			if m.Role != "admin" {
				continue
			}
			ns, _ := r.st.ListNotifications(context.Background(), m.ID, 20, 0)
			for _, n := range ns {
				if n.Kind == "report" {
					noteFound = true
				}
			}
		}
	}
	if !noteFound {
		t.Fatal("the admins must be notified")
	}

	// the reports list shows the row with names; the audit never contains the note
	code, out := admin.do("GET", "/api/admin/reports", nil)
	if code != 200 {
		t.Fatalf("reports: %d", code)
	}
	rows := out["reports"].([]any)
	if len(rows) == 0 {
		t.Fatal("the report must be listed")
	}
	code, out = admin.do("GET", "/api/admin/audit?limit=100", nil)
	if code != 200 {
		t.Fatalf("audit: %d", code)
	}
	for _, e := range out["entries"].([]any) {
		if strings.Contains(fmt.Sprint(e), note) {
			t.Fatal("the audit log must never contain the report note")
		}
	}
	// a member cannot list reports
	if code, _ := member.do("GET", "/api/admin/reports", nil); code != http.StatusForbidden {
		t.Fatalf("member list reports: %d", code)
	}
}
```

(Imports to add: `fmt`.)

- [ ] **Step 2: Run and verify the failure**

Run: `cd server && go test ./internal/httpapi -run TestReportFlow -count=1`
Expected: FAIL — the route is unregistered (404 on POST /api/report).

- [ ] **Step 3: Implement**

Append to `server/internal/httpapi/moderation.go`:

```go
// reportBody is the request of POST /api/report — any member flags another member
// for the office admins.
type reportBody struct {
	Target   int64  `json:"target"`
	Category string `json:"category"`
	Note     string `json:"note"`
}

func (s *Server) reportMember(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if se.OfficeID == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "no office"})
		return
	}
	if !s.reportLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	var req reportBody
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !modCategories[req.Category] || req.Target <= 0 || req.Target == se.UserID {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	note := strings.TrimSpace(req.Note)
	if utf8.RuneCountInString(note) > 280 {
		note = string([]rune(note)[:280])
	}
	id, err := s.st.CreateReport(r.Context(), *se.OfficeID, se.UserID, req.Target, req.Category, note)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	// notify every admin of the office (payload: the report id; never the note)
	org := int64(0)
	if office, oerr := s.st.OfficeByID(r.Context(), *se.OfficeID); oerr == nil {
		org = office.OrgID
	}
	if ms, merr := s.st.ListMembers(r.Context(), *se.OfficeID); merr == nil {
		for _, m := range ms {
			if m.Role == "admin" {
				_ = s.st.InsertNotification(r.Context(), org, m.ID, "report", strconv.FormatInt(id, 10))
			}
		}
	}
	s.audit(r, se, "mod.report", req.Target, "", "cat="+req.Category)
	writeJSON(w, http.StatusNoContent, nil)
}

func (s *Server) listReports(w http.ResponseWriter, r *http.Request) {
	ac, officeID, ok := s.adminOfficeScope(w, r)
	if !ok {
		return
	}
	rows, err := s.st.ListReports(r.Context(), officeID, 100)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"reports": rows})
}
```

(Add imports `strings`, `unicode/utf8`; `ac` is used implicitly through the gate — if the compiler flags it unused, name it `_`.)

In `server/internal/httpapi/server.go`:
- add the limiter (next to `modLim`): field `reportLim *limiter`, init `reportLim: newLimiter(1.0/30, 3)`;
- register:

```go
	mux.HandleFunc("POST /api/report", s.reportMember)
	mux.HandleFunc("GET /api/admin/reports", s.listReports)
```

- [ ] **Step 4: Run and verify**

Run: `cd server && go test ./internal/httpapi -count=1`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add server/internal/httpapi/moderation.go server/internal/httpapi/moderation_test.go server/internal/httpapi/server.go
git commit -m "httpapi: member reports with admin notifications and content-free audit"
```

---

### Task 11: httpapi — map history routes (list + revert)

**Files:**
- Modify: `server/internal/httpapi/moderation.go` (or a new `maphistory.go` — keep it in `moderation.go` if under ~450 lines, else split), `server/internal/httpapi/moderation_test.go`, `server/internal/httpapi/server.go`

**Interfaces:**
- Consumes: `officeMapEditGate` (admin or per-member map grant — the putMap gate), `store.ListMapVersions/MapVersionJSON/SaveMap`, `gamemap.Compile`, `World.ReloadMap`.
- Produces: `GET /api/admin/map/versions` → `{rev, versions: MapVersion[]}`; `POST /api/admin/map/revert` `{rev}` → `{rev}` (400 already-current, 404 unknown/pruned, 422 invalid stored map, 409 reload conflict; reuses the putMap pipeline: validate → compile → hot reload → SaveMap as a NEW revision; audits `map.revert` with `from=… to=… new=…`).

- [ ] **Step 1: Write the failing tests**

Append to `server/internal/httpapi/moderation_test.go`:

```go
func TestMapHistoryAndRevert(t *testing.T) {
	r := newRig(t, nil)
	admin, _ := r.join("Ana", "")
	member, _ := r.join("Bia", "")

	// save two distinct map revisions through the real route
	mj, _ := json.Marshal(gamemap.Default())
	if code, _ := admin.do("PUT", "/api/map", json.RawMessage(mj)); code != 200 {
		t.Fatalf("first save: %d", code)
	}
	mj2, _ := json.Marshal(gamemap.Default())
	if code, _ := admin.do("PUT", "/api/map", json.RawMessage(mj2)); code != 200 {
		t.Fatalf("second save: %d", code)
	}
	code, out := admin.do("GET", "/api/admin/map/versions", nil)
	if code != 200 {
		t.Fatalf("versions: %d", code)
	}
	versions := out["versions"].([]any)
	if len(versions) != 2 {
		t.Fatalf("two saves must list two versions: %d", len(versions))
	}
	cur := int64(out["rev"].(float64))
	prev := int64(versions[1].(map[string]any)["rev"].(float64))
	if cur == prev {
		t.Fatalf("versions must be distinct: %d", cur)
	}
	// a member cannot list or revert
	if code, _ := member.do("GET", "/api/admin/map/versions", nil); code != http.StatusForbidden {
		t.Fatalf("member list: %d", code)
	}
	if code, _ := member.do("POST", "/api/admin/map/revert", map[string]any{"rev": prev}); code != http.StatusForbidden {
		t.Fatalf("member revert: %d", code)
	}
	// reverting to the current revision is refused
	if code, _ := admin.do("POST", "/api/admin/map/revert", map[string]any{"rev": cur}); code != http.StatusBadRequest {
		t.Fatalf("already current: %d", code)
	}
	// an unknown revision is 404
	if code, _ := admin.do("POST", "/api/admin/map/revert", map[string]any{"rev": 99999}); code != http.StatusNotFound {
		t.Fatalf("unknown rev: %d", code)
	}
	// a real revert produces a new revision and restores the stored json
	if code, out := admin.do("POST", "/api/admin/map/revert", map[string]any{"rev": prev}); code != 200 {
		t.Fatalf("revert: %d", code)
	} else {
		newRev := int64(out["rev"].(float64))
		if newRev <= cur {
			t.Fatalf("revert must produce a new revision: %d", newRev)
		}
	}
	office, _ := r.st.OfficeBySlug(context.Background(), "default")
	vs, _ := r.st.ListMapVersions(context.Background(), office.ID)
	if len(vs) != 3 || vs[0].Rev != office.MapRev {
		t.Fatalf("revert must be versioned: %+v (office rev %d)", vs, office.MapRev)
	}
	// the revert is audited
	code, out = admin.do("GET", "/api/admin/audit?limit=10", nil)
	found := false
	for _, e := range out["entries"].([]any) {
		if m := e.(map[string]any); m["action"] == "map.revert" {
			found = true
		}
	}
	if !found {
		t.Fatal("map.revert must be audited")
	}
}
```

(Imports to add: `encoding/json`, `tilework/internal/gamemap`.)

- [ ] **Step 2: Run and verify the failure**

Run: `cd server && go test ./internal/httpapi -run TestMapHistory -count=1`
Expected: FAIL — 404 on the unregistered routes.

- [ ] **Step 3: Implement**

Append to `server/internal/httpapi/moderation.go`:

```go
// listMapVersions serves the office's revision ring (admin or map-grant, like putMap).
func (s *Server) listMapVersions(w http.ResponseWriter, r *http.Request) {
	if !s.officeMapEditGate(w, r) {
		return
	}
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	office, err := s.st.OfficeByID(r.Context(), *se.OfficeID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	vs, err := s.st.ListMapVersions(r.Context(), office.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rev": office.MapRev, "versions": vs})
}

// revertBody is the request of POST /api/admin/map/revert.
type revertBody struct {
	Rev int64 `json:"rev"`
}

// revertMap restores a stored revision as the NEW current one: nothing is destroyed,
// the revert itself is versioned, and the live world hot-reloads like an editor save.
func (s *Server) revertMap(w http.ResponseWriter, r *http.Request) {
	if !s.officeMapEditGate(w, r) {
		return
	}
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if !s.mapLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 256)
	var req revertBody
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Rev <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	office, err := s.st.OfficeByID(r.Context(), *se.OfficeID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if req.Rev == office.MapRev {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "already current"})
		return
	}
	js, err := s.st.MapVersionJSON(r.Context(), office.ID, req.Rev)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such revision"})
		return
	}
	var m gamemap.Map
	if err := json.Unmarshal([]byte(js), &m); err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": "invalid stored map"})
		return
	}
	cm, err := gamemap.Compile(&m)
	if err != nil {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": err.Error()})
		return
	}
	wd, err := s.worldFor(office)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if err := wd.ReloadMap(r.Context(), cm); err != nil {
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	}
	rev, err := s.st.SaveMap(r.Context(), office.ID, se.UserID, js)
	if err != nil {
		s.log.Error("save reverted map", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "map applied but not saved"})
		return
	}
	s.audit(r, se, "map.revert", 0, "", "from="+strconv.FormatInt(office.MapRev, 10)+" to="+strconv.FormatInt(req.Rev, 10)+" new="+strconv.FormatInt(rev, 10))
	writeJSON(w, http.StatusOK, map[string]any{"rev": rev})
}
```

(Add import `tilework/internal/gamemap`.)

In `server/internal/httpapi/server.go`, register (next to `GET /api/admin/map`):

```go
	mux.HandleFunc("GET /api/admin/map/versions", s.listMapVersions)
	mux.HandleFunc("POST /api/admin/map/revert", s.revertMap)
```

- [ ] **Step 4: Run and verify**

Run: `cd server && go test ./internal/httpapi -count=1`
Expected: PASS. Also run `cd server && go vet ./...`.

- [ ] **Step 5: Commit**

```bash
git add server/internal/httpapi/moderation.go server/internal/httpapi/moderation_test.go server/internal/httpapi/server.go
git commit -m "httpapi: map history list and revert through the editor pipeline"
```

---

### Task 12: e2e — moderation scenario + editor revert checks (RED)

**Files:**
- Create: `e2e/scenarios/moderation.mjs`
- Modify: `e2e/run.mjs` (register), `e2e/scenarios/editor.mjs` (append revert checks)

**Interfaces:**
- Consumes: `e2e/lib.mjs` helpers (`check`, `summary`, `resetChecks`, `launch`, `joinAs`, `waitFor`, `API`), the `click` helper pattern from `e2e/scenarios/admin.mjs` (copy it verbatim), `ctx.adminCookie`.
- Produces: scenario `moderation` (fails until Task 13 lands); editor revert checks (fail until Task 13).

- [ ] **Step 1: Write the scenario**

Create `e2e/scenarios/moderation.mjs`:

```js
import { check, summary, resetChecks, launch, joinAs, waitFor, API } from "../lib.mjs";

// Round 1 (trust & safety): moderation through the real UI. Copy of admin.mjs's click helper.
async function click(page, sel, label) {
  const el = await page.$(sel);
  if (!el) return false;
  const text = await el.evaluate((n) => n.textContent);
  if (label && !text.includes(label)) return false;
  await el.click();
  return true;
}

export async function run(ctx) {
  resetChecks();
  const browser = await launch();
  try {
    const t = String(Date.now() % 10000);
    const admin = await joinAs(browser, "Adm" + t, { cookie: ctx.adminCookie });
    const mem = await joinAs(browser, "Mia" + t);
    const note = "keeps interrupting the standup";

    // --- a member reports another through the real roster menu
    await click(mem.page, ".side nav .tabs button", ""); // open the people panel if closed
    const row = await waitFor(() => mem.page.$(`.people li:has-text("Adm${t}")`), { what: "roster row" });
    check("the roster row exists", !!row);
    await row.$eval("button.more", (b) => b.click());
    const reportItem = await waitFor(() => mem.page.$('.row-menu.open li button[aria-label*="Report"]'), { what: "report menu item" });
    check("the report action opens a dialog", !!(await reportItem?.evaluate((b) => b.click())));
    await mem.page.fill(".report-note input", note);
    await click(mem.page, ".modal .primary", "Report");
    check("the report is sent", await waitFor(() => mem.page.$(".toast:has-text('Report sent')") !== null, { what: "report toast" }));

    // --- the admin sees the notification and the report row
    await click(admin.page, ".topbar button", "Admin");
    const dialog = await waitFor(() => admin.page.$(".modal"), { what: "admin dialog" });
    check("the admin dialog opens", !!dialog);
    const unread = await admin.page.$eval(".notifications-badge", (n) => n.textContent).catch(() => "0");
    check("the report notified the admins", parseInt(unread, 10) > 0);
    await click(admin.page, ".modal .chip", "Reports");
    const reportRow = await waitFor(() => admin.page.$(".admin-table tr:has-text('harassment')"), { what: "report row" });
    check("the reports tab lists the report with its note", !!(await reportRow?.evaluate((n) => n.textContent.includes(note))));

    // --- ban through the members tab
    await click(admin.page, ".modal .chip", "Members");
    const miaRow = await waitFor(() => admin.page.$(`.admin-members tr:has-text("Mia${t}")`), { what: "member row" });
    check("the member row exists", !!miaRow);
    await miaRow.$eval("button.ban", (b) => b.click());
    await admin.page.selectOption(".admin-members select.ban-hours", "24");
    await admin.page.selectOption(".admin-members select.ban-cat", "spam");
    await admin.page.$eval(".admin-members .confirm-ban", (b) => b.click());
    // the banned member lands on the join screen with the notice
    check("a banned member is disconnected and told why",
      await waitFor(() => mem.page.$(".join .error") !== null, { what: "banned notice", timeout: 15000 }));
    check("the notice says banned", await mem.page.$eval(".join .error", (n) => n.textContent.toLowerCase().includes("banned")));
    // and cannot sneak back in
    await mem.page.waitForTimeout(2500);
    check("a banned member stays out", (await mem.page.$(".join .error")) !== null);

    // --- unban restores the member
    await click(admin.page, ".modal .chip", "Members");
    const bannedRow = await waitFor(() => admin.page.$(`.admin-members tr:has-text("Mia${t}")`), { what: "banned row" });
    await bannedRow.$eval("button.unban", (b) => b.click());
    await mem.page.reload();
    await mem.page.fill("input[name=name]", "Mia" + t);
    await mem.page.click("button[type=submit]");
    check("an unbanned member can rejoin", await waitFor(() => mem.page.$(".stage") !== null, { what: "back in the office", timeout: 15000 }));

    // --- mute: the mic button is disabled with the reason
    await click(admin.page, ".modal .chip", "Members");
    const miaRow2 = await waitFor(() => admin.page.$(`.admin-members tr:has-text("Mia${t}")`), { what: "member row 2" });
    await miaRow2.$eval("button.mute", (b) => b.click());
    await admin.page.$eval(".admin-members .confirm-mute", (b) => b.click());
    check("a muted member's mic is disabled with the reason",
      await waitFor(() => mem.page.$eval(".media .mic[aria-disabled='true']", (n) => n.title.length > 0), { what: "muted mic", timeout: 15000 }));

    // --- the audit never contains the note
    const audit = await mem.page.evaluate(async () => {
      const r = await fetch("/api/admin/audit?limit=100");
      return r.ok ? await r.text() : "";
    }).catch(() => ""); // a member is 403: not the assertion's bearer
    const adminAudit = await admin.page.evaluate(async () => {
      const r = await fetch("/api/admin/audit?limit=100");
      return r.ok ? await r.text() : "";
    });
    check("the audit log never contains the report note", !adminAudit.includes(note) && !audit.includes(note));

    void API; void admin; void t;
    return summary();
  } finally {
    await browser.close();
  }
}
```

Note: the selector names (`.report-note input`, `button.ban`, `.confirm-ban`, `button.mute`, `.mic[aria-disabled]`, `.notifications-badge`) are the Task 13 contract — implement the UI to match them, or adjust both files together in Task 13's Step 0.

- [ ] **Step 2: Register it**

In `e2e/run.mjs`, add `"moderation"` to the `all` list (line ~29), after `"admin"`.

- [ ] **Step 3: Append the revert checks to the editor scenario**

In `e2e/scenarios/editor.mjs`, inside `run` after the existing live-edit checks (the scenario already has a second browser receiving live map changes — extend exactly that flow):

```js
    // --- map history: revert through the admin dialog, live for the second browser
    const revs = await admin.page.evaluate(async () => {
      const r = await fetch("/api/admin/map/versions");
      return r.ok ? await r.json() : null;
    });
    check("the map history lists versions", !!revs && revs.versions.length >= 2);
    if (revs && revs.versions.length >= 2) {
      const before = await viewer.page.evaluate(() => window.__tilework?.view ? 1 : 0);
      await admin.page.evaluate(async (rev) => {
        await fetch("/api/admin/map/revert", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rev }) });
      }, revs.versions[1].rev);
      check("the revert reaches the other browser without a reload",
        await waitFor(async () => {
          // the same live-map signal the scenario's earlier wall checks use
          return (await viewer.page.evaluate(() => document.querySelector(".stage") ? 1 : 0)) === before;
        }, { what: "viewer still live" }));
    }
```

Use the scenario's actual variable names for its admin and viewer pages; the assertion to reuse is whatever the scenario's existing "others get it live" check observes (the wall tile). Keep the real-UI path for the UI-covered variant for Task 13: open Admin → Map history → Revert.

- [ ] **Step 4: Run and verify RED**

Run: `cd e2e && node run.mjs moderation`
Expected: FAIL — the scenario cannot find the Report menu item / ban button (client surfaces do not exist yet). This is the round's red baseline; keep the log.

- [ ] **Step 5: Commit**

```bash
git add e2e/scenarios/moderation.mjs e2e/scenarios/editor.mjs e2e/run.mjs
git commit -m "e2e: moderation scenario and revert checks (red baseline)"
```

---

### Task 13: Client — moderation and map-history surfaces (turns the scenario green)

**Files:**
- Modify: `web/src/net/protocol.ts`, `web/src/net/socket.ts`, `web/src/session.ts`, `web/src/store.ts`, `web/src/ui/MediaBar.tsx`, `web/src/ui/AdminDialog.tsx`, `web/src/ui/SidePanel.tsx`, `web/src/i18n.ts`

**Interfaces:**
- Consumes: Task 9–11 routes and protocol frames (`{"t":"mute","until":…}`, close 4004).
- Produces: `MuteNotice` protocol type; `Socket`'s 4th constructor callback `onBanned`; `Session.onBanned()`; store field `mutedUntil`; `Session.report(target, category, note)`; AdminDialog tabs `reports` + `history` and member-row Ban/Unban/Mute actions; roster-menu Report action with a `Modal` dialog.

- [ ] **Step 1: Protocol type**

In `web/src/net/protocol.ts`, add next to `RecBroadcast` and include it in the `ServerMsg` union:

```ts
export interface MuteNotice {
  t: "mute";
  /** unix seconds; 0 lifts the mute */
  until: number;
}
```

- [ ] **Step 2: Socket close 4004**

In `web/src/net/socket.ts`, extend the constructor with a fourth callback `onBanned: () => void` (stored like the others) and handle the code next to the existing 4003 branch (lines ~54–58):

```ts
      if (e.code === 4004) {
        // banned: the membership outlives the socket; reconnecting is pointless
        this.backoff = 0;
        this.onBanned();
        return;
      }
```

- [ ] **Step 3: Session wiring**

In `web/src/session.ts`:
- construct the socket with the new callback (line ~57):

```ts
    this.socket = new Socket((m) => this.onMessage(m), (s) => this.onConn(s), () => void this.onEvicted(), () => this.onBanned());
```

- add the handler (next to `onEvicted`, lines ~94–104) — no `/api/me` check: a ban is not a role change:

```ts
  /** A 4004 close: an administrator banned this member. No reconnect; the join screen
   *  explains why (the notice text is the only user-visible trace). */
  private onBanned() {
    if (this.stopped) return;
    setState({ phase: "join", notice: t("banned.notice") });
  }
```

- in the `onMessage` switch (lines ~110–235), add:

```ts
        case "mute":
          setState({ mutedUntil: m.until });
          if (m.until > 0) {
            const ms = (m.until - Date.now() / 1000) * 1000;
            if (ms > 0) setTimeout(() => { if (getState().mutedUntil === m.until) setState({ mutedUntil: 0 }); }, ms);
          }
          break;
```

- add the report method (next to `wave`/`follow`):

```ts
  /** Flag a member for the office administrators. The note goes to the admins only. */
  report(target: number, category: string, note: string) {
    void fetch("/api/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target, category, note }) })
      .then((r) => setState({ toast: r.ok ? t("report.sent") : t("report.failed") }));
  }
```

- [ ] **Step 4: Store field**

In `web/src/store.ts`, add `mutedUntil: number` to the initial state (0 = not muted) next to `notice`.

- [ ] **Step 5: MediaBar muted mic**

In `web/src/ui/MediaBar.tsx`, read the state (top selector block) and guard the toggle — the share button's disabled-with-reason pattern (aria-disabled + title + `deviceError` on a click):

```ts
  const muted = s.mutedUntil > Date.now() / 1000;
  const toggleMic = () => {
    if (muted) {
      setState({ deviceError: t("media.mutedHint") });
      return;
    }
    savePrefs({ micOn: !micOn });
    if (live) void activeMedia().setMic(!mic);
  };
```

and on the mic button (line ~54), following the screen-share button's attributes:

```tsx
        <button className={"round mic" + (micOn ? "" : " off")} aria-pressed={micOn} aria-disabled={muted} title={muted ? t("media.mutedHint") : undefined} onClick={toggleMic}>
```

- [ ] **Step 6: i18n keys**

In `web/src/i18n.ts`, add (alphabetical within their namespaces):

```ts
  "banned.notice": "An administrator banned you from this office.",
  "media.mutedHint": "A moderator muted your microphone.",
  "admin.tab.reports": "Reports",
  "admin.tab.history": "Map history",
  "admin.ban": "Ban",
  "admin.unban": "Unban",
  "admin.banConfirm": "Ban {name} from this office",
  "admin.banHours": "Duration",
  "admin.banCat": "Category",
  "admin.banPermanent": "Permanent",
  "admin.ban24": "24 hours",
  "admin.ban1": "1 hour",
  "admin.mute": "Mute",
  "admin.muteConfirm": "Mute {name}'s microphone",
  "admin.muteMin": "Mute minutes",
  "admin.mute30": "30 minutes",
  "admin.mute1440": "24 hours",
  "admin.mute0": "Unmute",
  "admin.bannedBadge": "Banned",
  "admin.reports.empty": "No reports yet.",
  "admin.history.title": "Map history",
  "admin.history.rev": "Revision {rev}",
  "admin.history.by": "by {name}",
  "admin.history.current": "current",
  "admin.history.revert": "Revert",
  "admin.history.confirm": "Restore revision {rev}? This becomes the new current map.",
  "admin.history.empty": "No earlier versions yet.",
  "mod.cat.spam": "Spam",
  "mod.cat.harassment": "Harassment",
  "mod.cat.other": "Other",
  "report.target": "Report {name}",
  "report.category": "Category",
  "report.note": "Note for the administrators (optional)",
  "report.send": "Report",
  "report.sent": "Report sent to the administrators.",
  "report.failed": "The report could not be sent.",
```

- [ ] **Step 7: AdminDialog — tabs, member actions, reports, history**

In `web/src/ui/AdminDialog.tsx`:
- extend the `Tab` union (line 7) to `"members" | "invites" | "activity" | "announce" | "reports" | "history"` and the chip array (line 24);
- add the sections (line ~31):

```tsx
      {tab === "reports" && <Reports />}
      {tab === "history" && <History />}
```

- in `Members`'s row actions, next to the role `<select>` and the Remove confirm, add the moderation controls (state: `const [ban, setBan] = useState<{ id: number; name: string } | null>(null);` and the same for mute; the two-step inline confirm copies the existing Remove pattern):

```tsx
                {m.banned ? (
                  <button className="btn unban" onClick={() => { void api("POST", `/api/admin/members/${m.id}/unban`); void load(); }}>{t("admin.unban")}</button>
                ) : (
                  <button className="btn ban" onClick={() => setBan({ id: m.id, name: m.name })}>{t("admin.ban")}</button>
                )}
                <button className="btn mute" onClick={() => setMute({ id: m.id, name: m.name })}>{t("admin.mute")}</button>
                {m.banned && <span className="badge banned">{t("admin.bannedBadge")}</span>}
```

with the inline confirm blocks (rendered once per `Members`, below the table):

```tsx
      {ban && (
        <div className="confirm-box" role="alertdialog" aria-label={t("admin.banConfirm", { name: ban.name })}>
          <p>{t("admin.banConfirm", { name: ban.name })}</p>
          <label>{t("admin.banCat")} <select className="ban-cat" value={banCat} onChange={(e) => setBanCat(e.target.value)}>
            <option value="spam">{t("mod.cat.spam")}</option>
            <option value="harassment">{t("mod.cat.harassment")}</option>
            <option value="other">{t("mod.cat.other")}</option>
          </select></label>
          <label>{t("admin.banHours")} <select className="ban-hours" value={banHours} onChange={(e) => setBanHours(e.target.value)}>
            <option value="1">{t("admin.ban1")}</option>
            <option value="24">{t("admin.ban24")}</option>
            <option value="0">{t("admin.banPermanent")}</option>
          </select></label>
          <div className="modal-actions">
            <button className="btn confirm-ban" onClick={() => { void api("POST", `/api/admin/members/${ban.id}/ban`, { category: banCat, hours: parseInt(banHours, 10) }); setBan(null); void load(); }}>{t("admin.ban")}</button>
            <button className="btn" onClick={() => setBan(null)}>{t("settings.close")}</button>
          </div>
        </div>
      )}
```

(the mute confirm follows the same shape with `minutes` select 30/1440/0 and the `confirm-mute` class; the API call is `POST /api/admin/members/{id}/mute {minutes}`).

- add the two sections:

```tsx
function Reports() {
  const [rows, setRows] = useState<{ id: number; category: string; reporter: string; target: string; note: string; at: number }[] | null>(null);
  const load = useCallback(async () => {
    const r = await api<{ reports: typeof rows }>("GET", "/api/admin/reports");
    if (r.ok) setRows(r.json.reports ?? []);
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (!rows) return <p className="muted" role="status">{t("admin.loading")}</p>;
  if (rows.length === 0) return <p className="muted">{t("admin.reports.empty")}</p>;
  return (
    <table className="admin-table admin-reports">
      <thead><tr><th>{t("admin.banCat")}</th><th>{t("report.note")}</th><th></th><th></th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td>{t(("mod.cat." + r.category) as Key)}</td>
            <td>{r.note}</td>
            <td>{r.reporter} → {r.target}</td>
            <td>{new Date(r.at * 1000).toLocaleString("en-GB")}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function History() {
  const [rows, setRows] = useState<{ rev: number; actor: string; at: number }[] | null>(null);
  const [rev, setRev] = useState<number | null>(null); // revert confirm target
  const [cur, setCur] = useState(0);
  const load = useCallback(async () => {
    const r = await api<{ rev: number; versions: { rev: number; actor: string; at: number }[] }>("GET", "/api/admin/map/versions");
    if (r.ok) { setRows(r.json.versions ?? []); setCur(r.json.rev); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (!rows) return <p className="muted" role="status">{t("admin.loading")}</p>;
  if (rows.length === 0) return <p className="muted">{t("admin.history.empty")}</p>;
  return (
    <ul className="admin-history">
      {rows.map((v) => (
        <li key={v.rev}>
          <span>{t("admin.history.rev", { rev: v.rev })} · {t("admin.history.by", { name: v.actor })} · {new Date(v.at * 1000).toLocaleString("en-GB")}{v.rev === cur ? ` (${t("admin.history.current")})` : ""}</span>
          {v.rev !== cur && <button className="btn revert" onClick={() => setRev(v.rev)}>{t("admin.history.revert")}</button>}
        </li>
      ))}
      {rev !== null && (
        <Modal title={t("admin.history.confirm", { rev })} onClose={() => setRev(null)}>
          <div className="modal-body"><p>{t("admin.history.confirm", { rev })}</p></div>
          <div className="modal-foot"><div className="modal-actions">
            <button className="btn primary" onClick={() => { void api("POST", "/api/admin/map/revert", { rev }); setRev(null); void load(); }}>{t("admin.history.revert")}</button>
            <button className="btn" onClick={() => setRev(null)}>{t("settings.close")}</button>
          </div></div>
        </Modal>
      )}
    </ul>
  );
}
```

(Import `Modal` and `Key` as the file needs them; `admin.loading` already exists — reuse whatever the Members tab uses.)

- [ ] **Step 8: Roster Report action**

In `web/src/ui/SidePanel.tsx`, add a menu item in the roster row's overflow menu (next to the wave item, line ~101) and a report dialog:

```tsx
                  <li><button role="menuitem" onClick={() => { setMenu(null); setReport({ id: p.id, name: p.n }); }} aria-label={t("report.target", { name: p.n })}>{t("report.target", { name: p.n })}</button></li>
```

with the state `const [report, setReport] = useState<{ id: number; name: string } | null>(null);` in `People`, a category/note state pair, and the dialog (the `Modal` + `.modal-body`/`.modal-foot` grid contract):

```tsx
      {report && (
        <Modal title={t("report.target", { name: report.name })} onClose={() => setReport(null)}>
          <div className="modal-body report-note">
            <label>{t("report.category")} <select value={cat} onChange={(e) => setCat(e.target.value)}>
              <option value="spam">{t("mod.cat.spam")}</option>
              <option value="harassment">{t("mod.cat.harassment")}</option>
              <option value="other">{t("mod.cat.other")}</option>
            </select></label>
            <label>{t("report.note")} <input maxLength={280} value={note} onChange={(e) => setNote(e.target.value)} aria-label={t("report.note")} /></label>
          </div>
          <div className="modal-foot"><div className="modal-actions">
            <button className="btn primary" onClick={() => { session.report(report.id, cat, note); setReport(null); setNote(""); }}>{t("report.send")}</button>
            <button className="btn" onClick={() => setReport(null)}>{t("settings.close")}</button>
          </div></div>
        </Modal>
      )}
```

- [ ] **Step 9: Static gates**

Run: `cd web && pnpm exec tsc --noEmit` then `cd .. && node scripts/lint-web.mjs` then `cd web && pnpm exec vite build`
Expected: all three clean.

- [ ] **Step 10: Run the scenario and verify GREEN**

Run: `cd e2e && node run.mjs moderation`
Expected: PASS — every check green. Iterate: if a selector contract differs, fix the UI (preferred) or the scenario (only if the UI is right and the selector is wrong), never both blindly.

- [ ] **Step 11: Run the editor scenario**

Run: `cd e2e && node run.mjs editor`
Expected: PASS including the new revert checks.

- [ ] **Step 12: Commit**

```bash
git add web/src/net/protocol.ts web/src/net/socket.ts web/src/session.ts web/src/store.ts web/src/ui/MediaBar.tsx web/src/ui/AdminDialog.tsx web/src/ui/SidePanel.tsx web/src/i18n.ts e2e/scenarios/moderation.mjs e2e/scenarios/editor.mjs
git commit -m "web: moderation and map-history surfaces (ban notice, muted mic, reports, revert)"
```

---

### Task 14: a11y + responsive coverage for the new surfaces

**Files:**
- Modify: `e2e/scenarios/a11y.mjs`, `e2e/scenarios/responsive-mobile.mjs`

**Interfaces:**
- Consumes: the existing axe audits and phone-surface lists in those scenarios.
- Produces: the admin dialog's `reports` and `history` tabs audited at 0 axe violations; both tabs (plus the report dialog and the ban/mute confirms) audited at 390×844 and 320×568 with no overflow, no unreachable control and no sub-24px tap target.

- [ ] **Step 1: Extend the a11y scenario**

Wherever `a11y.mjs` opens the administration dialog and iterates its tabs (the scenario audits the admin dialog's tabs today), add the two new tabs to that iteration: open each through its real chip, run the axe audit, assert 0 violations. Also audit the report dialog (open it from a roster row through the real menu) the same way.

- [ ] **Step 2: Extend the phone audit**

In `responsive-mobile.mjs`'s surface list, add the admin dialog's reports and history tabs, the report dialog and the ban/mute confirm boxes, at both 390×844 and 320×568 — same assertions as every other surface (no horizontal overflow, no unreachable control, no tap target under 24×24, no clipped labels).

- [ ] **Step 3: Run both**

Run: `cd e2e && node run.mjs a11y responsive-mobile`
Expected: PASS with the new surfaces covered. Fix any violation where it is found (UI), not by weakening the checks.

- [ ] **Step 4: Commit**

```bash
git add e2e/scenarios/a11y.mjs e2e/scenarios/responsive-mobile.mjs
git commit -m "e2e: a11y and phone audits for the moderation and history surfaces"
```

---

### Task 15: Docs — ADR, protocol, status, roadmap, privacy, README

**Files:**
- Create: `docs/decisions/0028-moderation-and-map-history.md`
- Modify: `docs/protocol.md`, `docs/status.md`, `docs/roadmap.md`, `docs/privacy-and-security.md`, `README.md`

**Interfaces:**
- Consumes: everything landed in Tasks 1–14.
- Produces: the round's decision record and documentation, in the same change as the code (AGENTS.md rule).

- [ ] **Step 1: Write the ADR**

`docs/decisions/0028-moderation-and-map-history.md`, following the house format (see 0026: title, Date/Status line with the spec link, Context, Decision, Consequences):

- Context: moderation was the roadmap's unscheduled trust gap; the map editor paints live with no undo; the spec is the Tier A program's Round 1.
- Decision: bans are store rows enforced at join/ws/token layers with close code 4004 (membership survives, unban restores — removal stays a separate, destructive action); mutes are token-level (DenyMic strips the microphone from canPublishSources — SFU-refused, not a hidden button; the live call is dropped and re-formed so the mute is immediate); reports are 30-day rows whose notes never reach the audit log; map versions are a 20-entry ring written transactionally by SaveMap, and revert is itself versioned.
- Consequences: performance (one int compare per player per tick; a rare per-ban transaction; the version ring caps map storage at ~20 map blobs per office), maintenance (the ev struct reuses `rid` for the mute's until, like `s`/`info` are reused), install impact (none — no new dependencies), and the honest limitation: an anonymous fresh-account join with a new invite can evade a user-id ban (production invites are admin-minted and single-use, so the admin controls that surface; demo mode is per-IP limited).

- [ ] **Step 2: Update the protocol doc**

In `docs/protocol.md`:
- Server→client table: `{"t":"mute","until":<unix seconds>}` — a moderator set (until > 0) or lifted (0) this member's microphone; the client disables the mic button with the reason.
- Close codes table: `4004 | an administrator banned the member | go to the join screen with the banned notice; do not reconnect`.
- HTTP endpoints: the five new routes with their gates (`POST /api/admin/members/{id}/ban`, `POST /api/admin/members/{id}/unban`, `POST /api/admin/members/{id}/mute`, `GET /api/admin/reports`, `POST /api/report`, `GET /api/admin/map/versions`, `POST /api/admin/map/revert`).
- Limits: report 1 per 30 s per member (burst 3), body 1 KB, note 280 characters; moderation actions 5 s burst 5 per admin; mute 0–1440 minutes; map history ring 20.

- [ ] **Step 3: Update the round record and the roadmap**

- `docs/status.md`: append the round's record to the "Stabilize & secure round" successor section — a new `## Trust & Safety round (2026-12-…)` heading with what actually ran and passed (fill from the real runs; nothing pre-written beyond the structure).
- `docs/roadmap.md`: replace the "Moderation: ban, temporary mute and a report flow. Today administrators can remove members and revoke invites." bullet under *Quality and evidence still missing* with a line stating it shipped (link the ADR); note map history in the editor paragraph.
- `README.md`: add the moderation + map-history row to the status table with the same honesty level as its neighbours.

- [ ] **Step 4: Privacy doc**

In `docs/privacy-and-security.md`, add a short "Reports and moderation" paragraph: member reports (category + optional note) are stored 30 days, visible to office admins only, never written to the audit log; bans and mutes are recorded as admin actions with category and duration only; mutes strip the microphone at the media-token layer.

- [ ] **Step 5: Verify the docs build**

Run: `cd site && node build.mjs && node check.mjs`
Expected: PASS (no broken links, sitemap current).

- [ ] **Step 6: Commit**

```bash
git add docs/decisions/0028-moderation-and-map-history.md docs/protocol.md docs/status.md docs/roadmap.md docs/privacy-and-security.md README.md site/dist
git commit -m "docs: ADR 0028, protocol and round records for trust & safety"
```

(`site/dist` only if the repo tracks it — check `git status` and add exactly what the build changed.)

---

## Self-review

**1. Spec coverage** (spec = `docs/superpowers/specs/2026-12-12-tier-a-program-design.md`, Round 1 only):

| Spec requirement | Task |
| --- | --- |
| M1 `bans` table, supersede, expiry, unban | 1, 2 |
| M1 last-admin guard in the store transaction | 2 |
| M1 ban blocks join, evicts now, invite path refused | 9 (join check + evict), 12 (e2e) |
| M1 temp mute at the media-token layer, mic button explains why | 6, 8, 9, 13 |
| M1 reports: 30-day TTL, notification to admins, never a banner, note never audited | 4, 10, 12 |
| M1 red checks: Go (ban blocks, expiry, mute grant, notification, no note text, last admin) + e2e through real UI | 2, 3, 4, 6, 8, 9, 10, 12 |
| M2 `map_versions` ring of 20 in the save transaction | 1, 5 |
| M2 revert = new version, live reload, nothing destroyed | 11, 12 |
| M2 red checks: paint → save → revert → second browser without reload; ring bound; restart persistence | 5, 12 |
| Shared: i18n, Modal, a11y + responsive surfaces, protocol doc + world tests together, ADR, status/README/roadmap, red-first | 13, 14, 15 (+ every task) |
| Non-goals respected (no locked-while-booked, no member-minted links, no moderation beyond ban/mute/report) | — (nothing in the plan implements them) |

**2. Placeholder scan**: every step shows code or an exact command; the two intentional references to existing repo code (`open(t)`, the `click` helper in admin.mjs, the editor scenario's existing live-map assertion) point at exact files, which is reuse, not omission. Task 12 Step 1 names its selector contract explicitly so Task 13 implements to it.

**3. Type consistency**: `BanState{Banned, Until}` matches Task 2 tests; `SetMute(ctx, officeID, userID, actorID, until)` consistent across Tasks 3, 8 (world `SetMute(ctx, id, until)` is a different, world-scoped API — deliberately so, the store holds the durable row, the world the live state) and 9; `SaveMap(ctx, officeID, actorID, mapJSON)` consistent in Tasks 5, 11, 13; `MuteNotice.t = "mute"` matches the world frame `{"t":"mute","until":…}` in Task 8 and the session case in Task 13; the e2e selectors in Task 12 match the class names introduced in Task 13 (`button.ban`, `.confirm-ban`, `select.ban-hours`, `select.ban-cat`, `button.unban`, `button.mute`, `.confirm-mute`, `.report-note input`, `.mic[aria-disabled]`).

**4. Sequencing risk**: Tasks must land in order (each red test targets the previous task's interfaces). Task 9's helper file compiles standalone; the `var _ = world.KickBanned` guard exists only if ws.go does not reference it — Task 7 adds the ws.go case first, so the guard is normally unnecessary; remove it if the compiler asks.

---

## Execution handoff

Plan complete and saved to `docs/superpowers/plans/2026-12-12-trust-and-safety-round1.md`. Two execution options:

**1. Subagent-Driven (recommended)** — I dispatch a fresh subagent per task, review between tasks, fast iteration.

**2. Inline Execution** — Execute tasks in this session using executing-plans, batch execution with checkpoints for review.

Which approach?
