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

// Department endpoints. All resolve the department through the path's organization and
// re-check membership, so cross-tenant identifiers are indistinguishable from missing ones.
// Mutations require org.settings (owner/admin) or the department-admin role on that exact
// department — a department admin of one department never gains another's.

// deptRef resolves {dept} (slug or id) within the path's organization and returns the authz
// context plus the caller's department role. Non-members of the org get 404; members without
// the department get 404 too (departments are internal, never probed).
func (s *Server) deptRef(w http.ResponseWriter, r *http.Request) (*store.Department, *authz.Ctx, string, bool) {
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
		// guests have no department visibility at all: deny before any lookup so the 403 does
		// not reveal whether a department exists
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		return nil, nil, "", false
	}
	ref := r.PathValue("dept")
	var dept *store.Department
	if id, perr := strconv.ParseInt(ref, 10, 64); perr == nil && id > 0 {
		dept, err = s.st.DepartmentByID(r.Context(), org.ID, id)
	} else {
		dept, err = s.st.DepartmentBySlug(r.Context(), org.ID, ref)
	}
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such department"})
		return nil, nil, "", false
	}
	if err != nil {
		s.log.Error("department lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return nil, nil, "", false
	}
	deptRole, err := az.DeptRole(r.Context(), dept.ID)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		s.log.Error("department role", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return nil, nil, "", false
	}
	if !az.Can(authz.PermOrgMembers) && deptRole == "" {
		// plain members may look, guests may not: guests have no department visibility
		if az.OrgRole == "guest" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
			return nil, nil, "", false
		}
	}
	return dept, az, deptRole, true
}

// canManageDepartment: org owners/admins, or the department's own admin.
func canManageDepartment(az *authz.Ctx, deptRole string) bool {
	return authz.CanManageDepartment(az.OrgRole, deptRole)
}

type deptReq struct {
	Name        string  `json:"name"`
	Slug        string  `json:"slug"`
	Description *string `json:"description"`
}

func cleanDeptName(n string) string {
	n = strings.TrimSpace(n)
	if r := []rune(n); len(r) > 60 {
		n = string(r[:60])
	}
	return n
}

func deptJSON(d *store.Department, deptRole string) map[string]any {
	return map[string]any{
		"id": d.ID, "orgId": d.OrgID, "slug": d.Slug, "name": d.Name,
		"description": d.Description, "myRole": deptRole, "createdAt": d.CreatedAt,
	}
}

// createDepartment: org owners/admins only (department admins of one department cannot mint
// sibling departments).
func (s *Server) createDepartment(w http.ResponseWriter, r *http.Request) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	}
	if !az.Can(authz.PermDeptManage) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req deptReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	name := cleanDeptName(req.Name)
	if name == "" || utf8.RuneCountInString(name) < 2 {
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
	dept, err := s.st.CreateDepartment(r.Context(), org.ID, slug, name, description, se.UserID)
	switch {
	case errors.Is(err, store.ErrSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "slug already in use"})
		return
	case errors.Is(err, store.ErrInvalidSlug):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("create department", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, org.ID, se.UserID, "dept.create", dept.ID, dept.Slug, "")
	writeJSON(w, http.StatusOK, deptJSON(dept, "admin"))
}

// listDepartments: any non-guest member.
func (s *Server) listDepartments(w http.ResponseWriter, r *http.Request) {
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
	depts, err := s.st.DepartmentsForOrg(r.Context(), org.ID)
	if err != nil {
		s.log.Error("list departments", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if depts == nil {
		depts = []store.DepartmentSummary{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"departments": depts})
}

// getDepartment: non-guest members.
func (s *Server) getDepartment(w http.ResponseWriter, r *http.Request) {
	dept, az, deptRole, ok := s.deptRef(w, r)
	if !ok {
		return
	}
	if az.OrgRole == "guest" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		return
	}
	_ = deptRole
	writeJSON(w, http.StatusOK, deptJSON(dept, deptRole))
}

// patchDepartment: management permission on this exact department.
func (s *Server) patchDepartment(w http.ResponseWriter, r *http.Request) {
	dept, az, deptRole, ok := s.deptRef(w, r)
	if !ok {
		return
	}
	if !canManageDepartment(az, deptRole) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req deptReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	var name, description, slug *string
	if req.Name != "" {
		n := cleanDeptName(req.Name)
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
	if req.Slug != "" && req.Slug != dept.Slug {
		slug = &req.Slug
	}
	dept, err := s.st.UpdateDepartment(r.Context(), az.Org.ID, dept.ID, name, description, slug)
	switch {
	case errors.Is(err, store.ErrSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "slug already in use"})
		return
	case errors.Is(err, store.ErrInvalidSlug):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such department"})
		return
	case err != nil:
		s.log.Error("update department", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "dept.update", dept.ID, dept.Slug, "")
	writeJSON(w, http.StatusOK, deptJSON(dept, deptRole))
}

// deleteDepartment: management permission on this exact department.
func (s *Server) deleteDepartment(w http.ResponseWriter, r *http.Request) {
	dept, az, deptRole, ok := s.deptRef(w, r)
	if !ok {
		return
	}
	if !canManageDepartment(az, deptRole) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	if err := s.st.DeleteDepartment(r.Context(), az.Org.ID, dept.ID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such department"})
			return
		}
		s.log.Error("delete department", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "dept.delete", dept.ID, dept.Slug, "")
	writeJSON(w, http.StatusOK, map[string]any{"deleted": dept.ID})
}

// listDepartmentMembers: non-guest members.
func (s *Server) listDepartmentMembers(w http.ResponseWriter, r *http.Request) {
	dept, az, _, ok := s.deptRef(w, r)
	if !ok {
		return
	}
	if az.OrgRole == "guest" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "forbidden"})
		return
	}
	members, err := s.st.DepartmentMembers(r.Context(), az.Org.ID, dept.ID)
	if err != nil {
		s.log.Error("department members", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if members == nil {
		members = []store.DeptMember{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": members})
}

// addDepartmentMember: management permission; the added user must already be an organization
// member (proven in the store transaction — a cross-org user is a 404, not an attachment).
func (s *Server) addDepartmentMember(w http.ResponseWriter, r *http.Request) {
	dept, az, deptRole, ok := s.deptRef(w, r)
	if !ok {
		return
	}
	if !canManageDepartment(az, deptRole) {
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
	if err := s.st.AddDepartmentMember(r.Context(), az.Org.ID, dept.ID, req.UserID, req.Role); err != nil {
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
		s.log.Error("add department member", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "dept.member.add", req.UserID, "", "dept="+dept.Slug)
	writeJSON(w, http.StatusOK, map[string]any{"added": req.UserID})
}

// removeDepartmentMember: management permission on this exact department.
func (s *Server) removeDepartmentMember(w http.ResponseWriter, r *http.Request) {
	dept, az, deptRole, ok := s.deptRef(w, r)
	if !ok {
		return
	}
	if !canManageDepartment(az, deptRole) {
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
	if err := s.st.RemoveDepartmentMember(r.Context(), az.Org.ID, dept.ID, userID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
			return
		}
		s.log.Error("remove department member", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, az.Org.ID, az.UserID, "dept.member.remove", userID, "", "dept="+dept.Slug)
	writeJSON(w, http.StatusOK, map[string]any{"removed": userID})
}

// listOrgMembers: any non-guest member (department member picker, dashboard counts).
func (s *Server) listOrgMembers(w http.ResponseWriter, r *http.Request) {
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
	members, err := s.st.OrganizationMembers(r.Context(), org.ID)
	if err != nil {
		s.log.Error("org members", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if members == nil {
		members = []store.OrgMember{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": members})
}

// completeOnboarding: org settings permission; records that the wizard finished so existing
// users are never pushed through it again.
func (s *Server) completeOnboarding(w http.ResponseWriter, r *http.Request) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	}
	if !az.Can(authz.PermOrgSettings) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	if err := s.st.SetOnboardingDone(r.Context(), org.ID, true); err != nil {
		s.log.Error("onboarding complete", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, org.ID, se.UserID, "org.onboarding.complete", org.ID, org.Slug, "")
	writeJSON(w, http.StatusNoContent, nil)
}
