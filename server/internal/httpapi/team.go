package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"tilework/internal/authz"
	"tilework/internal/store"
)

// Team endpoints. Teams are always resolved through the path's organization; a foreign team
// id or slug is indistinguishable from a missing one (404). Guests have no team visibility.

// teamRef resolves {team} (slug or id) within the path's organization for non-guest members.
func (s *Server) teamRef(w http.ResponseWriter, r *http.Request) (*store.Team, *authz.Ctx, string, bool) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return nil, nil, "", false
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return nil, nil, "", false
	}
	if az.OrgRole == "guest" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		return nil, nil, "", false
	}
	ref := r.PathValue("team")
	var team *store.Team
	if id, perr := strconv.ParseInt(ref, 10, 64); perr == nil && id > 0 {
		team, err = s.st.TeamByID(r.Context(), org.ID, id)
	} else {
		team, err = s.st.TeamBySlug(r.Context(), org.ID, ref)
	}
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such team"})
		return nil, nil, "", false
	}
	if err != nil {
		s.log.Error("team lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return nil, nil, "", false
	}
	teamRole, err := az.TeamRole(r.Context(), team.ID)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		s.log.Error("team role", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return nil, nil, "", false
	}
	return team, az, teamRole, true
}

func (s *Server) teamJSON(ctx context.Context, tm *store.Team, teamRole string) map[string]any {
	dept := map[string]any{"id": 0, "name": ""}
	if tm.DepartmentID != 0 {
		dept["id"] = tm.DepartmentID
		if dn, err := s.st.DepartmentName(ctx, tm.OrgID, tm.DepartmentID); err == nil {
			dept["name"] = dn
		}
	}
	return map[string]any{
		"id": tm.ID, "orgId": tm.OrgID, "slug": tm.Slug, "name": tm.Name,
		"description": tm.Description, "status": tm.Status, "department": dept,
		"myRole": teamRole, "createdAt": tm.CreatedAt,
	}
}

// s_deptName is a tiny helper so teamJSON can name the department without a store handle.

func teamSummaryJSON(ts store.TeamSummary) map[string]any {
	return map[string]any{
		"id": ts.ID, "slug": ts.Slug, "name": ts.Name, "description": ts.Description,
		"status": ts.Status, "deptId": ts.DeptID, "deptName": ts.DeptName,
		"members": ts.Members, "myRole": ts.MyRole, "createdAt": ts.CreatedAt,
	}
}

type teamReq struct {
	Name         string  `json:"name"`
	Slug         string  `json:"slug"`
	Description  *string `json:"description"`
	DepartmentID *int64  `json:"departmentId"`
	ClearDept    bool    `json:"clearDepartment"`
	Status       string  `json:"status"`
}

// listTeams: any non-guest member; grouped client-side by deptName.
func (s *Server) listTeams(w http.ResponseWriter, r *http.Request) {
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
	teams, err := s.st.TeamsForOrg(r.Context(), org.ID)
	if err != nil {
		s.log.Error("list teams", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	out := []map[string]any{}
	for _, ts := range teams {
		myRole, _ := s.st.TeamRole(r.Context(), org.ID, ts.ID, se.UserID)
		ts.MyRole = myRole
		out = append(out, teamSummaryJSON(ts))
	}
	writeJSON(w, http.StatusOK, map[string]any{"teams": out})
}

// createTeam: org owners/admins only; the creator becomes the team owner.
func (s *Server) createTeam(w http.ResponseWriter, r *http.Request) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	}
	if !az.Can(authz.PermTeamManage) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req teamReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	name := strings.TrimSpace(req.Name)
	if utf8.RuneCountInString(name) < 2 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "name must have 2 to 60 characters"})
		return
	}
	if utf8.RuneCountInString(name) > 60 {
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
	teamID, err := s.st.CreateTeam(r.Context(), org.ID, req.DepartmentID, slug, name, description, se.UserID)
	switch {
	case errors.Is(err, store.ErrSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "slug already in use"})
		return
	case errors.Is(err, store.ErrInvalidSlug), errors.Is(err, store.ErrInvalidName):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such department"})
		return
	case err != nil:
		s.log.Error("create team", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	team, err := s.st.TeamByID(r.Context(), org.ID, teamID)
	if err != nil {
		s.log.Error("team reload", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	_ = s.st.SetOnboardingStep(r.Context(), org.ID, 3) // wizard: first team created
	s.auditOrg(r, org.ID, se.UserID, "team.create", team.ID, team.Slug, "")
	writeJSON(w, http.StatusOK, s.teamJSON(r.Context(), team, "owner"))
}

// getTeam: non-guest members.
func (s *Server) getTeam(w http.ResponseWriter, r *http.Request) {
	team, az, teamRole, ok := s.teamRef(w, r)
	if !ok {
		return
	}
	writeJSON(w, http.StatusOK, s.teamJSON(r.Context(), team, teamRole))
	_ = az
}

// patchTeam: management permission on this exact team (org admins or the team's own owners/admins).
func (s *Server) patchTeam(w http.ResponseWriter, r *http.Request) {
	team, az, teamRole, ok := s.teamRef(w, r)
	if !ok {
		return
	}
	if !authz.CanManageTeam(az.OrgRole, teamRole) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req teamReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	var name, description, slug *string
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
	if req.Slug != "" && req.Slug != team.Slug {
		slug = &req.Slug
	}
	var deptID *int64
	if req.DepartmentID != nil && *req.DepartmentID > 0 {
		deptID = req.DepartmentID
	}
	team, err := s.st.UpdateTeam(r.Context(), az.Org.ID, team.ID, name, description, slug, deptID, req.ClearDept)
	switch {
	case errors.Is(err, store.ErrSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "slug already in use"})
		return
	case errors.Is(err, store.ErrInvalidSlug), errors.Is(err, store.ErrInvalidName):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such team or department"})
		return
	case err != nil:
		s.log.Error("update team", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "team.update", team.ID, team.Slug, "")
	writeJSON(w, http.StatusOK, s.teamJSON(r.Context(), team, teamRole))
}

// setTeamStatus archives or restores a team.
func (s *Server) setTeamStatus(w http.ResponseWriter, r *http.Request) {
	team, az, teamRole, ok := s.teamRef(w, r)
	if !ok {
		return
	}
	if !authz.CanManageTeam(az.OrgRole, teamRole) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	var req teamReq
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	if req.Status != "active" && req.Status != "archived" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid status"})
		return
	}
	if err := s.st.SetTeamStatus(r.Context(), az.Org.ID, team.ID, req.Status); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such team"})
			return
		}
		s.log.Error("team status", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "team.status", team.ID, team.Slug, req.Status)
	writeJSON(w, http.StatusOK, map[string]any{"status": req.Status})
}

// deleteTeam: management permission; workspaces survive unassigned.
func (s *Server) deleteTeam(w http.ResponseWriter, r *http.Request) {
	team, az, teamRole, ok := s.teamRef(w, r)
	if !ok {
		return
	}
	if !authz.CanManageTeam(az.OrgRole, teamRole) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	if err := s.st.DeleteTeam(r.Context(), az.Org.ID, team.ID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such team"})
			return
		}
		s.log.Error("delete team", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "team.delete", team.ID, team.Slug, "")
	writeJSON(w, http.StatusOK, map[string]any{"deleted": team.ID})
}

// listTeamMembers: non-guest members.
func (s *Server) listTeamMembers(w http.ResponseWriter, r *http.Request) {
	team, az, _, ok := s.teamRef(w, r)
	if !ok {
		return
	}
	members, err := s.st.TeamMembers(r.Context(), az.Org.ID, team.ID)
	if err != nil {
		s.log.Error("team members", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if members == nil {
		members = []store.TeamMemberInfo{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": members})
}

// addTeamMember: management permission; the added user must already be an organization
// member and cannot be a guest (both proven in the store transaction).
func (s *Server) addTeamMember(w http.ResponseWriter, r *http.Request) {
	team, az, teamRole, ok := s.teamRef(w, r)
	if !ok {
		return
	}
	if !authz.CanManageTeam(az.OrgRole, teamRole) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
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
	if req.Role == "owner" && teamRole != "owner" && az.OrgRole != "owner" && az.OrgRole != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "owner only"}) // a team admin cannot mint owners
		return
	}
	if err := s.st.AddTeamMember(r.Context(), az.Org.ID, team.ID, req.UserID, req.Role); err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such organization member"})
			return
		case errors.Is(err, store.ErrAlreadyMember):
			writeJSON(w, http.StatusConflict, map[string]string{"error": "already a member"})
			return
		case errors.Is(err, store.ErrInvalidRole):
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid role"})
			return
		}
		s.log.Error("add team member", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "team.member.add", req.UserID, "", "team="+team.Slug+" role="+req.Role)
	writeJSON(w, http.StatusOK, map[string]any{"added": req.UserID})
}

// changeTeamMemberRole: management permission; the last owner cannot be demoted.
func (s *Server) changeTeamMemberRole(w http.ResponseWriter, r *http.Request) {
	team, az, teamRole, ok := s.teamRef(w, r)
	if !ok {
		return
	}
	if !authz.CanManageTeam(az.OrgRole, teamRole) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	userID, perr := strconv.ParseInt(r.PathValue("user"), 10, 64)
	if perr != nil || userID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid user"})
		return
	}
	var req struct {
		Role string `json:"role"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	// touching an owner (promote to owner, demote or remove one) needs org admins or the team owner
	if (req.Role == "owner" || s.targetIsOwner(r.Context(), az.Org.ID, team.ID, userID)) && teamRole != "owner" && az.OrgRole != "owner" && az.OrgRole != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "owner only"})
		return
	}
	if err := s.st.ChangeTeamMemberRole(r.Context(), az.Org.ID, team.ID, userID, req.Role); err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
			return
		case errors.Is(err, store.ErrConflict):
			writeJSON(w, http.StatusConflict, map[string]string{"error": "the last owner cannot be demoted"})
			return
		case errors.Is(err, store.ErrInvalidRole):
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid role"})
			return
		}
		s.log.Error("team role", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "team.member.role", userID, "", "team="+team.Slug+" role="+req.Role)
	writeJSON(w, http.StatusOK, map[string]any{"role": req.Role})
}

// removeTeamMember: management permission; the last owner cannot be removed.
func (s *Server) removeTeamMember(w http.ResponseWriter, r *http.Request) {
	team, az, teamRole, ok := s.teamRef(w, r)
	if !ok {
		return
	}
	if !authz.CanManageTeam(az.OrgRole, teamRole) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	userID, perr := strconv.ParseInt(r.PathValue("user"), 10, 64)
	if perr != nil || userID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid user"})
		return
	}
	if s.targetIsOwner(r.Context(), az.Org.ID, team.ID, userID) && teamRole != "owner" && az.OrgRole != "owner" && az.OrgRole != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "owner only"}) // removing an owner needs org admins or the team owner
		return
	}
	if err := s.st.RemoveTeamMember(r.Context(), az.Org.ID, team.ID, userID); err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
			return
		case errors.Is(err, store.ErrConflict):
			writeJSON(w, http.StatusConflict, map[string]string{"error": "the last owner cannot be removed"})
			return
		}
		s.log.Error("remove team member", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "team.member.remove", userID, "", "team="+team.Slug)
	writeJSON(w, http.StatusOK, map[string]any{"removed": userID})
}

// targetIsOwner reports whether the target user is currently a team owner (unknown: false).
func (s *Server) targetIsOwner(ctx context.Context, orgID, teamID, userID int64) bool {
	role, err := s.st.TeamRole(ctx, orgID, teamID, userID)
	return err == nil && role == "owner"
}
