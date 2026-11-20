package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"tilework/internal/store"
	"tilework/internal/world"
)

// Platform console (Phase 9). Authorization is the config allowlist ONLY: never org
// roles, never session org context. Every non-admin gets the same indistinguishable 404.

// platformAdmin resolves the signed-in caller when their account email is on the
// platform-admin allowlist; otherwise callers answer 404.
func (s *Server) platformAdmin(r *http.Request) (*store.Session, bool) {
	se, err := s.session(r)
	if err != nil {
		return nil, false
	}
	var email string
	if err := s.st.DB.QueryRow(`SELECT COALESCE(email,'') FROM users WHERE id=?`, se.UserID).Scan(&email); err != nil {
		return nil, false
	}
	email = strings.ToLower(strings.TrimSpace(email))
	if email == "" {
		return nil, false
	}
	for _, a := range s.cfg.PlatformAdmins {
		if a == email {
			return se, true
		}
	}
	return nil, false
}

func (s *Server) platformDenied(w http.ResponseWriter) {
	writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such route"}) // indistinguishable
}

// platformWorlds snapshots the live worlds (registry guarded by the server mutex).
func (s *Server) platformWorlds() map[int64]*world.World {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[int64]*world.World, len(s.worlds))
	for id, wd := range s.worlds {
		out[id] = wd
	}
	return out
}

func (s *Server) platformOverview(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.platformAdmin(r); !ok {
		s.platformDenied(w)
		return
	}
	o, err := s.st.PlatformOverview(r.Context())
	if err != nil {
		s.log.Error("platform overview", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	online := 0
	for _, wd := range s.platformWorlds() {
		if entries, err := wd.Presence(r.Context()); err == nil {
			online += len(entries)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"overview": o, "online": online})
}

func (s *Server) platformOrgs(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.platformAdmin(r); !ok {
		s.platformDenied(w)
		return
	}
	orgs, err := s.st.PlatformOrgs(r.Context(), r.URL.Query().Get("query"), 50)
	if err != nil {
		s.log.Error("platform orgs", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if orgs == nil {
		orgs = []store.PlatformOrg{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"orgs": orgs})
}

func (s *Server) platformUsers(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.platformAdmin(r); !ok {
		s.platformDenied(w)
		return
	}
	users, err := s.st.PlatformUsers(r.Context(), r.URL.Query().Get("query"), 50)
	if err != nil {
		s.log.Error("platform users", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if users == nil {
		users = []store.PlatformUser{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (s *Server) platformAudit(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.platformAdmin(r); !ok {
		s.platformDenied(w)
		return
	}
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	rows, err := s.st.PlatformAudit(r.Context(), before, 100)
	if err != nil {
		s.log.Error("platform audit", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": rows})
}

// platformHealth surfaces derived operational counters only (no new instrumentation).
func (s *Server) platformHealth(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.platformAdmin(r); !ok {
		s.platformDenied(w)
		return
	}
	var sent, failed, invPending int
	_ = s.st.DB.QueryRow(`SELECT COALESCE(SUM(email_sent),0), COALESCE(SUM(email_sent=0 AND COALESCE(email_error,'')<>''),0), COALESCE(SUM(status='pending'),0) FROM org_invitations`).Scan(&sent, &failed, &invPending)
	var jrPending int64
	_ = s.st.DB.QueryRow(`SELECT COUNT(*) FROM join_requests WHERE status='pending'`).Scan(&jrPending)
	var issued, revoked int64
	if s.media != nil {
		issued, revoked = s.media.Issued.Load(), s.media.Revoked.Load()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"worlds": len(s.platformWorlds()), "emailSent": sent, "emailFailed": failed,
		"invitationsPending": invPending, "joinRequestsPending": jrPending,
		"mediaTokensIssued": issued, "mediaRevocations": revoked,
	})
}

// evictOrgWorlds disconnects every live player in the organization's offices (suspend).
func (s *Server) evictOrgWorlds(orgID int64) {
	ids, err := s.st.OrgWorkspaceIndexIDs(context.Background(), orgID)
	if err != nil {
		s.log.Error("org office ids", "err", err)
		return
	}
	ctx := context.Background()
	for officeID, wd := range s.platformWorlds() {
		if !ids[officeID] {
			continue
		}
		entries, err := wd.Presence(ctx)
		if err != nil {
			continue
		}
		for _, e := range entries {
			wd.Evict(ctx, e.ID)
		}
	}
}

// platformOrgStatus: suspend or reactivate. Suspend requires a reason, is audited, and
// evicts every live member of the organization's worlds so nobody keeps access.
func (s *Server) platformSuspend(w http.ResponseWriter, r *http.Request) {
	s.platformOrgStatus(w, r, "suspended")
}

func (s *Server) platformReactivate(w http.ResponseWriter, r *http.Request) {
	s.platformOrgStatus(w, r, "active")
}

func (s *Server) platformOrgStatus(w http.ResponseWriter, r *http.Request, status string) {
	se, ok := s.platformAdmin(r)
	if !ok {
		s.platformDenied(w)
		return
	}
	if !s.adminLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	orgID, err := s.st.OrgIDBySlugOrID(r.Context(), r.PathValue("org"))
	if errors.Is(err, store.ErrNotFound) {
		s.platformDenied(w)
		return
	}
	if err != nil {
		s.log.Error("platform org resolve", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	var req struct {
		Reason string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	if err := s.st.SetOrgStatus(r.Context(), orgID, status, req.Reason, se.UserID); err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			s.platformDenied(w)
			return
		case errors.Is(err, store.ErrInvalidName):
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "a reason of 3-300 characters is required"})
			return
		default:
			s.log.Error("platform org status", "err", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
			return
		}
	}
	if status == "suspended" {
		s.evictOrgWorlds(orgID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"org": orgID, "status": status})
}
