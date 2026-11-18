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
