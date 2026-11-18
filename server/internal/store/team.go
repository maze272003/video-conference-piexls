package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"
)

// Teams group members inside one organization. Phase 3 adds the full CRUD; Phase 1 ships the
// membership lookups authorization needs (a team is always resolved through its org, never
// by ID alone).

// TeamRole returns the user's role in the team, or ErrNotFound. The org ID is part of the
// lookup so a team from another organization can never match.
func (s *Store) TeamRole(ctx context.Context, orgID, teamID, userID int64) (string, error) {
	var role string
	err := s.DB.QueryRowContext(ctx, `
SELECT m.role FROM team_members m JOIN teams t ON t.id = m.team_id
WHERE m.team_id = ? AND t.org_id = ? AND m.user_id = ?`, teamID, orgID, userID).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return role, err
}

// CreateTeam inserts a team and its owner membership in one transaction. The caller must have
// validated the slug; a taken slug yields ErrSlugTaken.
func (s *Store) CreateTeam(ctx context.Context, orgID int64, departmentID *int64, slug, name, description string, ownerID int64) (int64, error) {
	if !ValidSlug(slug) {
		return 0, ErrInvalidSlug
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var one int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM teams WHERE org_id=? AND slug=?`, orgID, slug).Scan(&one); err == nil {
		return 0, ErrSlugTaken
	} else if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	if departmentID != nil {
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM departments WHERE id=? AND org_id=?`, *departmentID, orgID).Scan(&one); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return 0, ErrNotFound
			}
			return 0, err
		}
	}
	now := time.Now().Unix()
	res, err := tx.ExecContext(ctx, `INSERT INTO teams(org_id,department_id,slug,name,description,status,created_by,created_at) VALUES (?,?,?,?,?,'active',?,?)`,
		orgID, departmentID, slug, name, description, ownerID, now)
	if err != nil {
		return 0, err
	}
	id, _ := res.LastInsertId()
	if _, err := tx.ExecContext(ctx, `INSERT INTO team_members(team_id,user_id,role,joined_at) VALUES (?,?, 'owner', ?)`, id, ownerID, now); err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

// Team is one group inside an organization. Teams gate access to team workspaces: a
// workspace with access=team is visible only to members of that team (plus org admins).
type Team struct {
	ID           int64
	OrgID        int64
	DepartmentID int64 // 0 = unassigned
	Slug         string
	Name         string
	Description  string
	Status       string // active | archived
	CreatedBy    int64
	CreatedAt    int64
}

type TeamSummary struct {
	ID          int64  `json:"id"`
	Slug        string `json:"slug"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Status      string `json:"status"`
	DeptID      int64  `json:"deptId"`
	DeptName    string `json:"deptName"`
	Members     int64  `json:"members"`
	MyRole      string `json:"myRole"`
	CreatedAt   int64  `json:"createdAt"`
}

type TeamMemberInfo struct {
	UserID   int64  `json:"userId"`
	Name     string `json:"name"`
	Email    string `json:"email"`
	Role     string `json:"role"` // owner | admin | member
	JoinedAt int64  `json:"joinedAt"`
	OrgRole  string `json:"orgRole"`
}

const teamColumns = `id, org_id, COALESCE(department_id, 0), slug, name, description, status, COALESCE(created_by, 0), created_at`

func scanTeam(row interface{ Scan(...any) error }) (*Team, error) {
	t := &Team{}
	err := row.Scan(&t.ID, &t.OrgID, &t.DepartmentID, &t.Slug, &t.Name, &t.Description, &t.Status, &t.CreatedBy, &t.CreatedAt)
	if err != nil {
		return nil, err
	}
	return t, nil
}

// TeamName returns one team display name (org-scoped).
func (s *Store) TeamName(ctx context.Context, orgID, teamID int64) (string, error) {
	var name string
	err := s.DB.QueryRowContext(ctx, `SELECT name FROM teams WHERE org_id=? AND id=?`, orgID, teamID).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return name, err
}

// TeamBySlug resolves one team within the organization (slug-or-id helpers live in httpapi).
func (s *Store) TeamBySlug(ctx context.Context, orgID int64, slug string) (*Team, error) {
	tm, err := scanTeam(s.DB.QueryRowContext(ctx, `SELECT `+teamColumns+` FROM teams WHERE org_id=? AND slug=?`, orgID, slug))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return tm, err
}

func (s *Store) TeamByID(ctx context.Context, orgID, teamID int64) (*Team, error) {
	tm, err := scanTeam(s.DB.QueryRowContext(ctx, `SELECT `+teamColumns+` FROM teams WHERE org_id=? AND id=?`, orgID, teamID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return tm, err
}

// TeamsForOrg lists every team with department names and member counts.
func (s *Store) TeamsForOrg(ctx context.Context, orgID int64) ([]TeamSummary, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT t.id, t.slug, t.name, t.description, t.status,
       COALESCE(d.id, 0), COALESCE(d.name, ''),
       (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id),
       t.created_at
FROM teams t LEFT JOIN departments d ON d.id = t.department_id
WHERE t.org_id = ?
ORDER BY (t.status = 'active') DESC, d.name, t.name, t.id`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TeamSummary{}
	for rows.Next() {
		var ts TeamSummary
		if err := rows.Scan(&ts.ID, &ts.Slug, &ts.Name, &ts.Description, &ts.Status, &ts.DeptID, &ts.DeptName, &ts.Members, &ts.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, ts)
	}
	return out, rows.Err()
}

// UpdateTeam applies non-nil changes; the department must belong to this organization
// (validated in the transaction), and slug changes are re-checked for scope uniqueness.
func (s *Store) UpdateTeam(ctx context.Context, orgID, teamID int64, name, description, slug *string, departmentID *int64, clearDepartment bool) (*Team, error) {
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
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM teams WHERE org_id=? AND slug=? AND id<>?`, orgID, *slug, teamID).Scan(&one); err == nil {
			return nil, ErrSlugTaken
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE teams SET slug=? WHERE org_id=? AND id=?`, *slug, orgID, teamID); err != nil {
			if strings.Contains(err.Error(), "teams.org_id") {
				return nil, ErrSlugTaken // a concurrent rename won the unique index
			}
			return nil, err
		}
	}
	if name != nil {
		if strings.TrimSpace(*name) == "" {
			return nil, ErrInvalidName
		}
		if _, err := tx.ExecContext(ctx, `UPDATE teams SET name=? WHERE org_id=? AND id=?`, *name, orgID, teamID); err != nil {
			return nil, err
		}
	}
	if description != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE teams SET description=? WHERE org_id=? AND id=?`, *description, orgID, teamID); err != nil {
			return nil, err
		}
	}
	switch {
	case clearDepartment:
		if _, err := tx.ExecContext(ctx, `UPDATE teams SET department_id=NULL WHERE org_id=? AND id=?`, orgID, teamID); err != nil {
			return nil, err
		}
	case departmentID != nil:
		var one int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM departments WHERE org_id=? AND id=?`, orgID, *departmentID).Scan(&one); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, ErrNotFound // a foreign department is indistinguishable from a missing one
			}
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE teams SET department_id=? WHERE org_id=? AND id=?`, *departmentID, orgID, teamID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.TeamByID(ctx, orgID, teamID)
}

// SetTeamStatus archives or restores a team. Archived teams keep members and workspaces but
// disappear from the default navigation.
func (s *Store) SetTeamStatus(ctx context.Context, orgID, teamID int64, status string) error {
	if status != "active" && status != "archived" {
		return ErrInvalidRole
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE teams SET status=? WHERE org_id=? AND id=?`, status, orgID, teamID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteTeam removes the team and its memberships; its workspaces survive unassigned
// (offices.team_id is NULLed by the FK's ON DELETE SET NULL).
func (s *Store) DeleteTeam(ctx context.Context, orgID, teamID int64) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM teams WHERE org_id=? AND id=?`, orgID, teamID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// teamOwners counts the team's owners.
func (s *Store) teamOwners(ctx context.Context, tx *sql.Tx, teamID int64) (int, error) {
	var n int
	err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM team_members WHERE team_id=? AND role='owner'`, teamID).Scan(&n)
	return n, err
}

// AddTeamMember adds an EXISTING organization member to the team with one of the team roles.
// Guests are rejected: organization guests hold no team membership anywhere.
func (s *Store) AddTeamMember(ctx context.Context, orgID, teamID, userID int64, role string) error {
	if role != "owner" && role != "admin" && role != "member" {
		return ErrInvalidRole
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var dOrg int64
	if err := tx.QueryRowContext(ctx, `SELECT org_id FROM teams WHERE id=?`, teamID).Scan(&dOrg); err != nil {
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
		return ErrInvalidRole // guests hold no team membership anywhere
	}
	var one int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM team_members WHERE team_id=? AND user_id=?`, teamID, userID).Scan(&one); err == nil {
		return ErrAlreadyMember
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO team_members(team_id,user_id,role,joined_at) VALUES (?,?,?,?)`, teamID, userID, role, time.Now().Unix()); err != nil {
		if strings.Contains(err.Error(), "team_members") {
			return ErrAlreadyMember // a concurrent add won the primary key
		}
		return err
	}
	return tx.Commit()
}

// ChangeTeamMemberRole moves a member between team roles. Demoting the last owner fails with
// ErrConflict: every team keeps at least one owner.
func (s *Store) ChangeTeamMemberRole(ctx context.Context, orgID, teamID, userID int64, role string) error {
	if role != "owner" && role != "admin" && role != "member" {
		return ErrInvalidRole
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var current string
	err = tx.QueryRowContext(ctx, `SELECT m.role FROM team_members m JOIN teams t ON t.id=m.team_id WHERE m.team_id=? AND t.org_id=? AND m.user_id=?`, teamID, orgID, userID).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if current == role {
		return tx.Commit()
	}
	if current == "owner" {
		n, err := s.teamOwners(ctx, tx, teamID)
		if err != nil {
			return err
		}
		if n <= 1 {
			return ErrConflict // the last owner cannot be demoted
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE team_members SET role=? WHERE team_id=? AND user_id=?`, role, teamID, userID); err != nil {
		return err
	}
	return tx.Commit()
}

// RemoveTeamMember drops one membership. Removing the last owner fails with ErrConflict.
func (s *Store) RemoveTeamMember(ctx context.Context, orgID, teamID, userID int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var current string
	err = tx.QueryRowContext(ctx, `SELECT m.role FROM team_members m JOIN teams t ON t.id=m.team_id WHERE m.team_id=? AND t.org_id=? AND m.user_id=?`, teamID, orgID, userID).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if current == "owner" {
		n, err := s.teamOwners(ctx, tx, teamID)
		if err != nil {
			return err
		}
		if n <= 1 {
			return ErrConflict // the last owner cannot be removed
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM team_members WHERE team_id=? AND user_id=?`, teamID, userID); err != nil {
		return err
	}
	return tx.Commit()
}

// TeamMembers lists the team's members with display names, emails and org roles.
func (s *Store) TeamMembers(ctx context.Context, orgID, teamID int64) ([]TeamMemberInfo, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT m.user_id, u.name, COALESCE(u.email, ''), m.role, m.joined_at, COALESCE(om.role, 'member')
FROM team_members m
JOIN teams t ON t.id = m.team_id AND t.org_id = ?
JOIN users u ON u.id = m.user_id
LEFT JOIN organization_members om ON om.org_id = ? AND om.user_id = m.user_id
WHERE m.team_id = ?
ORDER BY (m.role = 'owner') DESC, (m.role = 'admin') DESC, m.joined_at`, orgID, orgID, teamID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []TeamMemberInfo{}
	for rows.Next() {
		var m TeamMemberInfo
		if err := rows.Scan(&m.UserID, &m.Name, &m.Email, &m.Role, &m.JoinedAt, &m.OrgRole); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// WorkspacePosition reads the caller's saved position in one workspace (org-scoped table).
func (s *Store) WorkspacePosition(ctx context.Context, officeID, userID int64) (x, y float64, ok bool, err error) {
	var px, py sql.NullFloat64
	err = s.DB.QueryRowContext(ctx, `SELECT x, y FROM workspace_positions WHERE office_id=? AND user_id=?`, officeID, userID).Scan(&px, &py)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, 0, false, nil
	}
	if err != nil {
		return 0, 0, false, err
	}
	if !px.Valid || !py.Valid {
		return 0, 0, false, nil
	}
	return px.Float64, py.Float64, true, nil
}

// SaveWorkspacePosition writes the caller's position in one workspace (upsert).
func (s *Store) SaveWorkspacePosition(ctx context.Context, officeID, userID int64, x, y float64) error {
	_, err := s.DB.ExecContext(ctx, `
INSERT INTO workspace_positions(office_id,user_id,x,y) VALUES (?,?,?,?)
ON CONFLICT(office_id,user_id) DO UPDATE SET x=excluded.x, y=excluded.y`, officeID, userID, x, y)
	return err
}
