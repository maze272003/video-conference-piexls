package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"tilework/internal/gamemap"
	"time"
)

// Room grants: room-level roles for map-area rooms. The engine (internal/authz) resolves
// them together with the legacy map-JSON access lists; nothing here interprets permissions.

// RoomGrant is one room-level role assignment.
type RoomGrant struct {
	ID        int64  `json:"id"`
	OfficeID  int64  `json:"officeId"`
	AreaID    string `json:"areaId"`
	UserID    int64  `json:"userId"`
	UserName  string `json:"userName"`
	Role      string `json:"role"` // owner | moderator | member | guest
	GrantedBy int64  `json:"grantedBy"`
	CreatedAt int64  `json:"createdAt"`
}

var (
	// ErrGrantTooHigh reports an actor trying to grant above their own authority.
	ErrGrantTooHigh = errors.New("you cannot grant a role above your own authority")
	// ErrSelfGrant reports a user trying to grant themselves access.
	ErrSelfGrant = errors.New("you cannot grant yourself room access")
	// ErrLastOwner reports an attempt to remove or demote the last room owner.
	ErrLastOwner = errors.New("the last room owner cannot be removed or demoted")
	// ErrNoRoom reports an area id that is not a room of this workspace.
	ErrNoRoom = errors.New("no such room")
)

func validRoomRole(r string) bool {
	return r == "owner" || r == "moderator" || r == "member" || r == "guest"
}

// RoomGrants lists one room's grants (tenant-scoped through offices.org_id).
func (s *Store) RoomGrants(ctx context.Context, orgID, officeID int64, areaID string) ([]RoomGrant, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT g.id, g.office_id, g.area_id, g.user_id, COALESCE(u.name,''), g.role, COALESCE(g.granted_by,0), g.created_at
FROM room_grants g
JOIN offices o ON o.id = g.office_id AND o.org_id = ?
LEFT JOIN users u ON u.id = g.user_id
WHERE g.office_id = ? AND g.area_id = ?
ORDER BY (g.role='owner') DESC, (g.role='moderator') DESC, g.created_at, g.id`, orgID, officeID, areaID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []RoomGrant{}
	for rows.Next() {
		var g RoomGrant
		if err := rows.Scan(&g.ID, &g.OfficeID, &g.AreaID, &g.UserID, &g.UserName, &g.Role, &g.GrantedBy, &g.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// RoomGrantFor returns the user's stored grant role for one room ("" when none).
func (s *Store) RoomGrantFor(ctx context.Context, officeID int64, areaID string, userID int64) (string, error) {
	var role string
	err := s.DB.QueryRowContext(ctx, `SELECT role FROM room_grants WHERE office_id=? AND area_id=? AND user_id=?`, officeID, areaID, userID).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return role, err
}

// RoomGrantUsers returns the set of user ids holding any grant on one room (engine input).
func (s *Store) RoomGrantUsers(ctx context.Context, officeID int64, areaID string) (map[int64]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT user_id, role FROM room_grants WHERE office_id=? AND area_id=?`, officeID, areaID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var uid int64
		var role string
		if err := rows.Scan(&uid, &role); err != nil {
			return nil, err
		}
		out[uid] = role
	}
	return out, rows.Err()
}

// AddRoomGrant inserts one grant after proving the target is an organization member, the
// area is a room of this workspace, and no grant exists yet. The guarded UPDATE keeps
// concurrent inserts single-winner; a map_rev bump propagates to live worlds.
func (s *Store) AddRoomGrant(ctx context.Context, orgID, officeID int64, areaID string, userID int64, role string, by int64) error {
	if !validRoomRole(role) {
		return ErrInvalidRole
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	// the area must be a room of this workspace (tenant-scoped through the office)
	w, err := s.WorkspaceByID(ctx, orgID, officeID)
	if err != nil {
		return err
	}
	m, err := workspaceMap(w)
	if err != nil {
		return err
	}
	room := false
	for i := range m.Areas {
		if m.Areas[i].ID == areaID && m.Areas[i].Kind == gamemap.KindRoom {
			room = true
			break
		}
	}
	if !room {
		return ErrNoRoom
	}
	// the target must be an organization member and not a guest
	var orgRole string
	if err := tx.QueryRowContext(ctx, `SELECT role FROM organization_members WHERE org_id=? AND user_id=?`, orgID, userID).Scan(&orgRole); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound // never reveal whether the user exists elsewhere
		}
		return err
	}
	if orgRole == "guest" && role != "guest" {
		return ErrInvalidRole // organization guests may only take room-guest grants
	}
	var one int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM room_grants WHERE office_id=? AND area_id=? AND user_id=?`, officeID, areaID, userID).Scan(&one); err == nil {
		return ErrAlreadyMember
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO room_grants(office_id,area_id,user_id,role,granted_by,created_at) VALUES (?,?,?,?,?,?)`,
		officeID, areaID, userID, role, by, now); err != nil {
		if strings.Contains(err.Error(), "room_grants.office_id") {
			return ErrAlreadyMember // a concurrent insert won the unique index
		}
		return err
	}
	// propagate: live worlds reload on the next map-revision check
	if _, err := tx.ExecContext(ctx, `UPDATE offices SET map_rev=map_rev+1 WHERE id=? AND org_id=?`, officeID, orgID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO audit_log(org_id,office_id,actor_id,action,target_id,target_name,detail,created_at) VALUES (?,?,?,'room.member.add',?,'','area=' || ? || ' user=' || ? || ' role=' || ?,?)`,
		orgID, officeID, by, userID, areaID, userID, role, now); err != nil {
		return err
	}
	return tx.Commit()
}

// SetRoomGrantRole changes one grant's role. The last owner cannot be demoted (guarded
// UPDATE counts remaining owners first); the unique index keeps concurrent writers safe.
func (s *Store) SetRoomGrantRole(ctx context.Context, orgID, officeID int64, areaID string, userID int64, role string, by int64) error {
	if !validRoomRole(role) {
		return ErrInvalidRole
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := proveOfficeInOrg(ctx, tx, orgID, officeID); err != nil {
		return err
	}
	// organization guests never take room moderation or ownership
	var targetOrgRole string
	if err := tx.QueryRowContext(ctx, `SELECT role FROM organization_members WHERE org_id=? AND user_id=?`, orgID, userID).Scan(&targetOrgRole); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if targetOrgRole == "guest" && role != "guest" {
		return ErrInvalidRole
	}
	now := time.Now().Unix()
	var current string
	err = tx.QueryRowContext(ctx, `SELECT role FROM room_grants WHERE office_id=? AND area_id=? AND user_id=?`, officeID, areaID, userID).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if current == "owner" && role != "owner" {
		owners, cerr := countRoomOwners(ctx, tx, officeID, areaID)
		if cerr != nil {
			return cerr
		}
		if owners <= 1 {
			return ErrLastOwner
		}
	}
	if current == role {
		return tx.Commit()
	}
	if _, err := tx.ExecContext(ctx, `UPDATE room_grants SET role=?, granted_by=? WHERE office_id=? AND area_id=? AND user_id=?`, role, by, officeID, areaID, userID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE offices SET map_rev=map_rev+1 WHERE id=? AND org_id=?`, officeID, orgID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO audit_log(org_id,office_id,actor_id,action,target_id,target_name,detail,created_at) VALUES (?,?,?,'room.member.role',?,'','area=' || ? || ' user=' || ? || ' role=' || ?,?)`,
		orgID, officeID, by, userID, areaID, userID, role, now); err != nil {
		return err
	}
	return tx.Commit()
}

// RemoveRoomGrant deletes one grant; removing the last owner is refused (workspace admins
// may still archive or delete the whole room through the existing endpoints).
func (s *Store) RemoveRoomGrant(ctx context.Context, orgID, officeID int64, areaID string, userID int64, by int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := proveOfficeInOrg(ctx, tx, orgID, officeID); err != nil {
		return err
	}
	now := time.Now().Unix()
	var current string
	err = tx.QueryRowContext(ctx, `SELECT role FROM room_grants WHERE office_id=? AND area_id=? AND user_id=?`, officeID, areaID, userID).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if current == "owner" {
		owners, cerr := countRoomOwners(ctx, tx, officeID, areaID)
		if cerr != nil {
			return cerr
		}
		if owners <= 1 {
			return ErrLastOwner
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM room_grants WHERE office_id=? AND area_id=? AND user_id=?`, officeID, areaID, userID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE offices SET map_rev=map_rev+1 WHERE id=? AND org_id=?`, officeID, orgID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO audit_log(org_id,office_id,actor_id,action,target_id,target_name,detail,created_at) VALUES (?,?,?,'room.member.remove',?,'','area=' || ? || ' user=' || ?,?)`,
		orgID, officeID, by, userID, areaID, userID, now); err != nil {
		return err
	}
	return tx.Commit()
}

// proveOfficeInOrg fails the transaction when the office does not belong to the
// organization (tenant proof for the mutation paths).
func proveOfficeInOrg(ctx context.Context, tx *sql.Tx, orgID, officeID int64) error {
	var one int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM offices WHERE id=? AND org_id=?`, officeID, orgID).Scan(&one); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	return nil
}

// countRoomOwners counts owner grants plus legacy office-assignment holders so the
// last-owner guard cannot be bypassed by mixed sources.
func countRoomOwners(ctx context.Context, tx *sql.Tx, officeID int64, areaID string) (int, error) {
	var owners int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM room_grants WHERE office_id=? AND area_id=? AND role='owner'`, officeID, areaID).Scan(&owners); err != nil {
		return 0, err
	}
	var mapJSON string
	if err := tx.QueryRowContext(ctx, `SELECT map_json FROM offices WHERE id=?`, officeID).Scan(&mapJSON); err != nil {
		return owners, nil
	}
	var m gamemap.Map
	if json.Unmarshal([]byte(mapJSON), &m) != nil {
		return owners, nil
	}
	for i := range m.Areas {
		if m.Areas[i].ID == areaID && m.Areas[i].Access.Mode == gamemap.AccessOffice {
			owners += len(m.Areas[i].Access.Users)
		}
	}
	return owners, nil
}
