// Package store is the persistent layer (SQLite, WAL). Movement is never
// written here: only durable data (identities, memberships, maps, sessions).
package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

type Store struct {
	DB *sql.DB
}

type Office struct {
	ID       int64
	OrgID    int64
	Archived bool  // 0 only for rows created before migration 008 and never touched since
	TeamID   int64 // 0 = organization-wide workspace
	Slug     string
	WsSlug   string // per-(org,team) route slug; falls back to Slug for pre-008 rows
	Name     string
	MapJSON  string
	MapRev   int64
}

type Session struct {
	UserID int64
	// OfficeID is nil until the account has entered an office; OrgID is nil until the account
	// belongs to an organization (phase 2 replaces office binding with org context end to end).
	OfficeID *int64
	OrgID    *int64
	OrgRole  string // owner | admin | member | guest in the active organization; "" without one
	Name     string
	Avatar   json.RawMessage
	Role     string // empty when the session is not bound to an office
	LastX    *float64
	LastY    *float64
}

var ErrNotFound = errors.New("not found")

func Open(path string) (*Store, error) {
	dsn := "file:" + path + "?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=synchronous(NORMAL)&_pragma=foreign_keys(1)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	if err := db.Ping(); err != nil {
		return nil, err
	}
	s := &Store{DB: db}
	if err := s.migrate(); err != nil {
		return nil, fmt.Errorf("migrate: %w", err)
	}
	return s, nil
}

func (s *Store) Close() error { return s.DB.Close() }

func (s *Store) migrate() error {
	if _, err := s.DB.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)`); err != nil {
		return err
	}
	ents, err := migrationsFS.ReadDir("migrations")
	if err != nil {
		return err
	}
	names := make([]string, 0, len(ents))
	for _, e := range ents {
		names = append(names, e.Name())
	}
	sort.Strings(names)
	for _, n := range names {
		var ver int
		if _, err := fmt.Sscanf(n, "%d_", &ver); err != nil {
			return fmt.Errorf("bad migration name %q", n)
		}
		var one int
		err := s.DB.QueryRow(`SELECT 1 FROM schema_migrations WHERE version=?`, ver).Scan(&one)
		if err == nil {
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		body, _ := migrationsFS.ReadFile("migrations/" + n)
		tx, err := s.DB.Begin()
		if err != nil {
			return err
		}
		if _, err := tx.Exec(string(body)); err != nil {
			tx.Rollback()
			return fmt.Errorf("%s: %w", n, err)
		}
		if _, err := tx.Exec(`INSERT INTO schema_migrations(version, applied_at) VALUES (?,?)`, ver, time.Now().Unix()); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

// EnsureOffice returns the office with the slug, creating it with mapJSON if absent.
func (s *Store) EnsureOffice(ctx context.Context, slug, name, mapJSON string) (*Office, error) {
	now := time.Now().Unix()
	// fresh database: the first office bootstraps the installation default organization
	if _, err := s.DB.ExecContext(ctx, `INSERT INTO organizations(slug,name,description,status,created_at) SELECT ?,?,?,'active',? WHERE NOT EXISTS (SELECT 1 FROM organizations)`, slug, name, "", now); err != nil {
		return nil, err
	}
	// the bootstrap organization is legacy-operational (it predates the wizard): its members
	// join the office directly and must never be pushed through onboarding
	if _, err := s.DB.ExecContext(ctx, `UPDATE organizations SET onboarding_step=4, onboarding_done=1 WHERE id=(SELECT MIN(id) FROM organizations) AND onboarding_step=0`); err != nil {
		return nil, err
	}
	if _, err := s.DB.ExecContext(ctx, `INSERT OR IGNORE INTO offices(slug,name,map_json,created_at,org_id,ws_slug) VALUES (?,?,?,?, (SELECT MIN(id) FROM organizations), ?)`, slug, name, mapJSON, now, slug); err != nil {
		return nil, err
	}
	// an office created before migration 008 (org_id NULL) joins the default organization
	if _, err := s.DB.ExecContext(ctx, `UPDATE offices SET org_id=(SELECT MIN(id) FROM organizations) WHERE slug=? AND org_id IS NULL`, slug); err != nil {
		return nil, err
	}
	return s.OfficeBySlug(ctx, slug)
}

func (s *Store) OfficeBySlug(ctx context.Context, slug string) (*Office, error) {
	o := &Office{}
	err := s.DB.QueryRowContext(ctx, `SELECT id,COALESCE(org_id,0),COALESCE(team_id,0),slug,COALESCE(ws_slug,slug),name,map_json,map_rev,COALESCE(archived,0) FROM offices WHERE slug=?`, slug).Scan(&o.ID, &o.OrgID, &o.TeamID, &o.Slug, &o.WsSlug, &o.Name, &o.MapJSON, &o.MapRev, &o.Archived)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return o, err
}

func (s *Store) SaveMap(ctx context.Context, officeID int64, mapJSON string) (int64, error) {
	var rev int64
	err := s.DB.QueryRowContext(ctx, `UPDATE offices SET map_json=?, map_rev=map_rev+1 WHERE id=? RETURNING map_rev`, mapJSON, officeID).Scan(&rev)
	return rev, err
}

// AddMember creates a user and a membership. The first member of an office becomes admin.
func (s *Store) AddMember(ctx context.Context, officeID int64, name string, avatar json.RawMessage, forceRole string) (userID int64, role string, err error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, "", err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	res, err := tx.ExecContext(ctx, `INSERT INTO users(name,avatar_json,created_at) VALUES (?,?,?)`, name, string(avatar), now)
	if err != nil {
		return 0, "", err
	}
	userID, _ = res.LastInsertId()
	role = "member"
	var n int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM memberships WHERE office_id=?`, officeID).Scan(&n); err != nil {
		return 0, "", err
	}
	if n == 0 {
		role = "admin"
	}
	if forceRole != "" {
		role = forceRole
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO memberships(office_id,user_id,role,joined_at) VALUES (?,?,?,?)`, officeID, userID, role, now); err != nil {
		return 0, "", err
	}
	// mirror the membership into the office's organization: the first admin of an org without
	// an owner becomes the owner, admins become org admins, everyone else a member
	var orgID sql.NullInt64
	if err := tx.QueryRowContext(ctx, `SELECT org_id FROM offices WHERE id=?`, officeID).Scan(&orgID); err == nil && orgID.Valid {
		var owners int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM organization_members WHERE org_id=? AND role='owner'`, orgID.Int64).Scan(&owners); err != nil {
			return 0, "", err
		}
		orgRole := "member"
		if role == "admin" {
			orgRole = "admin"
			if owners == 0 {
				orgRole = "owner"
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO organization_members(org_id,user_id,role,joined_at) VALUES (?,?,?,?)`, orgID.Int64, userID, orgRole, now); err != nil {
			return 0, "", err
		}
	}
	return userID, role, tx.Commit()
}

func hashToken(t string) []byte { h := sha256.Sum256([]byte(t)); return h[:] }

// CreateSession returns an opaque bearer token bound to an office; only its SHA-256 is stored.
func (s *Store) CreateSession(ctx context.Context, userID, officeID int64, ttl time.Duration) (string, error) {
	return s.insertSession(ctx, userID, &officeID, ttl)
}

// CreateAccountSession starts a session that is not bound to any office yet.
func (s *Store) CreateAccountSession(ctx context.Context, userID int64, ttl time.Duration) (string, error) {
	return s.insertSession(ctx, userID, nil, ttl)
}

func (s *Store) insertSession(ctx context.Context, userID int64, officeID *int64, ttl time.Duration) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	tok := base64.RawURLEncoding.EncodeToString(raw)
	now := time.Now()
	_, err := s.DB.ExecContext(ctx, `INSERT INTO sessions(token_hash,user_id,office_id,created_at,expires_at) VALUES (?,?,?,?,?)`, hashToken(tok), userID, officeID, now.Unix(), now.Add(ttl).Unix())
	return tok, err
}

// SavePosition persists the last position of a user in one office: legacy default-office
// rows keep writing memberships, organization workspaces write workspace_positions.
func (s *Store) SavePosition(ctx context.Context, officeID, userID int64, x, y float64) error {
	var orgID sql.NullInt64
	if err := s.DB.QueryRowContext(ctx, `SELECT org_id FROM offices WHERE id=?`, officeID).Scan(&orgID); err != nil {
		return err
	}
	if orgID.Valid && orgID.Int64 > 0 {
		return s.SaveWorkspacePosition(ctx, officeID, userID, x, y)
	}
	return s.SaveLastPos(ctx, officeID, userID, x, y)
}

// SetOnboardingStep advances the wizard progress (never goes backwards).
func (s *Store) SetOnboardingStep(ctx context.Context, orgID int64, step int) error {
	// step 4 completes the wizard: keep the 008 boolean in sync
	_, err := s.DB.ExecContext(ctx, `UPDATE organizations SET onboarding_step=MAX(onboarding_step,?), onboarding_done=CASE WHEN ?=4 THEN 1 ELSE onboarding_done END WHERE id=?`, step, step, orgID)
	return err
}

// OnboardingStep reads the wizard progress for the dashboard and the wizard resume logic.
func (s *Store) OnboardingStep(ctx context.Context, orgID int64) (int, error) {
	var step int
	err := s.DB.QueryRowContext(ctx, `SELECT onboarding_step FROM organizations WHERE id=?`, orgID).Scan(&step)
	return step, err
}

// BindSessionOffice attaches an existing session to an office (after joining it) and fills
// the organization context from that office when the session had none.
func (s *Store) BindSessionOffice(ctx context.Context, tok string, officeID int64) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE sessions SET office_id=?, org_id=COALESCE((SELECT org_id FROM offices WHERE id=?), org_id) WHERE token_hash=?`, officeID, officeID, hashToken(tok))
	return err
}

// DeleteSession invalidates one session token (sign out).
func (s *Store) DeleteSession(ctx context.Context, tok string) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash=?`, hashToken(tok))
	return err
}

func (s *Store) LookupSession(ctx context.Context, tok string) (*Session, error) {
	if tok == "" || len(tok) > 128 {
		return nil, ErrNotFound
	}
	var (
		se     Session
		avatar string
	)
	err := s.DB.QueryRowContext(ctx, `
SELECT s.user_id, s.office_id, u.name, u.avatar_json, COALESCE(m.role, ''), m.last_x, m.last_y,
       s.org_id, COALESCE(om.role, '')
FROM sessions s
JOIN users u ON u.id = s.user_id
LEFT JOIN memberships m ON m.user_id = s.user_id AND m.office_id = s.office_id
LEFT JOIN organization_members om ON om.user_id = s.user_id AND om.org_id = s.org_id
WHERE s.token_hash = ? AND s.expires_at > ?`, hashToken(tok), time.Now().Unix()).
		Scan(&se.UserID, &se.OfficeID, &se.Name, &avatar, &se.Role, &se.LastX, &se.LastY,
			&se.OrgID, &se.OrgRole)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	se.Avatar = json.RawMessage(avatar)
	return &se, err
}

func (s *Store) SaveLastPos(ctx context.Context, officeID, userID int64, x, y float64) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE memberships SET last_x=?, last_y=? WHERE office_id=? AND user_id=?`, x, y, officeID, userID)
	return err
}

func (s *Store) UpdateProfile(ctx context.Context, userID int64, name string, avatar json.RawMessage) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE users SET name=?, avatar_json=? WHERE id=?`, name, string(avatar), userID)
	return err
}

func (s *Store) PurgeExpiredSessions(ctx context.Context) error {
	_, err := s.DB.ExecContext(ctx, `DELETE FROM sessions WHERE expires_at < ?`, time.Now().Unix())
	return err
}

// CleanName trims and bounds a display name.
func CleanName(n string) string {
	n = strings.TrimSpace(n)
	r := []rune(n)
	if len(r) > 24 {
		r = r[:24]
	}
	return strings.Map(func(c rune) rune {
		if c < 32 || c == 127 {
			return -1
		}
		return c
	}, string(r))
}

// BackupTo writes a consistent snapshot using VACUUM INTO (works online, in WAL mode).
func (s *Store) BackupTo(ctx context.Context, dest string) error {
	_, err := s.DB.ExecContext(ctx, "VACUUM INTO ?", dest)
	return err
}
