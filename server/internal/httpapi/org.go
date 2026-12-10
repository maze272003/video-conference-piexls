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

// Organization endpoints (phase 1): create, inspect, update, switch. Every handler resolves
// the organization from the path and re-validates membership against the session's user, so
// a forged id or slug from another tenant is indistinguishable from a missing one (404).

// orgRef resolves a path value that may be a slug or a numeric id and requires membership.
// A non-member gets the same 404 as a missing organization (no existence leak).
func (s *Server) orgRef(w http.ResponseWriter, r *http.Request) (*store.Organization, *store.Session, string, bool) {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return nil, nil, "", false
	}
	ref := r.PathValue("org")
	var org *store.Organization
	if id, perr := strconv.ParseInt(ref, 10, 64); perr == nil && id > 0 {
		org, err = s.st.OrganizationByID(r.Context(), id)
	} else {
		org, err = s.st.OrganizationBySlug(r.Context(), ref)
	}
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such organization"})
		return nil, nil, "", false
	}
	if err != nil {
		s.log.Error("org lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return nil, nil, "", false
	}
	role, err := s.st.OrgRole(r.Context(), org.ID, se.UserID)
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such organization"})
		return nil, nil, "", false
	}
	if err != nil {
		s.log.Error("org role", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return nil, nil, "", false
	}
	return org, se, role, true
}

func orgJSON(o *store.Organization, role string) map[string]any {
	return map[string]any{
		"id": o.ID, "slug": o.Slug, "name": o.Name, "description": o.Description,
		"logoSpec": o.LogoSpec, "status": o.Status, "allowJoinRequests": o.AllowJoinRequests,
		"onboardingDone": o.OnboardingDone, "myRole": role, "createdAt": o.CreatedAt,
	}
}

// orgReq: pointer fields distinguish "absent" from "clear" in PATCH bodies.
type orgReq struct {
	Name              string  `json:"name"`
	Slug              string  `json:"slug"`
	Description       *string `json:"description"`
	LogoSpec          *string `json:"logoSpec"`
	AllowJoinRequests *bool   `json:"allowJoinRequests"`
}

// cleanOrgName bounds an organization name (display text, longer than player names).
func cleanOrgName(n string) string {
	n = strings.TrimSpace(n)
	if r := []rune(n); len(r) > 60 {
		n = string(r[:60])
	}
	return n
}

// createOrg: any authenticated account may create an organization and becomes its owner.
func (s *Server) createOrg(w http.ResponseWriter, r *http.Request) {
	if !s.orgLim.Allow(s.clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req orgReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	name := cleanOrgName(req.Name)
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
	description, logoSpec := "", ""
	if req.Description != nil {
		if utf8.RuneCountInString(*req.Description) > 300 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "description too long"})
			return
		}
		description = strings.TrimSpace(*req.Description)
	}
	if req.LogoSpec != nil {
		if utf8.RuneCountInString(*req.LogoSpec) > 200 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "logo spec too long"})
			return
		}
		logoSpec = *req.LogoSpec
	}
	org, err := s.st.CreateOrganization(r.Context(), slug, name, description, logoSpec, se.UserID)
	switch {
	case errors.Is(err, store.ErrSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "slug already in use"})
		return
	case errors.Is(err, store.ErrInvalidSlug), errors.Is(err, store.ErrInvalidName):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("create org", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	// the creator's session moves to the new organization (onboarding continues there)
	if c, cerr := r.Cookie(cookieName); cerr == nil {
		if serr := s.st.SwitchSessionOrg(r.Context(), c.Value, org.ID, se.UserID); serr != nil {
			s.log.Error("bind org session", "err", serr)
		}
	}
	_ = s.st.SetOnboardingStep(r.Context(), org.ID, 2) // wizard: organization created
	s.auditOrg(r, org.ID, se.UserID, "org.create", org.ID, org.Slug, "")
	writeJSON(w, http.StatusOK, orgJSON(org, "owner"))
}

// getOrg: members only, by slug or id; carries dashboard counters.
func (s *Server) getOrg(w http.ResponseWriter, r *http.Request) {
	org, se, role, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	var members, departments int
	if err := s.st.DB.QueryRowContext(r.Context(), `SELECT
(SELECT COUNT(*) FROM organization_members WHERE org_id=?),
(SELECT COUNT(*) FROM departments WHERE org_id=?)`, org.ID, org.ID).Scan(&members, &departments); err != nil {
		s.log.Error("org counts", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	out := orgJSON(org, role)
	out["members"] = members
	out["departments"] = departments
	_ = se
	writeJSON(w, http.StatusOK, out)
}

// patchOrg: org.settings permission; pointer fields apply only when present.
func (s *Server) patchOrg(w http.ResponseWriter, r *http.Request) {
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
	if !s.orgLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req orgReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	var name, description, logoSpec, slug *string
	if req.Name != "" {
		n := cleanOrgName(req.Name)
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
	if req.LogoSpec != nil {
		if utf8.RuneCountInString(*req.LogoSpec) > 200 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "logo spec too long"})
			return
		}
		logoSpec = req.LogoSpec
	}
	if req.Slug != "" && req.Slug != org.Slug {
		slug = &req.Slug
	}
	org, err = s.st.UpdateOrganization(r.Context(), org.ID, name, description, logoSpec, slug, req.AllowJoinRequests)
	switch {
	case errors.Is(err, store.ErrSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "slug already in use"})
		return
	case errors.Is(err, store.ErrInvalidSlug):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such organization"})
		return
	case err != nil:
		s.log.Error("update org", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, org.ID, se.UserID, "org.update", org.ID, org.Slug, "")
	writeJSON(w, http.StatusOK, orgJSON(org, az.OrgRole))
}

// switchOrg: any member may move their own session to an active organization they belong to.
// Missing organizations and non-memberships answer 404, like every other org route, so this
// endpoint cannot be used to probe which organizations exist.
func (s *Server) switchOrg(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		// requests without a valid session keep the shared IP guard (flood damping);
		// signed-in users get their own budget below instead of sharing this bucket.
		if !s.authLim.Allow(s.clientIP(r)) {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
			return
		}
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	// per-user key (the joinrequest.go pattern): behind one reverse proxy or one test IP,
	// each account has its own switch budget.
	if !s.authLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	ref := r.PathValue("org")
	var org *store.Organization
	if id, perr := strconv.ParseInt(ref, 10, 64); perr == nil && id > 0 {
		org, err = s.st.OrganizationByID(r.Context(), id)
	} else {
		org, err = s.st.OrganizationBySlug(r.Context(), ref)
	}
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such organization"})
		return
	}
	c, cerr := r.Cookie(cookieName)
	if cerr != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if err := s.st.SwitchSessionOrg(r.Context(), c.Value, org.ID, se.UserID); err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such organization"})
			return
		case errors.Is(err, store.ErrUnavailable):
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
			return
		}
		s.log.Error("switch org", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	role, _ := s.st.OrgRole(r.Context(), org.ID, se.UserID)
	writeJSON(w, http.StatusOK, orgJSON(org, role))
}

// auditOrg records an organization-scoped admin action (no content, ids and slugs only).
func (s *Server) auditOrg(r *http.Request, orgID, actorID int64, action string, targetID int64, targetName, detail string) {
	if err := s.st.Audit(r.Context(), orgID, 0, actorID, action, targetID, targetName, detail); err != nil {
		s.log.Error("audit org", "action", action, "err", err)
	}
}
