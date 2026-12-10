package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"tilework/internal/authz"
	"tilework/internal/mail"
	"tilework/internal/store"
)

// Invitation endpoints. Management lives under the organization scope; preview and
// acceptance are public (the token is the capability), acceptance requires an account.

func invJSON(i *store.Invitation, baseURL string, withLink bool) map[string]any {
	out := map[string]any{
		"id": i.ID, "orgId": i.OrgID, "teamId": i.TeamID, "type": i.Type,
		"role": i.Role, "maxUses": i.MaxUses, "uses": i.Uses, "status": i.Status,
		"message": i.Message, "expiresAt": i.ExpiresAt,
		"acceptedAt": i.AcceptedAt, "createdAt": i.CreatedAt,
		"emailSent": i.EmailSent, "emailError": i.EmailError,
	}
	if i.InvitedEmail != "" {
		out["invitedEmail"] = i.InvitedEmail
	}
	if withLink {
		out["url"] = baseURL + "/?invite=" + i.URLToken
	}
	return out
}

// createInvitation: organization invitations for org owners/admins; team invitations also
// for that team's owners/admins. The invited role is capped by the inviter's own grant.
// baseURL is the origin invitations links are built from (config ALLOWED_ORIGINS first entry).
func (s *Server) baseURL(r *http.Request) string {
	if s.cfg.PublicURL != "" {
		return s.cfg.PublicURL
	}
	scheme := "https" // production deployments terminate TLS at the proxy
	if s.cfg.Dev() && r.TLS == nil && r.Header.Get("X-Forwarded-Proto") != "https" {
		scheme = "http"
	}
	// the caller's own origin is the only one guaranteed to reach the user (vite proxies
	// /api on a different port than the app); it must be an allowed origin when configured
	if origin := r.Header.Get("Origin"); origin != "" {
		for _, allowed := range s.cfg.AllowedOrigins {
			if origin == "http://"+allowed || origin == "https://"+allowed || origin == allowed {
				return origin
			}
		}
	}
	return scheme + "://" + r.Host
}

func (s *Server) cookieValue(r *http.Request) string {
	c, err := r.Cookie(cookieName)
	if err != nil {
		return ""
	}
	return c.Value
}

// deliverInvitation emails the invitation when SMTP is configured and the invitation is
// addressed; otherwise the inviter shares the returned link. The outcome lands in the row.
func (s *Server) deliverInvitation(r *http.Request, org *store.Organization, inv *store.Invitation, raw, inviterName string) {
	if inv.InvitedEmail == "" {
		return
	}
	cfg := mail.Config{Host: s.cfg.SMTPHost, Port: s.cfg.SMTPPort, User: s.cfg.SMTPUser, Password: s.cfg.SMTPPassword, From: s.cfg.SMTPFrom, FromName: s.cfg.SMTPFromName}
	link := s.baseURL(r) + "/?invite=" + raw
	kind := inv.Type
	body := mail.InvitationText(kind, org.Name, "", inviterName, inv.Role, time.Unix(inv.ExpiresAt, 0).Format(time.RFC3339), link)
	subject := "Join " + org.Name
	if inv.TeamID > 0 {
		if tn, err := s.st.TeamName(r.Context(), org.ID, inv.TeamID); err == nil {
			body = mail.InvitationText("team", org.Name, tn, inviterName, inv.Role, time.Unix(inv.ExpiresAt, 0).Format(time.RFC3339), link)
			subject = "Join " + tn + " on " + org.Name
		}
	}
	if !cfg.Enabled() {
		_ = s.st.MarkInvitationEmail(r.Context(), org.ID, inv.ID, false, "smtp not configured; share the link manually")
		inv.EmailSent, inv.EmailError = 0, "smtp not configured; share the link manually"
		return
	}
	if err := cfg.Send(inv.InvitedEmail, subject, body); err != nil {
		s.log.Error("invitation email", "err", err)
		_ = s.st.MarkInvitationEmail(r.Context(), org.ID, inv.ID, false, err.Error())
		inv.EmailSent, inv.EmailError = 0, err.Error()
		return
	}
	_ = s.st.MarkInvitationEmail(r.Context(), org.ID, inv.ID, true, "")
	inv.EmailSent, inv.EmailError = 1, ""
}

func (s *Server) createInvitation(w http.ResponseWriter, r *http.Request) {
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
	var req struct {
		Type     string `json:"type"`
		TeamID   *int64 `json:"teamId"`
		TeamSlug string `json:"teamSlug"`
		Email    string `json:"email"`
		Role     string `json:"role"`
		MaxUses  int64  `json:"maxUses"`
		TTLDays  int64  `json:"ttlDays"`
		Message  string `json:"message"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	invType := req.Type
	if invType == "" {
		invType = "org"
	}
	// organization-scope invitations need the org invite permission; the team scope is
	// checked after the team resolves (team owners/admins may invite their own teams)
	if invType == "org" && !az.Can(authz.PermOrgInvite) && az.OrgRole != "owner" && az.OrgRole != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	role := req.Role
	if role == "" {
		role = "member"
	}
	var teamID *int64
	teamRole := ""
	if req.TeamID != nil && *req.TeamID > 0 {
		teamID = req.TeamID
	}
	if req.TeamSlug != "" {
		tm, terr := s.st.TeamBySlug(r.Context(), org.ID, req.TeamSlug)
		if terr != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such team"})
			return
		}
		teamID = &tm.ID
	}
	if teamID != nil {
		teamRole, err = s.st.TeamRole(r.Context(), org.ID, *teamID, se.UserID)
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			s.log.Error("team role", "err", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
			return
		}
		if invType == "org" {
			invType = "org_team"
		}
	} else if invType != "org" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "a team invitation needs a team"})
		return
	}
	// permission + role grant caps
	if teamID != nil {
		if !authz.CanManageTeam(az.OrgRole, teamRole) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
			return
		}
		if req.Role == "owner" && teamRole != "owner" && az.OrgRole != "owner" && az.OrgRole != "admin" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "owner only"})
			return
		}
	} else if az.OrgRole != "owner" && az.OrgRole != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if req.Role == "owner" {
		// organization ownership transfers through the admin member management, never invitations
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "the organization owner role cannot be invited"})
		return
	}
	if req.Email != "" {
		if _, ok := store.ValidEmail(req.Email); !ok {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid email"})
			return
		}
	}
	if invType == "org" && req.Role == "guest" && req.Email == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "guest invitations need an email"})
		return
	}
	if req.TTLDays <= 0 || req.TTLDays > 90 {
		req.TTLDays = 14
	}
	maxUses := req.MaxUses
	if maxUses < 1 {
		maxUses = 1
	}
	raw, inv, err := s.st.CreateInvitation(r.Context(), org.ID, teamID, invType, req.Email, role, maxUses, time.Duration(req.TTLDays)*24*time.Hour, strings.TrimSpace(req.Message), se.UserID)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such team"})
		return
	case errors.Is(err, store.ErrInvalidRole):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("create invitation", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	inv.URLToken = raw
	s.auditOrg(r, org.ID, se.UserID, "invitation.create", inv.ID, inv.Type+" role="+inv.Role, "")
	// delivery: email when configured (after commit, non-fatal), link always returned
	s.deliverInvitation(r, org, inv, raw, se.Name)
	writeJSON(w, http.StatusOK, invJSON(inv, s.baseURL(r), true))
}

// listInvitations: org owners/admins see all; team owners/admins see their team's.
func (s *Server) listInvitations(w http.ResponseWriter, r *http.Request) {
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
	var teamID *int64
	if ref := r.URL.Query().Get("team"); ref != "" {
		tm, terr := s.st.TeamBySlug(r.Context(), org.ID, ref)
		if terr != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such team"})
			return
		}
		tr, _ := s.st.TeamRole(r.Context(), org.ID, tm.ID, se.UserID)
		if !authz.CanManageTeam(az.OrgRole, tr) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
			return
		}
		teamID = &tm.ID
	} else if az.OrgRole != "owner" && az.OrgRole != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	list, err := s.st.ListInvitations(r.Context(), org.ID, teamID)
	if err != nil {
		s.log.Error("list invitations", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	out := []map[string]any{}
	now := time.Now().Unix()
	for idx := range list {
		i := &list[idx]
		st := i.EffectiveStatus(now)
		out = append(out, map[string]any{
			"id": i.ID, "teamId": i.TeamID, "type": i.Type, "role": i.Role,
			"status": st, "maxUses": i.MaxUses, "uses": i.Uses,
			"invitedEmail": i.InvitedEmail, "expiresAt": i.ExpiresAt, "createdAt": i.CreatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"invitations": out})
}

// resendInvitation re-emails a pending invitation (management permission).
func (s *Server) resendInvitation(w http.ResponseWriter, r *http.Request) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	}
	id, perr := strconv.ParseInt(r.PathValue("invitation"), 10, 64)
	if perr != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid invitation"})
		return
	}
	inv, err := s.st.InvitationByID(r.Context(), org.ID, id)
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such invitation"})
		return
	}
	if err != nil {
		s.log.Error("invitation lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	authorized := az.OrgRole == "owner" || az.OrgRole == "admin"
	if inv.TeamID > 0 && !authorized {
		tr, _ := s.st.TeamRole(r.Context(), org.ID, inv.TeamID, se.UserID)
		authorized = authz.CanManageTeam(az.OrgRole, tr)
	}
	if !authorized {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if inv.Status != "pending" || inv.ExpiresAt <= time.Now().Unix() {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "only pending invitations can be resent"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	if inv.InvitedEmail == "" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "this invitation has no email address; share the link instead"})
		return
	}
	raw, rerr := s.st.RotateInvitationToken(r.Context(), org.ID, inv.ID)
	if rerr != nil {
		s.log.Error("invitation token", "err", rerr)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	inv.URLToken = raw
	s.deliverInvitation(r, org, inv, raw, se.Name)
	s.auditOrg(r, org.ID, se.UserID, "invitation.resend", inv.ID, inv.Type, "")
	writeJSON(w, http.StatusOK, map[string]any{"resent": inv.ID, "emailSent": inv.EmailSent, "url": s.baseURL(r) + "/?invite=" + raw})
}

// revokeInvitation: management permission; pending only.
func (s *Server) revokeInvitation(w http.ResponseWriter, r *http.Request) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	}
	id, perr := strconv.ParseInt(r.PathValue("invitation"), 10, 64)
	if perr != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid invitation"})
		return
	}
	inv, err := s.st.InvitationByID(r.Context(), org.ID, id)
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such invitation"})
		return
	}
	if err != nil {
		s.log.Error("invitation lookup", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	authorized := az.OrgRole == "owner" || az.OrgRole == "admin"
	if inv.TeamID > 0 && !authorized {
		tr, _ := s.st.TeamRole(r.Context(), org.ID, inv.TeamID, se.UserID)
		authorized = authz.CanManageTeam(az.OrgRole, tr)
	}
	if !authorized {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.orgLim.Allow(strconv.FormatInt(az.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	if err := s.st.RevokeInvitation(r.Context(), org.ID, id, az.UserID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "only pending invitations can be revoked"})
			return
		}
		s.log.Error("revoke invitation", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.auditOrg(r, org.ID, az.UserID, "invitation.revoke", inv.ID, inv.Type, "")
	writeJSON(w, http.StatusOK, map[string]any{"revoked": inv.ID})
}

// previewInvitation: public; the token is the capability. Returns org/team names, role,
// inviter display name, expiry and computed status — never the invitee email.
func (s *Server) previewInvitation(w http.ResponseWriter, r *http.Request) {
	if !s.authLim.Allow(s.clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	token := r.PathValue("token")
	orgName, teamName, role, inviter, status, expiresAt, err := s.st.PreviewInvitation(r.Context(), token)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such invitation"})
		return
	case err != nil:
		s.log.Error("invitation preview", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if status != "pending" {
		writeJSON(w, http.StatusGone, map[string]string{"error": status, "status": status})
		return
	}
	out := map[string]any{"organization": orgName, "role": role, "inviter": inviter, "status": status, "expiresAt": expiresAt}
	if teamName != "" {
		out["team"] = teamName
	}
	writeJSON(w, http.StatusOK, out)
}

// acceptInvitation: any signed-in account whose email matches the invitation (when it was
// addressed). On success the session switches to the organization.
func (s *Server) acceptInvitation(w http.ResponseWriter, r *http.Request) {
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
	// each account has its own acceptance budget. Keys never collide with clientIP keys:
	// those are dotted addresses, these are bare integers.
	if !s.authLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	token := r.PathValue("token")
	// the invitation's organization is resolved inside the transaction
	orgID2, teamID, role, err := s.st.AcceptInvitationToken(r.Context(), token, se.UserID)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such invitation"})
		return
	case errors.Is(err, store.ErrExpired):
		fallthrough
	case errors.Is(err, store.ErrGone):
		writeJSON(w, http.StatusGone, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrExhausted):
		writeJSON(w, http.StatusGone, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrEmailMismatch):
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrUnavailable):
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	case errors.Is(err, store.ErrGuestTeam):
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("accept invitation", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	_ = s.st.SwitchSessionOrg(r.Context(), s.cookieValue(r), orgID2, se.UserID)
	s.auditOrg(r, orgID2, se.UserID, "invitation.accept", 0, "", "role="+role)
	writeJSON(w, http.StatusOK, map[string]any{"orgId": orgID2, "teamId": teamID, "role": role})
}
