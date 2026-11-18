package store

import (
	"context"
	"database/sql"
	"errors"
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
