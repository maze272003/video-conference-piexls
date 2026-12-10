package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"tilework/internal/authz"
	"tilework/internal/mail"
	"tilework/internal/store"
)

// Join-request endpoints. Creation is for authenticated non-members; decisions are for
// organization owners/admins. Foreign organizations are indistinguishable from missing ones.

func (s *Server) joinInfo(w http.ResponseWriter, r *http.Request) {
	if !s.authLim.Allow(s.clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	slug := r.PathValue("org")
	id, name, allows, err := s.st.JoinInfo(r.Context(), slug)
	if errors.Is(err, store.ErrNotFound) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such organization"})
		return
	}
	if err != nil {
		s.log.Error("join info", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "slug": slug, "name": name, "allowJoinRequests": allows})
}

func (s *Server) createJoinRequest(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	// the requester is deliberately NOT a member: resolve the organization publicly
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
	if !s.authLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	var req struct {
		Message string `json:"message"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	id, err := s.st.CreateJoinRequest(r.Context(), org.ID, se.UserID, req.Message)
	switch {
	case errors.Is(err, store.ErrAlreadyMember):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "you are already a member of this organization"})
		return
	case errors.Is(err, store.ErrAlreadyRequested):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrJoinClosed):
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
		return
	case errors.Is(err, store.ErrUnavailable):
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	case errors.Is(err, store.ErrInvalidName):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "message too long"})
		return
	case err != nil:
		s.log.Error("create join request", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	// post-commit: email the organization's admins off the request path (SMTP latency or
	// outages must never stall or fail the join request itself)
	orgCopy, requesterName := *org, se.Name
	go func() {
		sctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		r2 := r.Clone(sctx)
		s.notifyJoinRequestByEmail(r2, &orgCopy, requesterName)
	}()
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "status": "pending"})
}

func (s *Server) myJoinRequests(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	list, err := s.st.MyJoinRequests(r.Context(), se.UserID)
	if err != nil {
		s.log.Error("my join requests", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"requests": list})
}

func (s *Server) cancelJoinRequest(w http.ResponseWriter, r *http.Request) {
	se, err := s.session(r)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	id, perr := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if perr != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	if err := s.st.CancelJoinRequest(r.Context(), id, se.UserID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such request"})
			return
		}
		s.log.Error("cancel join request", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cancelled": id})
}

// orgJoinRequests: owners/admins review the organization's requests.
func (s *Server) orgJoinRequests(w http.ResponseWriter, r *http.Request) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	}
	if az.OrgRole != "owner" && az.OrgRole != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	list, err := s.st.OrgJoinRequests(r.Context(), org.ID, r.URL.Query().Get("status"))
	if err != nil {
		s.log.Error("org join requests", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"requests": list})
}

func (s *Server) approveJoinRequest(w http.ResponseWriter, r *http.Request) {
	s.decideJoinRequest(w, r, true)
}

func (s *Server) rejectJoinRequest(w http.ResponseWriter, r *http.Request) {
	s.decideJoinRequest(w, r, false)
}

func (s *Server) decideJoinRequest(w http.ResponseWriter, r *http.Request, approve bool) {
	org, se, _, ok := s.orgRef(w, r)
	if !ok {
		return
	}
	az, err := authz.New(r.Context(), s.st, se.UserID, org.ID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "organization unavailable"})
		return
	}
	if az.OrgRole != "owner" && az.OrgRole != "admin" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "admin only"})
		return
	}
	if !s.adminLim.Allow(strconv.FormatInt(se.UserID, 10)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	id, perr := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if perr != nil || id <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	var req struct {
		Message string `json:"message"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil && !errors.Is(err, io.EOF) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	jr, err := s.st.DecideJoinRequest(r.Context(), org.ID, id, approve, req.Message, se.UserID)
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "no such request"})
		return
	case errors.Is(err, store.ErrConflict):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "this request was already decided"})
		return
	case errors.Is(err, store.ErrExpired):
		writeJSON(w, http.StatusGone, map[string]string{"error": "this request has expired"})
		return
	case errors.Is(err, store.ErrInvalidName):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "message too long"})
		return
	case err != nil:
		s.log.Error("decide join request", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if email, eerr := s.st.UserEmail(r.Context(), jr.UserID); eerr == nil && email != "" {
		orgCopy2, approvedCopy := *org, approve
		go s.notifyDecisionByEmail(&orgCopy2, email, "", approvedCopy)
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": jr.ID, "status": jr.Status})
}

// notifyJoinRequestByEmail tells the organization's admins by email after commit (best
// effort, non-blocking; outcome only logged — there is no delivery queue in this phase).
func (s *Server) notifyJoinRequestByEmail(r *http.Request, org *store.Organization, requester string) {
	cfg := mail.Config{Host: s.cfg.SMTPHost, Port: s.cfg.SMTPPort, User: s.cfg.SMTPUser, Password: s.cfg.SMTPPassword, From: s.cfg.SMTPFrom, FromName: s.cfg.SMTPFromName}
	if !cfg.Enabled() {
		return
	}
	emails, err := s.st.OrganizationAdminEmails(r.Context(), org.ID)
	if err != nil {
		s.log.Error("join request admin emails", "err", err)
		return
	}
	link := s.baseURL(r) + "/organizations/" + org.Slug
	for _, to := range emails {
		body := "Hi,\n\n" + requester + " has requested to join \"" + org.Name + "\".\n\nReview it here:\n" + link + "\n\nIf you were not expecting this you can safely ignore it.\n"
		if err := cfg.Send(to, "Join request for "+org.Name, body); err != nil {
			s.log.Error("join request email", "err", err)
		}
	}
}

// notifyDecisionByEmail tells the requester the outcome after commit (background, best
// effort; failures only logged).
func (s *Server) notifyDecisionByEmail(org *store.Organization, requesterEmail, requesterName string, approved bool) {
	cfg := mail.Config{Host: s.cfg.SMTPHost, Port: s.cfg.SMTPPort, User: s.cfg.SMTPUser, Password: s.cfg.SMTPPassword, From: s.cfg.SMTPFrom, FromName: s.cfg.SMTPFromName}
	if !cfg.Enabled() || requesterEmail == "" {
		return
	}
	subject := "Your join request was approved"
	if !approved {
		subject = "Your join request was rejected"
	}
	body := "Hi " + requesterName + ",\n\nYour request to join \"" + org.Name + "\" was "
	if approved {
		body += "approved. Welcome aboard!\n"
	} else {
		body += "rejected.\n"
	}
	if err := cfg.Send(requesterEmail, subject, body); err != nil {
		s.log.Error("join decision email", "err", err)
	}
}
