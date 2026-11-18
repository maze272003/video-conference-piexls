package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// Departments are optional groupings inside one organization. They never grant access by
// themselves: every query resolves the department through its organization, and membership
// rows only ever reference users who are already organization members.

type Department struct {
	ID          int64
	OrgID       int64
	Slug        string
	Name        string
	Description string
	CreatedBy   int64
	CreatedAt   int64
}

type DepartmentSummary struct {
	ID          int64  `json:"id"`
	Slug        string `json:"slug"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Members     int64  `json:"members"`
}

type OrgMember struct {
	ID    int64  `json:"id"`
	Name  string `json:"name"`
	Role  string `json:"role"` // the member's organization role
	Email string `json:"email"`
}

type DeptMember struct {
	UserID  int64  `json:"userId"`
	Name    string `json:"name"`
	Role    string `json:"role"`    // department role: admin | member
	OrgRole string `json:"orgRole"` // organization role at listing time
}

const deptColumns = `id, org_id, slug, name, description, COALESCE(created_by,0), created_at`

func scanDepartment(row interface{ Scan(...any) error }) (*Department, error) {
	d := &Department{}
	if err := row.Scan(&d.ID, &d.OrgID, &d.Slug, &d.Name, &d.Description, &d.CreatedBy, &d.CreatedAt); err != nil {
		return nil, err
	}
	return d, nil
}

// CreateDepartment inserts a department and its creator as department admin in one transaction.
// The caller must have validated the slug; a taken slug yields ErrSlugTaken.
func (s *Store) CreateDepartment(ctx context.Context, orgID int64, slug, name, description string, creatorID int64) (*Department, error) {
	if !ValidSlug(slug) {
		return nil, ErrInvalidSlug
	}
	if strings.TrimSpace(name) == "" {
		return nil, ErrInvalidName
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var one int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM departments WHERE org_id=? AND slug=?`, orgID, slug).Scan(&one); err == nil {
		return nil, ErrSlugTaken
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	now := time.Now().Unix()
	res, err := tx.ExecContext(ctx, `INSERT INTO departments(org_id,slug,name,description,created_by,created_at) VALUES (?,?,?,?,?,?)`,
		orgID, slug, name, description, creatorID, now)
	if err != nil {
		if strings.Contains(err.Error(), "departments.org_id") {
			return nil, ErrSlugTaken // concurrent create won the unique index
		}
		return nil, err
	}
	id, _ := res.LastInsertId()
	if _, err := tx.ExecContext(ctx, `INSERT INTO department_members(dept_id,user_id,role,joined_at) VALUES (?,?, 'admin', ?)`, id, creatorID, now); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.DepartmentByID(ctx, orgID, id)
}

// DepartmentByID resolves within one organization; a department of another org is not found.
func (s *Store) DepartmentByID(ctx context.Context, orgID, deptID int64) (*Department, error) {
	d, err := scanDepartment(s.DB.QueryRowContext(ctx, `SELECT `+deptColumns+` FROM departments WHERE id=? AND org_id=?`, deptID, orgID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return d, err
}

// DepartmentName returns one department display name (org-scoped).
func (s *Store) DepartmentName(ctx context.Context, orgID, deptID int64) (string, error) {
	var name string
	err := s.DB.QueryRowContext(ctx, `SELECT name FROM departments WHERE org_id=? AND id=?`, orgID, deptID).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return name, err
}

func (s *Store) DepartmentBySlug(ctx context.Context, orgID int64, slug string) (*Department, error) {
	d, err := scanDepartment(s.DB.QueryRowContext(ctx, `SELECT `+deptColumns+` FROM departments WHERE org_id=? AND slug=?`, orgID, slug))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return d, err
}

// DepartmentsForOrg lists the organization's departments with member counts.
func (s *Store) DepartmentsForOrg(ctx context.Context, orgID int64) ([]DepartmentSummary, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT d.id, d.slug, d.name, d.description,
       (SELECT COUNT(*) FROM department_members m WHERE m.dept_id = d.id)
FROM departments d WHERE d.org_id = ? ORDER BY d.created_at, d.id`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DepartmentSummary{}
	for rows.Next() {
		var d DepartmentSummary
		if err := rows.Scan(&d.ID, &d.Slug, &d.Name, &d.Description, &d.Members); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// UpdateDepartment applies the non-nil changes; a slug change is re-validated and re-checked
// inside the transaction.
func (s *Store) UpdateDepartment(ctx context.Context, orgID, deptID int64, name, description, slug *string) (*Department, error) {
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
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM departments WHERE org_id=? AND slug=? AND id<>?`, orgID, *slug, deptID).Scan(&one); err == nil {
			return nil, ErrSlugTaken
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE departments SET slug=? WHERE id=? AND org_id=?`, *slug, deptID, orgID); err != nil {
			if strings.Contains(err.Error(), "departments.org_id") {
				return nil, ErrSlugTaken
			}
			return nil, err
		}
	}
	if name != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE departments SET name=? WHERE id=? AND org_id=?`, *name, deptID, orgID); err != nil {
			return nil, err
		}
	}
	if description != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE departments SET description=? WHERE id=? AND org_id=?`, *description, deptID, orgID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.DepartmentByID(ctx, orgID, deptID)
}

// DeleteDepartment removes the department; memberships go with it (CASCADE) and teams keep
// existing without it (department_id SET NULL).
func (s *Store) DeleteDepartment(ctx context.Context, orgID, deptID int64) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM departments WHERE id=? AND org_id=?`, deptID, orgID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// DepartmentMembers lists the members of one department (org-scoped).
func (s *Store) DepartmentMembers(ctx context.Context, orgID, deptID int64) ([]DeptMember, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT u.id, u.name, m.role, COALESCE(om.role, 'member')
FROM department_members m
JOIN users u ON u.id = m.user_id
LEFT JOIN organization_members om ON om.org_id = ? AND om.user_id = u.id
WHERE m.dept_id = ?
ORDER BY (m.role = 'admin') DESC, m.joined_at, u.id`, orgID, deptID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DeptMember{}
	for rows.Next() {
		var m DeptMember
		if err := rows.Scan(&m.UserID, &m.Name, &m.Role, &m.OrgRole); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

var ErrAlreadyMember = errors.New("already a member")

// AddDepartmentMember adds an EXISTING organization member to a department (duplicates are
// rejected). The organization membership is proven inside the transaction, so a user from
// another organization can never be attached.
func (s *Store) AddDepartmentMember(ctx context.Context, orgID, deptID, userID int64, role string) error {
	if role != "admin" && role != "member" {
		return ErrInvalidRole
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var dOrg int64
	if err := tx.QueryRowContext(ctx, `SELECT org_id FROM departments WHERE id=?`, deptID).Scan(&dOrg); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if dOrg != orgID {
		return ErrNotFound
	}
	var orgRole string
	if err := tx.QueryRowContext(ctx, `SELECT role FROM organization_members WHERE org_id=? AND user_id=?`, orgID, userID).Scan(&orgRole); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound // not an organization member: never attach
		}
		return err
	}
	if orgRole == "guest" {
		return ErrInvalidRole // guests hold no department membership anywhere
	}
	var one int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM department_members WHERE dept_id=? AND user_id=?`, deptID, userID).Scan(&one); err == nil {
		return ErrAlreadyMember
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO department_members(dept_id,user_id,role,joined_at) VALUES (?,?,?,?)`, deptID, userID, role, time.Now().Unix()); err != nil {
		if strings.Contains(err.Error(), "department_members") {
			return ErrAlreadyMember // a concurrent add won the primary key
		}
		return err
	}
	return tx.Commit()
}

// RemoveDepartmentMember removes one membership; a missing row is ErrNotFound.
func (s *Store) RemoveDepartmentMember(ctx context.Context, orgID, deptID, userID int64) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM department_members WHERE dept_id=? AND user_id=? AND dept_id IN (SELECT id FROM departments WHERE org_id=?)`, deptID, userID, orgID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// DeptRole returns the user's department role (ErrNotFound without one). The org ID scopes
// the lookup.
func (s *Store) DeptRole(ctx context.Context, orgID, deptID, userID int64) (string, error) {
	var role string
	err := s.DB.QueryRowContext(ctx, `
SELECT m.role FROM department_members m JOIN departments d ON d.id = m.dept_id
WHERE m.dept_id = ? AND d.org_id = ? AND m.user_id = ?`, deptID, orgID, userID).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return role, err
}

// OrganizationMembers lists the org's members (used by the department member picker and the
// dashboard counts).
func (s *Store) OrganizationMembers(ctx context.Context, orgID int64) ([]OrgMember, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT u.id, u.name, m.role, COALESCE(u.email, '')
FROM organization_members m JOIN users u ON u.id = m.user_id
WHERE m.org_id = ? AND m.role != 'guest'
ORDER BY (m.role = 'owner') DESC, (m.role = 'admin') DESC, m.joined_at, u.id`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []OrgMember{}
	for rows.Next() {
		var m OrgMember
		if err := rows.Scan(&m.ID, &m.Name, &m.Role, &m.Email); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// SetOnboardingDone records that the organization finished the wizard.
func (s *Store) SetOnboardingDone(ctx context.Context, orgID int64, done bool) error {
	v := 0
	if done {
		v = 1
	}
	_, err := s.DB.ExecContext(ctx, `UPDATE organizations SET onboarding_done=? WHERE id=?`, v, orgID)
	return err
}
