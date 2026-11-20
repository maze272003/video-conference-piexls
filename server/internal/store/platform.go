package store

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"time"
)

// Platform operations (Phase 9): cross-tenant READ-ONLY queries plus org status flips.
// Every caller must be on the config platform-admin allowlist (enforced in httpapi); the
// store never returns secrets: no password hashes, no recovery codes, no message text.

// PlatformOverview is the platform-wide counter block.
type PlatformOverview struct {
	OrgsActive    int64 `json:"orgsActive"`
	OrgsSuspended int64 `json:"orgsSuspended"`
	Users         int64 `json:"users"`
	Workspaces    int64 `json:"workspaces"`
	JoinRequests  int64 `json:"joinRequests"`
}

func (s *Store) PlatformOverview(ctx context.Context) (*PlatformOverview, error) {
	o := &PlatformOverview{}
	q := `SELECT
		COALESCE(SUM(status='active'),0), COALESCE(SUM(status='suspended'),0),
		(SELECT COUNT(*) FROM users),
		(SELECT COUNT(*) FROM offices WHERE COALESCE(archived,0)=0),
		(SELECT COUNT(*) FROM join_requests WHERE status='pending')
	FROM organizations`
	err := s.DB.QueryRowContext(ctx, q).Scan(&o.OrgsActive, &o.OrgsSuspended, &o.Users, &o.Workspaces, &o.JoinRequests)
	return o, err
}

// PlatformOrg is one directory row.
type PlatformOrg struct {
	ID          int64  `json:"id"`
	Slug        string `json:"slug"`
	Name        string `json:"name"`
	Status      string `json:"status"`
	Members     int64  `json:"members"`
	Workspaces  int64  `json:"workspaces"`
	OwnerEmail  string `json:"ownerEmail"`
	CreatedAt   int64  `json:"createdAt"`
	LastAuditAt int64  `json:"lastAuditAt"`
}

// PlatformOrgs searches organizations by slug/name/owner email (newest first, capped).
func (s *Store) PlatformOrgs(ctx context.Context, query string, limit int) ([]PlatformOrg, error) {
	if limit < 1 || limit > 100 {
		limit = 50
	}
	q := strings.TrimSpace(query)
	like := "%" + strings.ToLower(q) + "%"
	rows, err := s.DB.QueryContext(ctx, `
SELECT o.id, o.slug, o.name, o.status,
  (SELECT COUNT(*) FROM organization_members m WHERE m.org_id=o.id),
  (SELECT COUNT(*) FROM offices w WHERE w.org_id=o.id AND COALESCE(w.archived,0)=0),
  COALESCE((SELECT u.email FROM organization_members m JOIN users u ON u.id=m.user_id
            WHERE m.org_id=o.id AND m.role='owner' ORDER BY m.joined_at LIMIT 1),''),
  o.created_at,
  COALESCE((SELECT MAX(a.created_at) FROM audit_log a WHERE a.org_id=o.id),0)
FROM organizations o
WHERE ?='' OR LOWER(o.slug) LIKE ? OR LOWER(o.name) LIKE ?
  OR LOWER(COALESCE((SELECT u.email FROM organization_members m JOIN users u ON u.id=m.user_id
            WHERE m.org_id=o.id AND m.role='owner' ORDER BY m.joined_at LIMIT 1),'')) LIKE ?
ORDER BY o.id DESC LIMIT ?`, q, like, like, like, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PlatformOrg{}
	for rows.Next() {
		var g PlatformOrg
		if err := rows.Scan(&g.ID, &g.Slug, &g.Name, &g.Status, &g.Members, &g.Workspaces, &g.OwnerEmail, &g.CreatedAt, &g.LastAuditAt); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// PlatformUser is one account row (no secrets).
type PlatformUser struct {
	ID        int64  `json:"id"`
	Email     string `json:"email"`
	Name      string `json:"name"`
	Orgs      int64  `json:"orgs"`
	CreatedAt int64  `json:"createdAt"`
	LastSeen  int64  `json:"lastSeen"`
}

// PlatformUsers searches accounts by email/name (newest first, capped).
func (s *Store) PlatformUsers(ctx context.Context, query string, limit int) ([]PlatformUser, error) {
	if limit < 1 || limit > 100 {
		limit = 50
	}
	q := strings.TrimSpace(query)
	like := "%" + strings.ToLower(q) + "%"
	rows, err := s.DB.QueryContext(ctx, `
SELECT u.id, COALESCE(u.email,''), COALESCE(u.name,''),
  (SELECT COUNT(*) FROM organization_members m WHERE m.user_id=u.id),
  u.created_at,
  COALESCE((SELECT MAX(se.created_at) FROM sessions se WHERE se.user_id=u.id),0)
FROM users u
WHERE ?='' OR LOWER(COALESCE(u.email,'')) LIKE ? OR LOWER(COALESCE(u.name,'')) LIKE ?
ORDER BY u.id DESC LIMIT ?`, q, like, like, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PlatformUser{}
	for rows.Next() {
		var u PlatformUser
		if err := rows.Scan(&u.ID, &u.Email, &u.Name, &u.Orgs, &u.CreatedAt, &u.LastSeen); err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// PlatformAudit tails the cross-organization audit log (details are already safe).
func (s *Store) PlatformAudit(ctx context.Context, before int64, limit int) ([]map[string]any, error) {
	if limit < 1 || limit > 200 {
		limit = 100
	}
	rows, err := s.DB.QueryContext(ctx, `
SELECT a.id, COALESCE(a.org_id,0), COALESCE(a.office_id,0), COALESCE(a.actor_id,0), a.action,
  COALESCE(a.target_id,0), a.target_name, a.detail, a.created_at
FROM audit_log a
WHERE (?=0 OR a.id<?)
ORDER BY a.id DESC LIMIT ?`, before, before, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []map[string]any{}
	for rows.Next() {
		var id, orgID, officeID, actor, target, createdAt int64
		var action, tname, detail string
		if err := rows.Scan(&id, &orgID, &officeID, &actor, &action, &target, &tname, &detail, &createdAt); err != nil {
			return nil, err
		}
		out = append(out, map[string]any{"id": id, "orgId": orgID, "officeId": officeID, "actorId": actor,
			"action": action, "targetId": target, "targetName": tname, "detail": detail, "createdAt": createdAt})
	}
	return out, rows.Err()
}

// SetOrgStatus flips an organization between active and suspended in one transaction and
// writes the platform audit row. Reasons are capped and stored as safe detail text.
func (s *Store) SetOrgStatus(ctx context.Context, orgID int64, status, reason string, by int64) error {
	if status != "active" && status != "suspended" {
		return ErrInvalidRole
	}
	reason = strings.TrimSpace(reason)
	if status == "suspended" && len([]rune(reason)) < 3 {
		return ErrInvalidName // a suspension always carries a human reason
	}
	if len([]rune(reason)) > 300 {
		return ErrInvalidName
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `UPDATE organizations SET status=? WHERE id=?`, status, orgID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	action := "platform.org.reactivate"
	if status == "suspended" {
		action = "platform.org.suspend"
		// sever retained session bindings: a reconnect must not re-admit anybody
		if _, err := tx.ExecContext(ctx, `UPDATE sessions SET office_id=NULL WHERE office_id IN (SELECT id FROM offices WHERE org_id=?)`, orgID); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO audit_log(org_id,office_id,actor_id,action,target_id,target_name,detail,created_at) VALUES (NULL,NULL,?,?,?,'org','reason=' || ?,?)`,
		by, action, orgID, reason, time.Now().Unix()); err != nil {
		return err
	}
	return tx.Commit()
}

// OrgIDBySlugOrID resolves an org reference for platform operations (existence only).
func (s *Store) OrgIDBySlugOrID(ctx context.Context, ref string) (int64, error) {
	var id int64
	var err error
	if n, perr := strconv.ParseInt(ref, 10, 64); perr == nil && n > 0 {
		err = s.DB.QueryRowContext(ctx, `SELECT id FROM organizations WHERE id=?`, n).Scan(&id)
	} else {
		err = s.DB.QueryRowContext(ctx, `SELECT id FROM organizations WHERE slug=?`, ref).Scan(&id)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return 0, ErrNotFound
	}
	return id, err
}

// OrgWorkspaceIndexIDs returns the set of the organization's office ids (eviction input).
func (s *Store) OrgWorkspaceIndexIDs(ctx context.Context, orgID int64) (map[int64]bool, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id FROM offices WHERE org_id=?`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]bool{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}
