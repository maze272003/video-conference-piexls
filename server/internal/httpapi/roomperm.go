package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"tilework/internal/authz"
	"tilework/internal/gamemap"
	"tilework/internal/store"
)

// Room membership endpoints. Everything resolves through authz.RoomAccess; foreign
// resources stay indistinguishable from missing ones (404).

// roomPerms resolves the caller's RoomPerms for {room} inside the workspace.
func (s *Server) roomPerms(ctx context.Context, ws *store.Workspace, az *authz.Ctx, areaID string, userID int64) (authz.RoomPerms, bool) {
	wsRole := authz.WorkspaceRole(ctx, s.st, az.Org.ID, ws.TeamID, userID)
	grants, err := s.st.RoomGrantUsers(ctx, ws.ID, areaID)
	if err != nil {
		return authz.RoomPerms{}, false
	}
	// merge the legacy access list as member grants (owner for assigned offices)
	var mode string
	var users []int64
	found := false
	for _, a := range ws.MapAreas() {
		if a.ID == areaID {
			mode = a.Access.Mode
			users = a.Access.Users
			found = true
			break
		}
	}
	if !found {
		// a non-existent area is indistinguishable from an invisible one
		return authz.RoomPerms{}, false
	}
	grantRole := grants[userID]
	return authz.RoomAccess(wsRole, mode, users, userID, grants, grantRole), true
}

// listRoomMembers: View permission; returns grants plus the caller's own permissions.
func (s *Server) listRoomMembers(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	areaID := r.PathValue("room")
	grants, err := s.st.RoomGrants(r.Context(), az.Org.ID, ws.ID, areaID)
	if err != nil {
		s.log.Error("room grants", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	perms, ok := s.roomPerms(r.Context(), ws, az, areaID, az.UserID)
	if !ok || !perms.View {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such room"}) // no existence leak
		return
	}
	if grants == nil {
		grants = []store.RoomGrant{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": grants, "myPerms": perms})
}

// addRoomMember: Moderate (member/guest) or Manage (owner/moderator targets); actor
// authority capped by authz.CanGrantRole; no self-grants; org members only (store proof).
func (s *Server) addRoomMember(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	areaID := r.PathValue("room")
	if !s.adminLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	perms, ok := s.roomPerms(r.Context(), ws, az, areaID, az.UserID)
	if !ok || !perms.Moderate {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "moderator only"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	var req struct {
		UserID int64  `json:"userId"`
		Role   string `json:"role"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	if req.UserID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid user"})
		return
	}
	if req.Role == "" {
		req.Role = "member"
	}
	actorRole := perms.Role
	if !authz.CanGrantRole(actorRole, req.Role, req.UserID == az.UserID) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": store.ErrGrantTooHigh.Error()})
		return
	}
	err := s.st.AddRoomGrant(r.Context(), az.Org.ID, ws.ID, areaID, req.UserID, req.Role, az.UserID)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
		return
	case errors.Is(err, store.ErrNoRoom):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such room"})
		return
	case errors.Is(err, store.ErrAlreadyMember):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "already a member"})
		return
	case errors.Is(err, store.ErrInvalidRole):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("add room grant", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.reloadWorkspaceMap(r, az.Org.ID, ws.ID)
	writeJSON(w, http.StatusOK, map[string]any{"added": req.UserID, "role": req.Role})
}

// changeRoomMemberRole / removeRoomMember: authority per authz.CanModifyGrant; the
// last-owner guard lives in the store transaction (409).
func (s *Server) changeRoomMemberRole(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	areaID := r.PathValue("room")
	userID, perr := strconv.ParseInt(r.PathValue("user"), 10, 64)
	if perr != nil || userID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid user"})
		return
	}
	if !s.adminLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	perms, ok := s.roomPerms(r.Context(), ws, az, areaID, az.UserID)
	if !ok || !perms.Moderate {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "moderator only"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	var req struct {
		Role string `json:"role"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	current, err := s.st.RoomGrantFor(r.Context(), ws.ID, areaID, userID)
	if err != nil {
		s.log.Error("room grant lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if current == "" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
		return
	}
	if !authz.CanModifyGrant(perms.Role, current) || !authz.CanGrantRole(perms.Role, req.Role, userID == az.UserID) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": store.ErrGrantTooHigh.Error()})
		return
	}
	err = s.st.SetRoomGrantRole(r.Context(), az.Org.ID, ws.ID, areaID, userID, req.Role, az.UserID)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
		return
	case errors.Is(err, store.ErrLastOwner):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrInvalidRole):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("room grant role", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.reloadWorkspaceMap(r, az.Org.ID, ws.ID)
	writeJSON(w, http.StatusOK, map[string]any{"role": req.Role})
}

func (s *Server) removeRoomMember(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	areaID := r.PathValue("room")
	userID, perr := strconv.ParseInt(r.PathValue("user"), 10, 64)
	if perr != nil || userID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid user"})
		return
	}
	if !s.adminLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	perms, ok := s.roomPerms(r.Context(), ws, az, areaID, az.UserID)
	if !ok || !perms.Moderate {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "moderator only"})
		return
	}
	current, err := s.st.RoomGrantFor(r.Context(), ws.ID, areaID, userID)
	if err != nil {
		s.log.Error("room grant lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if current == "" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
		return
	}
	if !authz.CanModifyGrant(perms.Role, current) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": store.ErrGrantTooHigh.Error()})
		return
	}
	err = s.st.RemoveRoomGrant(r.Context(), az.Org.ID, ws.ID, areaID, userID, az.UserID)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
		return
	case errors.Is(err, store.ErrLastOwner):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("remove room grant", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.reloadWorkspaceMap(r, az.Org.ID, ws.ID)
	writeJSON(w, http.StatusOK, map[string]any{"removed": userID})
}

// roomInfo returns one room with the caller's resolved permissions (View required).
func (s *Server) roomInfo(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	areaID := r.PathValue("room")
	perms, ok := s.roomPerms(r.Context(), ws, az, areaID, az.UserID)
	if !ok || !perms.View {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such room"})
		return
	}
	for _, a := range ws.MapAreas() {
		if a.ID == areaID {
			writeJSON(w, http.StatusOK, map[string]any{"room": map[string]any{
				"id": a.ID, "name": a.Name, "kind": a.Kind, "access": a.Access.Mode, "capacity": a.Capacity,
			}, "myPerms": perms})
			return
		}
	}
	writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such room"})
}

var _ = gamemap.AccessOpen

// roomGrantSnapshot is one office's merged room grants: the room_grants table plus the
// legacy map-JSON access lists (read as member grants; assigned offices as owners).
type roomGrantSnapshot struct {
	areas map[string]map[int64]string
}

// roomGrantsFor loads the snapshot for one office (called on world start and after every
// map/permission mutation — never on the movement path).
func (s *Server) roomGrantsFor(ctx context.Context, officeID int64) *roomGrantSnapshot {
	snap := &roomGrantSnapshot{areas: map[string]map[int64]string{}}
	rows, err := s.st.DB.QueryContext(ctx, `SELECT area_id, user_id, role FROM room_grants WHERE office_id=?`, officeID)
	if err == nil {
		for rows.Next() {
			var aid string
			var uid int64
			var role string
			if rows.Scan(&aid, &uid, &role) == nil {
				if snap.areas[aid] == nil {
					snap.areas[aid] = map[int64]string{}
				}
				snap.areas[aid][uid] = role
			}
		}
		rows.Close()
	}
	// legacy lists from the stored map keep pre-Phase-6 rooms working
	if w, err := s.st.OfficeByID(ctx, officeID); err == nil {
		var m gamemap.Map
		if json.Unmarshal([]byte(w.MapJSON), &m) == nil {
			for _, a := range m.Areas {
				if a.Access.Mode != gamemap.AccessList && a.Access.Mode != gamemap.AccessOffice {
					continue
				}
				for _, uid := range a.Access.Users {
					if snap.areas[a.ID] == nil {
						snap.areas[a.ID] = map[int64]string{}
					}
					if _, ok := snap.areas[a.ID][uid]; !ok {
						if a.Access.Mode == gamemap.AccessOffice {
							snap.areas[a.ID][uid] = "owner"
						} else {
							snap.areas[a.ID][uid] = "member"
						}
					}
				}
			}
		}
	}
	return snap
}
