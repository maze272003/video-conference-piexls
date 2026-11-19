package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"tilework/internal/authz"
	"tilework/internal/store"
)

// Workspace and room endpoints. Every handler re-resolves the organization and workspace
// from the path and evaluates access server-side; slugs are never credentials.

// wsRef resolves {workspace} (id or ws_slug) within the path's organization and evaluates
// membership. Archived workspaces answer 404 (they cannot be entered or edited).
func (s *Server) wsRef(w http.ResponseWriter, r *http.Request) (*store.Workspace, *authz.Ctx, bool) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return nil, nil, false
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return nil, nil, false
	}
	ws, err := s.st.ResolveWorkspace(r.Context(), org.ID, r.PathValue("workspace"))
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such workspace"})
		return nil, nil, false
	}
	if err != nil {
		s.log.Error("workspace lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return nil, nil, false
	}
	if ws.Archived {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such workspace"})
		return nil, nil, false
	}
	return ws, az, true
}

// canEnter: org admins always; access=org any member; access=team team members. Guests and
// archived workspaces are refused (store.CanJoinWorkspace).
func (s *Server) canEnter(w http.ResponseWriter, r *http.Request, orgID, wsID, userID int64) bool {
	ok, err := s.st.CanJoinWorkspace(r.Context(), orgID, wsID, userID)
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such workspace"})
		return false
	}
	if err != nil {
		s.log.Error("join check", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return false
	}
	if !ok {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "you cannot enter this workspace"})
		return false
	}
	return true
}

// canManageWorkspace: organization owners/admins, or team owners/admins on team workspaces.
func (s *Server) canManageWorkspace(r *http.Request, az *authz.Ctx, ws *store.Workspace) bool {
	if az.Can(authz.PermWsEdit) && (az.OrgRole == "owner" || az.OrgRole == "admin") {
		return true
	}
	if ws.TeamID == 0 {
		return false
	}
	teamRole, err := az.TeamRole(r.Context(), ws.TeamID)
	if err != nil {
		return false
	}
	return authz.CanManageTeam(az.OrgRole, teamRole)
}

func workspaceJSON(w *store.Workspace, myRole string) map[string]any {
	return map[string]any{
		"id": w.ID, "orgId": w.OrgID, "teamId": w.TeamID, "slug": w.WsSlug,
		"name": w.Name, "description": w.Description, "access": w.Access,
		"myRole": myRole, "createdAt": w.CreatedAt,
	}
}

type wsReq struct {
	Name        string  `json:"name"`
	Slug        string  `json:"slug"`
	Description *string `json:"description"`
	TeamID      *int64  `json:"teamId"`
	Access      string  `json:"access"`
}

// listWorkspaces: only the ones the caller may enter (plus archived for admins).
func (s *Server) listWorkspaces(w http.ResponseWriter, r *http.Request) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	}
	if az.OrgRole == "guest" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		return
	}
	admin := az.OrgRole == "owner" || az.OrgRole == "admin"
	list, err := s.st.WorkspacesForCaller(r.Context(), org.ID, se.UserID, admin)
	if err != nil {
		s.log.Error("list workspaces", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"workspaces": list})
}

// createWorkspace: org admins create org-wide and team workspaces; team owners/admins create
// workspaces for their own team.
func (s *Server) createWorkspace(w http.ResponseWriter, r *http.Request) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req wsReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	access := req.Access
	if access == "" {
		access = "team"
	}
	if access == "org" {
		if !az.Can(authz.PermWsEdit) || (az.OrgRole != "owner" && az.OrgRole != "admin") {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
			return
		}
	} else {
		// team workspace: org admins, or the target team's owners/admins
		allowed := az.OrgRole == "owner" || az.OrgRole == "admin"
		if !allowed && req.TeamID != nil {
			teamRole, terr := az.TeamRole(r.Context(), *req.TeamID)
			if terr == nil {
				allowed = teamRole == "owner" || teamRole == "admin"
			}
		}
		if !allowed {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
			return
		}
	}
	if !s.orgLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	name := strings.TrimSpace(req.Name)
	if utf8.RuneCountInString(name) < 2 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name must have 2 to 60 characters"})
		return
	}
	slug := store.Slugify(req.Slug)
	if slug == "" {
		slug = store.Slugify(name)
	}
	if !store.ValidSlug(slug) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": store.ErrInvalidSlug.Error()})
		return
	}
	description := ""
	if req.Description != nil {
		if utf8.RuneCountInString(*req.Description) > 300 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "description too long"})
			return
		}
		description = strings.TrimSpace(*req.Description)
	}
	ws, err := s.st.CreateWorkspace(r.Context(), org.ID, req.TeamID, slug, name, description, access, se.UserID)
	switch {
	case errors.Is(err, store.ErrSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "slug already in use"})
		return
	case errors.Is(err, store.ErrInvalidSlug), errors.Is(err, store.ErrInvalidName), errors.Is(err, store.ErrInvalidRole):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such team"})
		return
	case err != nil:
		s.log.Error("create workspace", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	myRole := "member"
	if access == "team" {
		if tr, terr := az.TeamRole(r.Context(), ws.TeamID); terr == nil {
			myRole = authz.EffectiveWorkspaceRole(az.OrgRole, tr)
		}
	} else {
		myRole = authz.EffectiveWorkspaceRole(az.OrgRole, "")
	}
	_ = s.st.SetOnboardingStep(r.Context(), org.ID, 4) // wizard: first workspace created
	s.auditOrg(r, org.ID, se.UserID, "ws.create", ws.ID, ws.WsSlug, "access="+access)
	writeJSON(w, http.StatusOK, workspaceJSON(ws, myRole))
}

// getWorkspace: entry-point resolution; returns the workspace and the caller's role.
func (s *Server) getWorkspace(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	ok, err := s.st.CanJoinWorkspace(r.Context(), az.Org.ID, ws.ID, az.UserID)
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such workspace"})
		return
	}
	if err != nil {
		s.log.Error("join check", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if !ok {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "you cannot enter this workspace"})
		return
	}
	teamRole := ""
	if ws.TeamID != 0 {
		teamRole, _ = az.TeamRole(r.Context(), ws.TeamID)
	}
	writeJSON(w, http.StatusOK, workspaceJSON(ws, authz.EffectiveWorkspaceRole(az.OrgRole, teamRole)))
}

// patchWorkspace: manage permission (org admins, or team owners/admins for team workspaces).
func (s *Server) patchWorkspace(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	teamRole := ""
	if ws.TeamID != 0 {
		teamRole, _ = az.TeamRole(r.Context(), ws.TeamID)
	}
	if !s.canManageWorkspace(r, az, ws) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req wsReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	var name, description, slug, access *string
	if req.Name != "" {
		n := strings.TrimSpace(req.Name)
		if utf8.RuneCountInString(n) < 2 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name must have 2 to 60 characters"})
			return
		}
		name = &n
	}
	if req.Description != nil {
		if utf8.RuneCountInString(*req.Description) > 300 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "description too long"})
			return
		}
		d := strings.TrimSpace(*req.Description)
		description = &d
	}
	if req.Slug != "" {
		sl := store.Slugify(req.Slug)
		if sl != ws.WsSlug {
			slug = &sl
		}
	}
	if req.Access != "" && req.Access != ws.Access {
		if req.Access == "org" && az.OrgRole != "owner" && az.OrgRole != "admin" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"}) // a team admin cannot widen a workspace to the whole organization
			return
		}
		access = &req.Access
		if ws.TeamID == 0 && *access == "team" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "a team-access workspace needs a team"})
			return
		}
	}
	ws, err := s.st.UpdateWorkspace(r.Context(), az.Org.ID, ws.ID, name, description, slug, access)
	switch {
	case errors.Is(err, store.ErrSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "slug already in use"})
		return
	case errors.Is(err, store.ErrInvalidSlug), errors.Is(err, store.ErrInvalidName), errors.Is(err, store.ErrInvalidRole):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such workspace"})
		return
	case err != nil:
		s.log.Error("update workspace", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "ws.update", ws.ID, ws.WsSlug, "")
	writeJSON(w, http.StatusOK, workspaceJSON(ws, authz.EffectiveWorkspaceRole(az.OrgRole, teamRole)))
}

// deleteWorkspace: org admins only; the map, positions and chat die with it.
func (s *Server) deleteWorkspace(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	if az.OrgRole != "owner" && az.OrgRole != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	// stop any live world so the next enter rebuilds from nothing
	s.forgetWorld(ws.ID)
	if err := s.st.DeleteWorkspace(r.Context(), az.Org.ID, ws.ID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such workspace"})
			return
		}
		s.log.Error("delete workspace", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "ws.delete", ws.ID, ws.WsSlug, "")
	writeJSON(w, http.StatusOK, map[string]any{"deleted": ws.ID})
}

// enterWorkspace: authorization, then bind the session to the workspace office. The office
// renderer stays exactly the same; only the bound office changes.
func (s *Server) enterWorkspace(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	if !s.canEnter(w, r, az.Org.ID, ws.ID, az.UserID) {
		return
	}
	c, cerr := r.Cookie(cookieName)
	if cerr != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if err := s.st.BindSessionOffice(r.Context(), c.Value, ws.ID); err != nil {
		s.log.Error("enter workspace", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	teamRole := ""
	if ws.TeamID != 0 {
		teamRole, _ = az.TeamRole(r.Context(), ws.TeamID)
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "ws.enter", ws.ID, ws.WsSlug, "")
	writeJSON(w, http.StatusOK, map[string]any{"officeId": ws.ID, "myRole": authz.EffectiveWorkspaceRole(az.OrgRole, teamRole)})
}

// ---- rooms ----

type roomReq struct {
	Name     string  `json:"name"`
	Slug     string  `json:"slug"`
	Access   *string `json:"access"`
	Capacity *int    `json:"capacity"`
	Archived *bool   `json:"archived"`
}

func (s *Server) roomManage(r *http.Request, az *authz.Ctx, ws *store.Workspace) bool {
	teamRole := ""
	if ws.TeamID != 0 {
		teamRole, _ = az.TeamRole(r.Context(), ws.TeamID)
	}
	return authz.EffectiveWorkspaceRole(az.OrgRole, teamRole) == "admin"
}

// listRooms: members and admins of the workspace; guests never reach wsRef-level routes for
// private workspaces, and room lists are workspace-internal.
func (s *Server) listRooms(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	ok, err := s.st.CanJoinWorkspace(r.Context(), az.Org.ID, ws.ID, az.UserID)
	if err != nil {
		s.log.Error("join check", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if !ok {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "you cannot enter this workspace"})
		return
	}
	rooms, err := s.st.WorkspaceRooms(r.Context(), az.Org.ID, ws.ID)
	if err != nil {
		s.log.Error("list rooms", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	// live occupancy + the caller's permissions per room (the room directory view):
	// occupancy is revealed ONLY for rooms the caller may view
	occ := map[string]int{}
	if wd := s.worldIfLoaded(ws.ID); wd != nil {
		if live, err := wd.AreaOccupancy(r.Context()); err == nil {
			occ = live
		}
	}
	for i := range rooms {
		perms, ok := s.roomPerms(r.Context(), ws, az, rooms[i].ID, az.UserID)
		if !ok {
			continue
		}
		rooms[i].MyPerms = perms
		if perms.View {
			rooms[i].Occupancy = occ[rooms[i].ID]
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"rooms": rooms})
}

// createRoom: workspace admins only.

// reloadWorkspaceMap hot-reloads the live world after a room mutation (a no-op when idle).
func (s *Server) reloadWorkspaceMap(r *http.Request, orgID, wsID int64) {
	// grant snapshots refresh even when no world is live yet: a later world start must not
	// read a cached pre-mutation snapshot
	s.invalidateRoomGrants(wsID)
	wd := s.worldIfLoaded(wsID)
	if wd == nil {
		return
	}
	cm, cerr := s.st.CompiledMap(r.Context(), orgID, wsID)
	if cerr != nil {
		s.log.Error("reload map", "err", cerr)
		return
	}
	if err := wd.ReloadMap(r.Context(), cm); err != nil {
		s.log.Error("reload map", "err", err)
	}
}
func (s *Server) createRoom(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	if !s.roomManage(r, az, ws) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req roomReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	slug := store.Slugify(req.Slug)
	if slug == "" {
		slug = store.Slugify(req.Name)
	}
	room, err := s.st.CreateRoom(r.Context(), az.Org.ID, ws.ID, slug, strings.TrimSpace(req.Name), derefStr(req.Access), derefInt(req.Capacity), az.UserID)
	switch {
	case errors.Is(err, store.ErrSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "slug already in use"})
		return
	case errors.Is(err, store.ErrInvalidSlug), errors.Is(err, store.ErrInvalidName), errors.Is(err, store.ErrInvalidRole):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("create room", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.reloadWorkspaceMap(r, az.Org.ID, ws.ID)
	s.auditOrg(r, az.Org.ID, az.UserID, "room.create", ws.ID, room.ID, "ws="+ws.WsSlug)
	writeJSON(w, http.StatusOK, map[string]any{"room": room})
}

// patchRoom: workspace admins only (name/slug/access/capacity/archive).
func (s *Server) patchRoom(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	if !s.roomManage(r, az, ws) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req roomReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	room, err := s.st.UpdateRoom(r.Context(), az.Org.ID, ws.ID, r.PathValue("room"), strPtr(req.Name), strPtr(req.Slug), req.Access, req.Capacity, req.Archived)
	switch {
	case errors.Is(err, store.ErrSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "slug already in use"})
		return
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such room"})
		return
	case errors.Is(err, store.ErrInvalidSlug), errors.Is(err, store.ErrInvalidName), errors.Is(err, store.ErrInvalidRole):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("patch room", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.reloadWorkspaceMap(r, az.Org.ID, ws.ID)
	s.auditOrg(r, az.Org.ID, az.UserID, "room.update", ws.ID, room.ID, "ws="+ws.WsSlug)
	// a live world picks the map change up on its next reload cycle
	writeJSON(w, http.StatusOK, map[string]any{"room": room})
}

// deleteRoom: workspace admins only; hard-removes the area from the map.
func (s *Server) deleteRoom(w http.ResponseWriter, r *http.Request) {
	ws, az, ok := s.wsRef(w, r)
	if !ok {
		return
	}
	if !s.roomManage(r, az, ws) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	roomID := r.PathValue("room")
	if err := s.st.DeleteRoom(r.Context(), az.Org.ID, ws.ID, roomID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such room"})
			return
		}
		s.log.Error("delete room", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.reloadWorkspaceMap(r, az.Org.ID, ws.ID)
	s.reloadWorkspaceMap(r, az.Org.ID, ws.ID)
	s.auditOrg(r, az.Org.ID, az.UserID, "room.delete", ws.ID, roomID, "ws="+ws.WsSlug)
	writeJSON(w, http.StatusOK, map[string]any{"deleted": roomID})
}

func strPtr(v string) *string {
	if v == "" {
		return nil
	}
	c := v
	return &c
}

func derefStr(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

func derefInt(v *int) int {
	if v == nil {
		return 0
	}
	return *v
}
