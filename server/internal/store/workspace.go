package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"tilework/internal/gamemap"
)

// Workspaces are organization-owned offices (the offices row IS the workspace; the pixel-art
// engine keeps rendering its map_json). A workspace is either org-wide (team_id NULL,
// access=org) or team-scoped (access=team, visible to that team plus org admins).

var ErrForbidden = errors.New("forbidden")

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

type Workspace struct {
	ID          int64
	OrgID       int64
	TeamID      int64  // 0 = organization-wide
	Slug        string // legacy global alias
	WsSlug      string // per-(org,team) route slug
	Name        string
	Description string
	Access      string // team | org
	Archived    bool
	MapJSON     string
	CreatedBy   int64
	CreatedAt   int64
}

type WorkspaceSummary struct {
	ID        int64  `json:"id"`
	Slug      string `json:"slug"`
	Name      string `json:"name"`
	Access    string `json:"access"`
	TeamID    int64  `json:"teamId"`
	TeamSlug  string `json:"teamSlug"`
	Archived  bool   `json:"archived"`
	CreatedAt int64  `json:"createdAt"`
}

const wsColumns = `id, COALESCE(org_id,0), COALESCE(team_id,0), slug, COALESCE(ws_slug,slug), name, description, access, archived, map_json, COALESCE(created_by,0), created_at`

func scanWorkspace(row interface{ Scan(...any) error }) (*Workspace, error) {
	w := &Workspace{}
	err := row.Scan(&w.ID, &w.OrgID, &w.TeamID, &w.Slug, &w.WsSlug, &w.Name, &w.Description,
		&w.Access, &w.Archived, &w.MapJSON, &w.CreatedBy, &w.CreatedAt)
	if err != nil {
		return nil, err
	}
	return w, nil
}

// workspaceScope: the SQL condition binding a workspace to one organization.
const wsScope = `org_id = ?`

// CreateWorkspace inserts a workspace row using the starter office map when no template map
// is supplied. The team must belong to the organization; the ws_slug is unique per
// (organization, team); offices.slug stays a globally unique legacy alias derived from it.
func (s *Store) CreateWorkspace(ctx context.Context, orgID int64, teamID *int64, wsSlug, name, description, access string, creatorID int64) (*Workspace, error) {
	if !ValidSlug(wsSlug) {
		return nil, ErrInvalidSlug
	}
	if strings.TrimSpace(name) == "" {
		return nil, ErrInvalidName
	}
	if access != "team" && access != "org" {
		access = "team"
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var one int
	if teamID != nil {
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM teams WHERE org_id=? AND id=? AND status='active'`, orgID, *teamID).Scan(&one); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, ErrNotFound // a foreign or archived team is simply not found
			}
			return nil, err
		}
	} else if access == "team" {
		return nil, ErrInvalidRole // a team-access workspace needs a team
	}
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM offices WHERE org_id=? AND COALESCE(team_id,0)=COALESCE(?,0) AND ws_slug=?`, orgID, teamID, wsSlug).Scan(&one); err == nil {
		return nil, ErrSlugTaken
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	// legacy global alias: keep offices.slug unique by suffixing the workspace slug when taken
	legacy := wsSlug
	for i := 2; ; i++ {
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM offices WHERE slug=?`, legacy).Scan(&one); errors.Is(err, sql.ErrNoRows) {
			break
		} else if err != nil {
			return nil, err
		}
		legacy = wsSlug + "-" + itoa(i)
	}
	def, err := json.Marshal(gamemap.Default())
	if err != nil {
		return nil, err
	}
	now := time.Now().Unix()
	res, err := tx.ExecContext(ctx, `INSERT INTO offices(org_id,team_id,slug,name,map_json,description,access,archived,ws_slug,created_at,created_by) VALUES (?,?,?,?,?,?,?,0,?,?,?)`,
		orgID, teamID, legacy, name, string(def), description, access, wsSlug, now, creatorID)
	if err != nil {
		if strings.Contains(err.Error(), "offices.org_id") || strings.Contains(err.Error(), "offices.slug") {
			return nil, ErrSlugTaken // a concurrent create won one of the unique indexes
		}
		return nil, err
	}
	id, _ := res.LastInsertId()
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.WorkspaceByID(ctx, orgID, id)
}

func (s *Store) WorkspaceByID(ctx context.Context, orgID, wsID int64) (*Workspace, error) {
	w, err := scanWorkspace(s.DB.QueryRowContext(ctx, `SELECT `+wsColumns+` FROM offices WHERE org_id=? AND id=?`, orgID, wsID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return w, err
}

// WorkspacesForCaller lists the workspaces the user may enter, plus team membership for the
// UI. Admins and owners also see archived ones (flagged).
func (s *Store) WorkspacesForCaller(ctx context.Context, orgID, userID int64, orgAdmin bool) ([]WorkspaceSummary, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT o.id, COALESCE(o.ws_slug, o.slug), o.name, o.access, COALESCE(o.team_id,0),
       COALESCE((SELECT slug FROM teams te WHERE te.id = o.team_id), ''), o.archived, o.created_at
FROM offices o
WHERE o.org_id = ?
  AND (? = 1 OR o.archived = 0)
  AND (? = 1 OR o.access = 'org' OR o.team_id IS NULL
       OR o.team_id IN (SELECT team_id FROM team_members WHERE user_id = ?))
ORDER BY o.team_id, o.created_at, o.id`, orgID, boolInt(orgAdmin), boolInt(orgAdmin), userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []WorkspaceSummary{}
	for rows.Next() {
		var ws WorkspaceSummary
		if err := rows.Scan(&ws.ID, &ws.Slug, &ws.Name, &ws.Access, &ws.TeamID, &ws.TeamSlug, &ws.Archived, &ws.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, ws)
	}
	return out, rows.Err()
}

// CompiledMap returns the workspace's stored map in compiled form (live world reloads).
func (s *Store) CompiledMap(ctx context.Context, orgID, wsID int64) (*gamemap.Compiled, error) {
	w, err := s.WorkspaceByID(ctx, orgID, wsID)
	if err != nil {
		return nil, err
	}
	var m gamemap.Map
	if err := json.Unmarshal([]byte(w.MapJSON), &m); err != nil {
		return nil, err
	}
	return gamemap.Compile(&m)
}

// ResolveWorkspace finds one workspace of the organization by id or ws_slug among the ones
// the caller may see. Numeric ids resolve as ids (never as slugs).
func (s *Store) ResolveWorkspace(ctx context.Context, orgID int64, ref string) (*Workspace, error) {
	if id, err := parseID(ref); err == nil && id > 0 {
		return s.WorkspaceByID(ctx, orgID, id)
	}
	w, err := scanWorkspace(s.DB.QueryRowContext(ctx, `SELECT `+wsColumns+` FROM offices WHERE org_id=? AND ws_slug=?`, orgID, ref))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return w, err
}

func parseID(ref string) (int64, error) {
	id, err := strconv.ParseInt(ref, 10, 64)
	if err != nil || id <= 0 {
		return 0, err
	}
	return id, nil
}

// UpdateWorkspace applies non-nil changes; ws_slug changes are re-checked per scope.
func (s *Store) UpdateWorkspace(ctx context.Context, orgID, wsID int64, name, description, wsSlug *string, access *string) (*Workspace, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var teamID sql.NullInt64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(team_id,0) FROM offices WHERE org_id=? AND id=?`, orgID, wsID).Scan(&teamID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if wsSlug != nil {
		if !ValidSlug(*wsSlug) {
			return nil, ErrInvalidSlug
		}
		var one int
		if err := tx.QueryRowContext(ctx, `SELECT 1 FROM offices WHERE org_id=? AND COALESCE(team_id,0)=? AND ws_slug=? AND id<>?`, orgID, teamID.Int64, *wsSlug, wsID).Scan(&one); err == nil {
			return nil, ErrSlugTaken
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE offices SET ws_slug=? WHERE org_id=? AND id=?`, *wsSlug, orgID, wsID); err != nil {
			return nil, err
		}
	}
	if name != nil {
		if strings.TrimSpace(*name) == "" {
			return nil, ErrInvalidName
		}
		if _, err := tx.ExecContext(ctx, `UPDATE offices SET name=? WHERE org_id=? AND id=?`, *name, orgID, wsID); err != nil {
			return nil, err
		}
	}
	if description != nil {
		if _, err := tx.ExecContext(ctx, `UPDATE offices SET description=? WHERE org_id=? AND id=?`, *description, orgID, wsID); err != nil {
			return nil, err
		}
	}
	if access != nil {
		if *access != "team" && *access != "org" {
			return nil, ErrInvalidRole
		}
		if _, err := tx.ExecContext(ctx, `UPDATE offices SET access=? WHERE org_id=? AND id=?`, *access, orgID, wsID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.WorkspaceByID(ctx, orgID, wsID)
}

// SetWorkspaceArchived archives or restores a workspace. Archived workspaces cannot be
// entered but keep their map, positions and rooms.
func (s *Store) SetWorkspaceArchived(ctx context.Context, orgID, wsID int64, archived bool) error {
	res, err := s.DB.ExecContext(ctx, `UPDATE offices SET archived=? WHERE org_id=? AND id=?`, boolInt(archived), orgID, wsID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteWorkspace removes the workspace and, through cascades, its positions, chat and
// whiteboards. The map dies with the row.
func (s *Store) DeleteWorkspace(ctx context.Context, orgID, wsID int64) error {
	res, err := s.DB.ExecContext(ctx, `DELETE FROM offices WHERE org_id=? AND id=?`, orgID, wsID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// CanJoinWorkspace decides admission (server-side, always): org admins enter anything of
// their organization; access=team needs team membership; access=org any org membership;
// guests and archived workspaces are refused.
func (s *Store) CanJoinWorkspace(ctx context.Context, orgID, wsID, userID int64) (bool, error) {
	var access string
	var teamID sql.NullInt64
	var archived bool
	// fail closed: a suspended organization admits nobody (re-checked on every ws connect)
	var orgStatus string
	if err := s.DB.QueryRowContext(ctx, `SELECT status FROM organizations WHERE id=?`, orgID).Scan(&orgStatus); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, ErrNotFound
		}
		return false, err
	}
	if orgStatus != "active" {
		return false, nil
	}
	err := s.DB.QueryRowContext(ctx, `SELECT access, team_id, archived FROM offices WHERE org_id=? AND id=?`, orgID, wsID).Scan(&access, &teamID, &archived)
	if errors.Is(err, sql.ErrNoRows) {
		return false, ErrNotFound
	}
	if err != nil {
		return false, err
	}
	if archived {
		return false, ErrUnavailable
	}
	var orgRole string
	err = s.DB.QueryRowContext(ctx, `SELECT role FROM organization_members WHERE org_id=? AND user_id=?`, orgID, userID).Scan(&orgRole)
	if errors.Is(err, sql.ErrNoRows) {
		return false, ErrNotFound
	}
	if err != nil {
		return false, err
	}
	if orgRole == "guest" {
		return false, nil
	}
	if orgRole == "owner" || orgRole == "admin" {
		return true, nil
	}
	if access == "org" || !teamID.Valid {
		return true, nil // org-wide, or a legacy office with no team: org membership admits
	}
	if teamID.Valid {
		var one int
		if err := s.DB.QueryRowContext(ctx, `SELECT 1 FROM team_members WHERE team_id=? AND user_id=?`, teamID.Int64, userID).Scan(&one); err == nil {
			return true, nil
		} else if !errors.Is(err, sql.ErrNoRows) {
			return false, err
		}
	}
	return false, nil
}

// RoomRef is one room of a workspace as stored in the office map's areas.
type RoomRef struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Access   string `json:"access"`
	Capacity int    `json:"capacity"`
	Archived bool   `json:"archived"`

	// Phase 8 directory fields: the caller's resolved permissions and live occupancy.
	MyPerms   any `json:"myPerms,omitempty"`
	Occupancy int `json:"occupancy,omitempty"`
}

// WorkspaceRooms parses the office map and returns every room-kind area.
func (s *Store) WorkspaceRooms(ctx context.Context, orgID, wsID int64) ([]RoomRef, error) {
	w, err := s.WorkspaceByID(ctx, orgID, wsID)
	if err != nil {
		return nil, err
	}
	var m gamemap.Map
	if err := json.Unmarshal([]byte(w.MapJSON), &m); err != nil {
		return nil, err
	}
	out := []RoomRef{}
	for _, a := range m.Areas {
		if a.Kind != gamemap.KindRoom {
			continue
		}
		out = append(out, RoomRef{ID: a.ID, Name: a.Name, Access: a.Access.Mode, Capacity: a.Capacity, Archived: a.Archived})
	}
	return out, nil
}

// findRoom locates a room area and its index in the stored map.
func workspaceMap(w *Workspace) (*gamemap.Map, error) {
	var m gamemap.Map
	if err := json.Unmarshal([]byte(w.MapJSON), &m); err != nil {
		return nil, err
	}
	return &m, nil
}

// saveOfficeMap persists the map (bumping map_rev) and returns the compiled map so a live
// world can hot-reload it.
func saveOfficeMap(ctx context.Context, s *Store, orgID, wsID int64, m *gamemap.Map) (*gamemap.Compiled, error) {
	b, err := json.Marshal(m)
	if err != nil {
		return nil, err
	}
	cm, err := gamemap.Compile(m)
	if err != nil {
		return nil, err
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE offices SET map_json=?, map_rev=map_rev+1 WHERE org_id=? AND id=?`, string(b), orgID, wsID)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrNotFound
	}
	return cm, nil
}

// CreateRoom adds a room area to the workspace map. Slugs are unique per workspace; archived
// rooms keep their slug reserved. New rooms stack in a simple grid below the map's rooms.
func (s *Store) CreateRoom(ctx context.Context, orgID, wsID int64, slug, name, access string, capacity int, userID int64) (*RoomRef, error) {
	if !ValidSlug(slug) || len(slug) > 32 {
		return nil, ErrInvalidSlug // area ids are capped at 32 by the map invariant
	}
	if strings.TrimSpace(name) == "" {
		return nil, ErrInvalidName
	}
	w, err := s.WorkspaceByID(ctx, orgID, wsID)
	if err != nil {
		return nil, err
	}
	m, err := workspaceMap(w)
	if err != nil {
		return nil, err
	}
	for i := range m.Areas {
		if m.Areas[i].ID == slug {
			return nil, ErrSlugTaken // archived rooms keep their slug reserved
		}
	}
	if access == "" {
		access = gamemap.AccessMembers
	}
	if access != gamemap.AccessOpen && access != gamemap.AccessMembers && access != gamemap.AccessAdmins && access != gamemap.AccessList {
		return nil, ErrInvalidRole
	}
	// place the room in a grid under the existing content (the map editor can move it)
	n := len(m.Areas)
	room := gamemap.Area{
		ID: slug, Name: name, Kind: gamemap.KindRoom,
		X: 2 + (n%5)*11, Y: 24 + (n/5)*9, W: 9, H: 7,
		Floor: "wood", Access: gamemap.Access{Mode: access, Users: []int64{userID}}, Capacity: capacity,
	}
	if room.Y+room.H > m.H-1 {
		room.Y = 2 + (n%3)*9
		room.X = 2 + ((n/3)%5)*11
	}
	m.Areas = append(m.Areas, room)
	if _, err := saveOfficeMap(ctx, s, orgID, wsID, m); err != nil {
		return nil, err
	}
	return &RoomRef{ID: room.ID, Name: room.Name, Access: room.Access.Mode, Capacity: room.Capacity}, nil
}

// UpdateRoom edits name/slug/access/capacity/archive on one room area.
func (s *Store) UpdateRoom(ctx context.Context, orgID, wsID int64, roomID string, name, newSlug, access *string, capacity *int, archived *bool) (*RoomRef, error) {
	w, err := s.WorkspaceByID(ctx, orgID, wsID)
	if err != nil {
		return nil, err
	}
	m, err := workspaceMap(w)
	if err != nil {
		return nil, err
	}
	idx := -1
	for i := range m.Areas {
		if m.Areas[i].ID == roomID && m.Areas[i].Kind == gamemap.KindRoom {
			idx = i
			break
		}
	}
	if idx < 0 {
		return nil, ErrNotFound
	}
	if newSlug != nil && *newSlug != roomID {
		if !ValidSlug(*newSlug) || len(*newSlug) > 32 {
			return nil, ErrInvalidSlug
		}
		for i := range m.Areas {
			if i != idx && m.Areas[i].ID == *newSlug {
				return nil, ErrSlugTaken
			}
		}
		m.Areas[idx].ID = *newSlug
	}
	if name != nil {
		if strings.TrimSpace(*name) == "" {
			return nil, ErrInvalidName
		}
		m.Areas[idx].Name = strings.TrimSpace(*name)
	}
	if access != nil {
		if *access != gamemap.AccessOpen && *access != gamemap.AccessMembers && *access != gamemap.AccessAdmins && *access != gamemap.AccessList {
			return nil, ErrInvalidRole
		}
		m.Areas[idx].Access.Mode = *access
	}
	if capacity != nil {
		m.Areas[idx].Capacity = *capacity
	}
	if archived != nil {
		m.Areas[idx].Archived = *archived
	}
	if _, err := saveOfficeMap(ctx, s, orgID, wsID, m); err != nil {
		return nil, err
	}
	a := m.Areas[idx]
	return &RoomRef{ID: a.ID, Name: a.Name, Access: a.Access.Mode, Capacity: a.Capacity, Archived: a.Archived}, nil
}

// DeleteRoom hard-removes one room area from the workspace map.
func (s *Store) DeleteRoom(ctx context.Context, orgID, wsID int64, roomID string) error {
	w, err := s.WorkspaceByID(ctx, orgID, wsID)
	if err != nil {
		return err
	}
	m, err := workspaceMap(w)
	if err != nil {
		return err
	}
	idx := -1
	for i := range m.Areas {
		if m.Areas[i].ID == roomID && m.Areas[i].Kind == gamemap.KindRoom {
			idx = i
			break
		}
	}
	if idx < 0 {
		return ErrNotFound
	}
	m.Areas = append(m.Areas[:idx], m.Areas[idx+1:]...)
	if _, err := saveOfficeMap(ctx, s, orgID, wsID, m); err != nil {
		return err
	}
	return nil
}

// MapAreas decodes the workspace map's areas (nil on parse failure).
func (w *Workspace) MapAreas() []gamemap.Area {
	var m gamemap.Map
	if err := json.Unmarshal([]byte(w.MapJSON), &m); err != nil {
		return nil
	}
	return m.Areas
}

// OrgWorkspaceIndex maps the organization's active workspace office ids to names.
func (s *Store) OrgWorkspaceIndex(ctx context.Context, orgID int64) (map[int64]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT id, name FROM offices WHERE org_id=? AND COALESCE(archived,0)=0`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]string{}
	for rows.Next() {
		var id int64
		var name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		out[id] = name
	}
	return out, rows.Err()
}
