package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"tilework/internal/authz"
	"tilework/internal/store"
)

// adminCtx authenticates the caller and resolves which admin data model applies
// (docs/oauth-admin-authz-plan.md §3.2): the org branch (session bound to an org whose
// org matches the bound office's) uses org authz and org tables; the legacy branch —
// the anonymous-join bootstrap population and dev/demo offices — keeps today's
// office-membership behavior verbatim. Rate limiting stays shared.
type adminCtx struct {
	se     *store.Session
	office *store.Office
	az     *authz.Ctx // nil in the legacy branch
	orgID  int64      // > 0 in the org branch
	legacy bool
}

func (s *Server) adminCtx(w http.ResponseWriter, r *http.Request) *adminCtx {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return nil
	}
	if !s.adminLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return nil
	}
	ac := &adminCtx{se: se}
	if se.OfficeID != nil {
		if o, oerr := s.st.OfficeByID(r.Context(), *se.OfficeID); oerr == nil {
			ac.office = o
		}
	}
	// org branch: any session bound to the org (office-bound or not). A session whose
	// bound office belongs to a DIFFERENT org falls through to the legacy office-admin
	// check: that office's own membership role is the authority there, never the
	// session's active org (plan §3.2).
	if se.OrgID != nil {
		mismatch := ac.office != nil && ac.office.OrgID != *se.OrgID
		if !mismatch {
			az, aerr := authz.New(r.Context(), s.st, se.UserID, *se.OrgID)
			if aerr != nil {
				writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
				return nil
			}
			ac.az = az
			ac.orgID = *se.OrgID
			return ac
		}
	}
	// legacy branch: the office-bound admin (its own membership role is the gate — safe
	// even when the office belongs to a different org than the session's active one)
	if se.OfficeID == nil || se.Role != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return nil
	}
	ac.legacy = true
	return ac
}

// officeScopeRole mirrors the world's merged workspace role (ws.go:71-84) for the
// office-scope admin gate: announce/map need this merged admin (or, for the map, the
// per-member grant).
func (s *Server) officeScopeRole(ctx context.Context, ac *adminCtx) string {
	if ac.office == nil {
		return ""
	}
	orgRole := ""
	teamRole := ""
	if ac.office.OrgID > 0 {
		if org, oerr := s.st.OrganizationByID(ctx, ac.office.OrgID); oerr == nil && org.Status != "active" {
			return "" // suspended/archived: nothing is permitted (review L5)
		}
		orgRole, _ = s.st.OrgRole(ctx, ac.office.OrgID, ac.se.UserID)
		if ac.office.TeamID > 0 {
			teamRole, _ = s.st.TeamRole(ctx, ac.office.OrgID, ac.office.TeamID, ac.se.UserID)
		}
	}
	return authz.MergeWorkspaceRole(ac.se.Role, authz.EffectiveWorkspaceRole(orgRole, teamRole))
}

func (s *Server) officeMapEdit(ctx context.Context, ac *adminCtx) bool {
	if s.officeScopeRole(ctx, ac) == "admin" {
		return true
	}
	az := ac.az
	if az == nil && ac.office != nil && ac.office.OrgID > 0 {
		if a, aerr := authz.New(ctx, s.st, ac.se.UserID, ac.office.OrgID); aerr == nil {
			az = a
		}
	}
	return az != nil && az.Can(authz.PermMapEdit)
}

func (s *Server) evictOrgMember(r *http.Request, orgID, userID int64) {
	ids, err := s.st.OrgOfficeIDs(r.Context(), orgID)
	if err != nil {
		return
	}
	for _, officeID := range ids {
		s.evict(r, officeID, userID)
	}
}

// officeMapEditGate authorizes map reads/writes on the bound office (plan §3.2): the
// office's own org authz — merged admin or the per-member grant — or, for org-less
// offices, the legacy office-admin role. Requires an office; 400 without one.
func (s *Server) officeMapEditGate(w http.ResponseWriter, r *http.Request) bool {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return false
	}
	if !s.adminLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return false
	}
	if se.OfficeID == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "no office"})
		return false
	}
	office, oerr := s.st.OfficeByID(r.Context(), *se.OfficeID)
	if oerr != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return false
	}
	ac := &adminCtx{se: se, office: office}
	if s.officeMapEdit(r.Context(), ac) {
		return true
	}
	writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
	return false
}

func (s *Server) adminSession(w http.ResponseWriter, r *http.Request) *store.Session {
	ac := s.adminCtx(w, r)
	if ac == nil {
		return nil
	}
	return ac.se
}

// audit records an admin action. A failure to record is logged but never blocks the action itself.
func (s *Server) audit(r *http.Request, se *store.Session, action string, targetID int64, targetName, detail string) {
	// office-scoped actions are filed under the office's org, never the session's
	// active org (plan n1: a cross-org office admin's rows must land in the right log)
	var org int64
	if se.OfficeID != nil {
		if office, oerr := s.st.OfficeByID(r.Context(), *se.OfficeID); oerr == nil {
			org = office.OrgID
		}
	} else if se.OrgID != nil {
		org = *se.OrgID
	}
	if err := s.st.Audit(r.Context(), org, *se.OfficeID, se.UserID, action, targetID, targetName, detail); err != nil {
		s.log.Error("audit", "action", action, "err", err)
	}
}

// evict removes a user from the running world (closing their socket and any call).
func (s *Server) evict(r *http.Request, officeID, userID int64) {
	office, err := s.st.OfficeByID(r.Context(), officeID)
	if err != nil {
		return
	}
	s.mu.Lock()
	wd := s.worlds[office.ID]
	s.mu.Unlock()
	if wd != nil { // no world running means nobody is connected
		wd.Evict(r.Context(), uint32(userID))
	}
}

func pathID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	return id, err == nil && id > 0
}

// announce shows an administrator's one-line banner to everybody online. The audit row records that
// an announcement was made, never its text; the text itself is not stored anywhere.
func (s *Server) announce(w http.ResponseWriter, r *http.Request) {
	ac := s.adminCtx(w, r)
	if ac == nil {
		return
	}
	if ac.se.OfficeID == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "no office"})
		return
	}
	if s.officeScopeRole(r.Context(), ac) != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	se := ac.se
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	var req struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.Text) == "" || utf8.RuneCountInString(req.Text) > 280 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "1 to 280 characters"})
		return
	}
	if !s.annLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	s.mu.Lock()
	wd := s.worlds[*se.OfficeID]
	s.mu.Unlock()
	if wd != nil {
		wd.Announce(r.Context(), se.Name, req.Text)
	}
	s.audit(r, se, "announce", 0, "", "")
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) listMembers(w http.ResponseWriter, r *http.Request) {
	ac := s.adminCtx(w, r)
	if ac == nil {
		return
	}
	if !ac.legacy {
		if !ac.az.Can(authz.PermOrgMembers) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
			return
		}
		ms, err := s.st.OrgMembersFull(r.Context(), ac.orgID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"members": ms, "you": ac.se.UserID, "surface": "org"})
		return
	}
	ms, err := s.st.ListMembers(r.Context(), *ac.se.OfficeID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"members": ms, "you": ac.se.UserID, "surface": "office"})
}

// patchMember changes a member's role. The member is disconnected so the new role applies on reconnect.
func (s *Server) patchMember(w http.ResponseWriter, r *http.Request) {
	ac := s.adminCtx(w, r)
	if ac == nil {
		return
	}
	id, ok := pathID(r)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid id"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 256)
	var req struct {
		Role       string `json:"role"`
		CanEditMap *bool  `json:"canEditMap"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	if !ac.legacy {
		if req.Role == "" && req.CanEditMap == nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
			return
		}
		if !ac.az.Can(authz.PermOrgMembers) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
			return
		}
		if req.Role == "owner" && ac.az.OrgRole != "owner" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "only the organization owner can grant ownership"})
			return
		}
		name := ""
		if req.Role != "" { // a flag-only PATCH skips the role change
			var oldRole string
			var rerr error
			name, oldRole, rerr = s.st.SetOrgMemberRole(r.Context(), ac.orgID, id, req.Role)
			switch {
			case errors.Is(rerr, store.ErrNotFound):
				writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
				return
			case errors.Is(rerr, store.ErrLastAdmin), errors.Is(rerr, store.ErrInvalidRole):
				writeJSON(w, http.StatusConflict, map[string]string{"error": rerr.Error()})
				return
			case rerr != nil:
				s.log.Error("set role", "err", rerr)
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
				return
			}
			if oldRole != req.Role {
				s.auditOrg(r, ac.orgID, ac.se.UserID, "member.role", id, name, oldRole+" -> "+req.Role)
				s.evictOrgMember(r, ac.orgID, id)
			}
		}
		if req.CanEditMap != nil {

			grantedName, cerr := s.st.SetOrgMemberMapEdit(r.Context(), ac.orgID, id, *req.CanEditMap)
			if cerr != nil {
				if errors.Is(cerr, store.ErrInvalidRole) {
					writeJSON(w, http.StatusBadRequest, map[string]string{"error": "guests cannot edit the map"})
					return
				}
				if errors.Is(cerr, store.ErrNotFound) {
					writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
					return
				}
				s.log.Error("set map edit", "err", cerr)
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
				return
			}
			if cerr == nil && grantedName != "" { // one audit row per actual mutation
				detail := "revoked"
				if *req.CanEditMap {
					detail = "granted"
				}
				s.auditOrg(r, ac.orgID, ac.se.UserID, "member.mapedit", id, grantedName, detail)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"id": id, "role": req.Role})
		return
	}
	name, old, err := s.st.SetRole(r.Context(), *ac.se.OfficeID, id, req.Role)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
		return
	case errors.Is(err, store.ErrLastAdmin), errors.Is(err, store.ErrInvalidRole):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("set role", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if old != req.Role {
		s.audit(r, ac.se, "member.role", id, name, old+" -> "+req.Role)
		s.evict(r, *ac.se.OfficeID, id)
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "role": req.Role})
}

// deleteMember removes a member: their sessions stop working and they are disconnected immediately.
func (s *Server) deleteMember(w http.ResponseWriter, r *http.Request) {
	ac := s.adminCtx(w, r)
	if ac == nil {
		return
	}
	id, ok := pathID(r)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid id"})
		return
	}
	if id == ac.se.UserID {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "you cannot remove yourself"})
		return
	}
	if !ac.legacy {
		if !ac.az.Can(authz.PermOrgMembers) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
			return
		}
		name, err := s.st.RemoveOrgMember(r.Context(), ac.orgID, id)
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
			return
		case errors.Is(err, store.ErrLastAdmin):
			writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
			return
		case err != nil:
			s.log.Error("remove member", "err", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
			return
		}
		s.auditOrg(r, ac.orgID, ac.se.UserID, "member.remove", id, name, "")
		s.evictOrgMember(r, ac.orgID, id)
		writeJSON(w, http.StatusOK, map[string]any{"removed": id})
		return
	}
	name, err := s.st.RemoveMember(r.Context(), *ac.se.OfficeID, id)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such member"})
		return
	case errors.Is(err, store.ErrLastAdmin):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	case err != nil:
		s.log.Error("remove member", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.audit(r, ac.se, "member.remove", id, name, "")
	s.evict(r, *ac.se.OfficeID, id)
	writeJSON(w, http.StatusOK, map[string]any{"removed": id})
}

func (s *Server) listInvites(w http.ResponseWriter, r *http.Request) {
	ac := s.adminCtx(w, r)
	if ac == nil {
		return
	}
	if !ac.legacy {
		if !ac.az.Can(authz.PermOrgInvite) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
			return
		}
		inv, err := s.st.ListInvitations(r.Context(), ac.orgID, nil)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
			return
		}
		rows := make([]map[string]any, 0, len(inv))
		for _, i := range inv {
			st := i.EffectiveStatus(time.Now().Unix())
			if st == "accepted" {
				continue // the dialog manages link invites, not consumed ones
			}
			if st == "pending" {
				st = "active" // the dialog's status chips (reveal/revoke) key on "active"
			}
			createdBy := i.InvitedEmail
			if createdBy == "" {
				createdBy = i.Type
			}
			rows = append(rows, map[string]any{"id": i.ID, "createdBy": createdBy, "role": i.Role, "uses": i.Uses, "maxUses": i.MaxUses, "status": st, "createdAt": i.CreatedAt})
		}
		writeJSON(w, http.StatusOK, map[string]any{"invites": rows})
		return
	}
	list, err := s.st.ListInvites(r.Context(), *ac.se.OfficeID, 100)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"invites": list})
}

func (s *Server) revokeInvite(w http.ResponseWriter, r *http.Request) {
	ac := s.adminCtx(w, r)
	if ac == nil {
		return
	}
	id, ok := pathID(r)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid id"})
		return
	}
	if !ac.legacy {
		if !ac.az.Can(authz.PermOrgInvite) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
			return
		}
		if err := s.st.RevokeInvitation(r.Context(), ac.orgID, id, ac.se.UserID); err != nil {
			if errors.Is(err, store.ErrNotFound) {
				writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such invite"})
				return
			}
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
			return
		}
		s.auditOrg(r, ac.orgID, ac.se.UserID, "invite.revoke", id, "", "")
		writeJSON(w, http.StatusOK, map[string]any{"revoked": id})
		return
	}
	if err := s.st.RevokeInvite(r.Context(), *ac.se.OfficeID, id); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such invite"})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.audit(r, ac.se, "invite.revoke", id, "", "")
	writeJSON(w, http.StatusOK, map[string]any{"revoked": id})
}

func (s *Server) listAudit(w http.ResponseWriter, r *http.Request) {
	ac := s.adminCtx(w, r)
	if ac == nil {
		return
	}
	if !ac.legacy {
		if !ac.az.Can(authz.PermOrgMembers) {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
			return
		}
		es, err := s.st.OrgAuditList(r.Context(), ac.orgID, 100)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"entries": es})
		return
	}
	es, err := s.st.ListAudit(r.Context(), *ac.se.OfficeID, 100)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": es})
}

// getFullMap returns the saved map INCLUDING the hidden content of interactive objects. The public wire
// map (hello) leaves that content out; the editor needs it to avoid erasing it on save.
func (s *Server) getFullMap(w http.ResponseWriter, r *http.Request) {
	if !s.officeMapEditGate(w, r) {
		return
	}
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	office, err := s.st.OfficeByID(r.Context(), *se.OfficeID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Write([]byte(office.MapJSON))
}
