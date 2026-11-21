package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// Organizations are the tenant root. Every tenancy query is org-scoped by construction:
// handlers resolve an AuthCtx (session → active org → role) and resource IDs are always
// re-validated against that org. Slugs are route identifiers, never authorization inputs.

type Organization struct {
	ID                int64
	Slug              string
	Name              string
	Description       string
	LogoSpec          string
	Status            string // active | suspended | archived
	AllowJoinRequests bool
	OnboardingDone    bool
	OnboardingStep    int
	CreatedBy         int64
	CreatedAt         int64
}

type OrgSummary struct {
	ID     int64  `json:"id"`
	Slug   string `json:"slug"`
	Name   string `json:"name"`
	Role   string `json:"myRole"` // owner | admin | member | guest (matches orgJSON and the client)
	Status string `json:"status"`
}

func scanOrganization(row interface{ Scan(...any) error }) (*Organization, error) {
	o := &Organization{}
	var createdBy sql.NullInt64
	err := row.Scan(&o.ID, &o.Slug, &o.Name, &o.Description, &o.LogoSpec, &o.Status,
		&o.AllowJoinRequests, &o.OnboardingDone, &o.OnboardingStep, &createdBy, &o.CreatedAt)
	if err != nil {
		return nil, err
	}
	o.CreatedBy = createdBy.Int64
	return o, nil
}

const orgColumns = `id, slug, name, description, logo_spec, status, allow_join_requests, onboarding_done, onboarding_step, created_by, created_at`

// CreateOrganization inserts the organization and its owner membership in one transaction.
// The caller must have validated the slug (format + reserved words); a taken slug yields ErrSlugTaken.
func (s *Store) CreateOrganization(ctx context.Context, slug, name, description, logoSpec string, ownerID int64) (*Organization, error) {
	if !ValidSlug(slug) {
		return nil, ErrInvalidSlug
	}
	if strings.TrimSpace(name) == "" {
		return nil, ErrInvalidSlug // reuse: the caller validates the name and maps its own error
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var one int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM organizations WHERE slug=?`, slug).Scan(&one); err == nil {
		return nil, ErrSlugTaken
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	now := time.Now().Unix()
	res, err := tx.ExecContext(ctx, `INSERT INTO organizations(slug,name,description,logo_spec,status,created_by,created_at) VALUES (?,?,?,?, 'active', ?, ?)`,
		slug, name, description, logoSpec, ownerID, now)
	if err != nil {
		if strings.Contains(err.Error(), "organizations.slug") {
			return nil, ErrSlugTaken // a concurrent creator won the unique index
		}
		return nil, err
	}
	id, _ := res.LastInsertId()
	if _, err := tx.ExecContext(ctx, `INSERT INTO organization_members(org_id,user_id,role,joined_at) VALUES (?,?, 'owner', ?)`, id, ownerID, now); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.OrganizationByID(ctx, id)
}

func (s *Store) OrganizationBySlug(ctx context.Context, slug string) (*Organization, error) {
	o, err := scanOrganization(s.DB.QueryRowContext(ctx, `SELECT `+orgColumns+` FROM organizations WHERE slug=?`, slug))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return o, err
}

func (s *Store) OrganizationByID(ctx context.Context, id int64) (*Organization, error) {
	o, err := scanOrganization(s.DB.QueryRowContext(ctx, `SELECT `+orgColumns+` FROM organizations WHERE id=?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return o, err
}

// OrganizationsForUser lists the user's memberships, owner first, then by join time.
func (s *Store) OrganizationsForUser(ctx context.Context, userID int64) ([]OrgSummary, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT o.id, o.slug, o.name, m.role, o.status
FROM organization_members m JOIN organizations o ON o.id = m.org_id
WHERE m.user_id = ?
ORDER BY (m.role = 'owner') DESC, m.joined_at, o.id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []OrgSummary{}
	for rows.Next() {
		var o OrgSummary
		if err := rows.Scan(&o.ID, &o.Slug, &o.Name, &o.Role, &o.Status); err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// FirstOrgOfUser returns the org of the user's earliest membership (login binds the session
// to it so the organization context survives a fresh sign-in).
func (s *Store) FirstOrgOfUser(ctx context.Context, userID int64) (int64, bool) {
	var id int64
	err := s.DB.QueryRowContext(ctx, `SELECT org_id FROM organization_members WHERE user_id=? ORDER BY joined_at, org_id LIMIT 1`, userID).Scan(&id)
	return id, err == nil
}

// OrgRole returns the user's role in the org, or ErrNotFound without a membership.
func (s *Store) OrgRole(ctx context.Context, orgID, userID int64) (string, error) {
	var role string
	err := s.DB.QueryRowContext(ctx, `SELECT role FROM organization_members WHERE org_id=? AND user_id=?`, orgID, userID).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return role, err
}

// SwitchSessionOrg atomically moves one session of this user to another organization after
// checking the organization is active and proving membership.
func (s *Store) SwitchSessionOrg(ctx context.Context, tok string, orgID, userID int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var status string
	if err := tx.QueryRowContext(ctx, `SELECT status FROM organizations WHERE id=?`, orgID).Scan(&status); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if status != "active" {
		return ErrUnavailable
	}
	var one int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM organization_members WHERE org_id=? AND user_id=?`, orgID, userID).Scan(&one); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	// switching organizations also leaves any office behind: an office of the previous
	// organization must never stay bound to the session
	res, err := tx.ExecContext(ctx, `UPDATE sessions SET org_id=?, office_id=NULL WHERE token_hash=? AND user_id=?`, orgID, hashToken(tok), userID)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil || n == 0 {
		return ErrNotFound // no such session for this user
	}
	return tx.Commit()
}

// UpdateOrganization applies the non-nil changes. A slug change is re-validated and re-checked
// for uniqueness inside the transaction.
func (s *Store) UpdateOrganization(ctx context.Context, orgID int64, name, description, logoSpec, slug *string, allowJoinRequests *bool) (*Organization, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if slug != nil {
		if !ValidSlug(*slug) {
			return nil, ErrInvalidSlug
		}
		var one int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM organizations WHERE slug=? AND id<>?`, *slug, orgID).Scan(&one); err == nil {
			return nil, ErrSlugTaken
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE organizations SET slug=? WHERE id=?`, *slug, orgID); err != nil {
			if strings.Contains(err.Error(), "organizations.slug") {
				return nil, ErrSlugTaken // a concurrent rename won the unique index
			}
			return nil, err
		}
	}
	if name != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE organizations SET name=? WHERE id=?`, *name, orgID); err != nil {
			return nil, err
		}
	}
	if description != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE organizations SET description=? WHERE id=?`, *description, orgID); err != nil {
			return nil, err
		}
	}
	if logoSpec != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE organizations SET logo_spec=? WHERE id=?`, *logoSpec, orgID); err != nil {
			return nil, err
		}
	}
	if allowJoinRequests != nil {
		v := 0
		if *allowJoinRequests {
			v = 1
		}
		if _, err := tx.ExecContext(ctx, `UPDATE organizations SET allow_join_requests=? WHERE id=?`, v, orgID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.OrganizationByID(ctx, orgID)
}

// BindSessionOrg fills an account session's organization binding when it is unset. Unlike
// SwitchSessionOrg it never touches the office binding: the /api/me heal uses it to repair
// sessions created before an SSO sign-in carried the org along.
func (s *Store) BindSessionOrg(ctx context.Context, tok string, orgID int64) error {
	res, err := s.DB.ExecContext(ctx, `UPDATE sessions SET org_id=? WHERE token_hash=? AND org_id IS NULL`, orgID, hashToken(tok))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// OrgMemberInfo returns the membership role and the per-member office map-editor grant
// (ErrNotFound without a membership).
func (s *Store) OrgMemberInfo(ctx context.Context, orgID, userID int64) (string, bool, error) {
	var role string
	var flag int
	err := s.DB.QueryRowContext(ctx, `SELECT role, can_edit_map FROM organization_members WHERE org_id=? AND user_id=?`, orgID, userID).Scan(&role, &flag)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, ErrNotFound
	}
	return role, flag != 0, err
}

// SetOrgMemberMapEdit grants or revokes the per-member office map-editor permission.
// Guests can never hold it: the world treats them as restricted.
func (s *Store) SetOrgMemberMapEdit(ctx context.Context, orgID, userID int64, can bool) (string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var name, role string
	if err := tx.QueryRowContext(ctx, `SELECT u.name, om.role FROM organization_members om JOIN users u ON u.id = om.user_id WHERE om.org_id=? AND om.user_id=?`, orgID, userID).Scan(&name, &role); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", ErrNotFound
		}
		return "", err
	}
	if role == "guest" {
		return "", ErrInvalidRole // guests are restricted everywhere; the flag must not widen that
	}
	flag := 0
	if can {
		flag = 1
	}
	if _, err := tx.ExecContext(ctx, `UPDATE organization_members SET can_edit_map=? WHERE org_id=? AND user_id=?`, flag, orgID, userID); err != nil {
		return "", err
	}
	return name, tx.Commit()
}

// SetOrgMemberRole changes an organization member's role. The last administrator cannot be
// demoted (the guard runs inside the transaction per the administration rules).
func (s *Store) SetOrgMemberRole(ctx context.Context, orgID, userID int64, role string) (name, oldRole string, err error) {
	if role != "owner" && role != "admin" && role != "member" && role != "guest" {
		return "", "", ErrInvalidRole
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", "", err
	}
	defer tx.Rollback()
	err = tx.QueryRowContext(ctx, `SELECT u.name, om.role FROM organization_members om JOIN users u ON u.id = om.user_id WHERE om.org_id=? AND om.user_id=?`, orgID, userID).Scan(&name, &oldRole)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", ErrNotFound
	}
	if err != nil {
		return "", "", err
	}
	if oldRole == role {
		return name, oldRole, tx.Commit()
	}
	admin := func(r string) bool { return r == "owner" || r == "admin" }
	if admin(oldRole) && !admin(role) {
		var n int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM organization_members WHERE org_id=? AND role IN ('owner','admin')`, orgID).Scan(&n); err != nil {
			return "", "", err
		}
		if n <= 1 {
			return "", "", ErrLastAdmin
		}
	}
	// demotion to guest clears the map-editor grant (plan §3.3: a stale flag would
	// resurrect the permission on re-promotion)
	if _, err := tx.ExecContext(ctx, `UPDATE organization_members SET role=?, can_edit_map=CASE WHEN ?='guest' THEN 0 ELSE can_edit_map END WHERE org_id=? AND user_id=?`, role, role, orgID, userID); err != nil {
		return "", "", err
	}
	return name, oldRole, tx.Commit()
}

// RemoveOrgMember removes the organization membership, the member's map-editor grant, and
// every session bound to the org or to any of its offices (the client's removal contract
// needs the session gone: /api/me must report authenticated=false). The last administrator
// cannot be removed.
func (s *Store) RemoveOrgMember(ctx context.Context, orgID, userID int64) (name string, err error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	var role string
	err = tx.QueryRowContext(ctx, `SELECT u.name, om.role FROM organization_members om JOIN users u ON u.id = om.user_id WHERE om.org_id=? AND om.user_id=?`, orgID, userID).Scan(&name, &role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	if role == "owner" || role == "admin" {
		var n int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM organization_members WHERE org_id=? AND role IN ('owner','admin')`, orgID).Scan(&n); err != nil {
			return "", err
		}
		if n <= 1 {
			return "", ErrLastAdmin
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id=? AND (org_id=? OR office_id IN (SELECT id FROM offices WHERE org_id=?))`, userID, orgID, orgID); err != nil {
		return "", err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM organization_members WHERE org_id=? AND user_id=?`, orgID, userID); err != nil {
		return "", err
	}
	return name, tx.Commit()
}

// OrgMemberName returns the display name of one organization member.
func (s *Store) OrgMemberName(ctx context.Context, orgID, userID int64) (string, error) {
	var name string
	err := s.DB.QueryRowContext(ctx, `SELECT u.name FROM organization_members om JOIN users u ON u.id = om.user_id WHERE om.org_id=? AND om.user_id=?`, orgID, userID).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return name, err
}

// OrgMemberFull is one row of the Administration member table (guests included: it is the
// management surface, unlike the dashboard's read-only list).
type OrgMemberFull struct {
	ID         int64  `json:"id"`
	Name       string `json:"name"`
	Role       string `json:"role"`
	JoinedAt   int64  `json:"joinedAt"`
	CanEditMap bool   `json:"canEditMap"`
}

// OrgMembersFull lists every organization member for the Administration table.
func (s *Store) OrgMembersFull(ctx context.Context, orgID int64) ([]OrgMemberFull, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT om.user_id, u.name, om.role, om.joined_at, om.can_edit_map
FROM organization_members om JOIN users u ON u.id = om.user_id
WHERE om.org_id = ?
ORDER BY (om.role = 'owner') DESC, (om.role = 'admin') DESC, om.joined_at, om.user_id`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []OrgMemberFull{}
	for rows.Next() {
		var m OrgMemberFull
		var flag int
		if err := rows.Scan(&m.ID, &m.Name, &m.Role, &m.JoinedAt, &flag); err != nil {
			return nil, err
		}
		m.CanEditMap = flag != 0
		out = append(out, m)
	}
	return out, rows.Err()
}

// OrgOfficeIDs lists the ids of the organization's offices (all workspaces).
func (s *Store) OrgOfficeIDs(ctx context.Context, orgID int64) ([]int64, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id FROM offices WHERE org_id=?`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []int64{}
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}
