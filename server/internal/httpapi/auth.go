package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"tilework/internal/store"
)

// Accounts and OAuth sign-in (GitHub, Google). The OAuth client secret never leaves this
// file except to the provider's token endpoint; logs carry ids only, never addresses,
// passwords, tokens or codes.

const (
	providerGithub   = store.ProviderGithub
	providerGoogle   = store.ProviderGoogle
	oauthStateCookie = "tilework_oauth"
)

// oauthEndpoints are the provider URLs. Package-level so tests can point them at a stub.
var oauthEndpoints = map[string]struct{ authorize, token, user, emails string }{
	providerGithub: {
		authorize: "https://github.com/login/oauth/authorize",
		token:     "https://github.com/login/oauth/access_token",
		user:      "https://api.github.com/user",
		emails:    "https://api.github.com/user/emails",
	},
	providerGoogle: {
		authorize: "https://accounts.google.com/o/oauth2/v2/auth",
		token:     "https://oauth2.googleapis.com/token",
		user:      "https://openidconnect.googleapis.com/v1/userinfo",
	},
}

func (s *Server) oauthEnabled(p string) bool {
	switch p {
	case providerGithub:
		return s.cfg.OAuthGitHubClientID != "" && s.cfg.OAuthGitHubClientSecret != ""
	case providerGoogle:
		return s.cfg.OAuthGoogleClientID != "" && s.cfg.OAuthGoogleClientSecret != ""
	}
	return false
}

// authMethods tells the client which sign-in surfaces exist. Passwords always work.
func (s *Server) authMethods() map[string]bool {
	return map[string]bool{"password": true,
		"github": s.oauthEnabled(providerGithub), "google": s.oauthEnabled(providerGoogle)}
}

type authReq struct {
	Email       string          `json:"email"`
	Password    string          `json:"password"`
	NewPassword string          `json:"newPassword"`
	Code        string          `json:"code"`
	Name        string          `json:"name"`
	Avatar      json.RawMessage `json:"avatar"`
	Invite      string          `json:"invite"` // invitation token: consumed atomically after registration
}

// register creates a password account and returns the five one-time recovery codes once.
func (s *Server) register(w http.ResponseWriter, r *http.Request) {
	if !s.authLim.Allow(s.clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req authReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	name := store.CleanName(req.Name)
	if name == "" {
		name = "Player"
	}
	uid, codes, err := s.st.CreateAccount(r.Context(), req.Email, req.Password, name, NormalizeAvatar(req.Avatar))
	switch {
	case errors.Is(err, store.ErrEmailTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "email already registered"})
		return
	case errors.Is(err, store.ErrInvalidEmail):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid email"})
		return
	case errors.Is(err, store.ErrWeakPassword):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "password must have 10 to 128 characters"})
		return
	case err != nil:
		s.log.Error("register", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	tok, err := s.st.CreateAccountSession(r.Context(), uid, s.cfg.SessionTTL)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.setCookie(w, tok)
	s.log.Info("account registered", "user", uid)
	out := map[string]any{"id": uid, "name": name, "recoveryCodes": codes}
	if req.Invite != "" {
		// consume the invitation atomically and make the organization active: a failure
		// here must not fail the registration itself (the invite stays usable)
		if orgID, teamID, role, aerr := s.st.AcceptInvitationToken(r.Context(), req.Invite, uid); aerr == nil {
			_ = s.st.SwitchSessionOrg(r.Context(), tok, orgID, uid)
			out["orgId"] = orgID
			out["teamId"] = teamID
			out["role"] = role
			s.auditOrg(r, orgID, uid, "invitation.accept", 0, "", "role="+role+" via registration")
		} else {
			s.log.Info("invite not consumed", "err", aerr)
			out["inviteError"] = aerr.Error()
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// login verifies credentials and binds the session to the user's office when they have one.
func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	if !s.authLim.Allow(s.clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req authReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	u, err := s.st.VerifyLogin(r.Context(), req.Email, req.Password)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid email or password"})
		return
	}
	tok, err := s.startUserSession(r.Context(), w, u.ID)
	if err != nil {
		s.log.Error("login session", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	if firstOrg, ok := s.st.FirstOrgOfUser(r.Context(), u.ID); ok {
		_ = s.st.SwitchSessionOrg(r.Context(), tok, firstOrg, u.ID)
	}
	s.log.Info("login", "user", u.ID)
	writeJSON(w, http.StatusOK, map[string]any{"id": u.ID, "name": u.Name, "inOffice": s.bindFirstOffice(r.Context(), tok, u.ID)})
}

// logout invalidates the session server-side and clears the cookie.
func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(cookieName); err == nil {
		if err := s.st.DeleteSession(r.Context(), c.Value); err != nil {
			s.log.Error("logout", "err", err)
		}
	}
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: "", Path: "/", HttpOnly: true,
		SameSite: http.SameSiteLaxMode, Secure: !s.cfg.Dev(), MaxAge: -1})
	w.WriteHeader(http.StatusNoContent)
}

// recoverAccount spends a one-time recovery code and sets a new password.
func (s *Server) recoverAccount(w http.ResponseWriter, r *http.Request) {
	if !s.authLim.Allow(s.clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "rate limited"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var req authReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	u, err := s.st.AccountByEmail(r.Context(), req.Email)
	if err != nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid email, code or password"})
		return
	}
	if !s.st.ConsumeRecoveryCode(r.Context(), u.ID, req.Code) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "invalid email, code or password"})
		return
	}
	pw := req.NewPassword
	if pw == "" {
		pw = req.Password
	}
	codes, err := s.st.SetPasswordWithRecovery(r.Context(), u.ID, pw)
	if err != nil {
		if errors.Is(err, store.ErrWeakPassword) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "password must have 10 to 128 characters"})
			return
		}
		s.log.Error("set password", "err", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	tok, err := s.startUserSession(r.Context(), w, u.ID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "internal"})
		return
	}
	s.log.Info("password recovered", "user", u.ID) // never the code or the password
	writeJSON(w, http.StatusOK, map[string]any{"id": u.ID, "recoveryCodes": codes, "inOffice": s.bindFirstOffice(r.Context(), tok, u.ID)})
}

// startUserSession creates a session cookie for the user and returns the raw token.
func (s *Server) startUserSession(ctx context.Context, w http.ResponseWriter, userID int64) (string, error) {
	tok, err := s.st.CreateAccountSession(ctx, userID, s.cfg.SessionTTL)
	if err != nil {
		return "", err
	}
	s.setCookie(w, tok)
	return tok, nil
}

// bindFirstOffice attaches a fresh session to the user's earliest office membership, if any,
// so signing in lands straight in the office. Returns whether a binding happened.
func (s *Server) bindFirstOffice(ctx context.Context, tok string, userID int64) bool {
	if officeID, ok := s.st.FirstOfficeOfUser(ctx, userID); ok {
		return s.st.BindSessionOffice(ctx, tok, officeID) == nil
	}
	return false
}

// ---- OAuth (GitHub, Google) ----

func (s *Server) oauthStart(w http.ResponseWriter, r *http.Request) {
	p := r.PathValue("provider")
	if !s.oauthEnabled(p) {
		http.NotFound(w, r)
		return
	}
	if !s.authLim.Allow(s.clientIP(r)) {
		http.Error(w, "rate limited", http.StatusTooManyRequests)
		return
	}
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		http.Error(w, "internal", http.StatusInternalServerError)
		return
	}
	state := p + "." + base64.RawURLEncoding.EncodeToString(raw)
	http.SetCookie(w, &http.Cookie{Name: oauthStateCookie, Value: state, Path: "/api/auth/oauth", HttpOnly: true,
		SameSite: http.SameSiteLaxMode, Secure: !s.cfg.Dev(), MaxAge: 600})
	q := url.Values{
		"client_id":    {s.oauthClientID(p)},
		"redirect_uri": {s.oauthRedirect(p)},
		"state":        {state},
		"scope":        {"read:user user:email"},
	}
	if p == providerGoogle {
		q.Set("response_type", "code")
		q.Set("scope", "openid email profile")
	}
	http.Redirect(w, r, oauthEndpoints[p].authorize+"?"+q.Encode(), http.StatusFound)
}

func (s *Server) oauthClientID(p string) string {
	if p == providerGithub {
		return s.cfg.OAuthGitHubClientID
	}
	return s.cfg.OAuthGoogleClientID
}

func (s *Server) oauthClientSecret(p string) string {
	if p == providerGithub {
		return s.cfg.OAuthGitHubClientSecret
	}
	return s.cfg.OAuthGoogleClientSecret
}

func (s *Server) oauthRedirect(p string) string {
	return s.cfg.PublicURL + "/api/auth/oauth/" + p + "/callback"
}

// oauthCallback finishes the flow: verify state, exchange the code, require a verified email,
// create or link the account, then start a session. Every failure redirects with a code, never
// with provider data.
func (s *Server) oauthCallback(w http.ResponseWriter, r *http.Request) {
	p := r.PathValue("provider")
	if !s.oauthEnabled(p) {
		http.NotFound(w, r)
		return
	}
	if !s.authLim.Allow(s.clientIP(r)) {
		http.Error(w, "rate limited", http.StatusTooManyRequests)
		return
	}
	fail := func(code string) {
		http.Redirect(w, r, "/?authError="+code, http.StatusFound)
	}
	if r.URL.Query().Get("error") != "" {
		fail("denied")
		return
	}
	c, err := r.Cookie(oauthStateCookie)
	want := r.URL.Query().Get("state")
	if err != nil || c.Value == "" || !strings.HasPrefix(c.Value, p+".") ||
		subtle.ConstantTimeCompare([]byte(c.Value), []byte(want)) != 1 {
		fail("state")
		return
	}
	// single use: clear the state cookie whatever happens next
	http.SetCookie(w, &http.Cookie{Name: oauthStateCookie, Value: "", Path: "/api/auth/oauth", HttpOnly: true,
		SameSite: http.SameSiteLaxMode, Secure: !s.cfg.Dev(), MaxAge: -1})
	code := r.URL.Query().Get("code")
	if code == "" || len(code) > 2048 {
		fail("state")
		return
	}
	profile, err := s.oauthProfile(r.Context(), p, code)
	if err != nil {
		s.log.Warn("oauth profile", "provider", p, "err", err)
		fail("exchange")
		return
	}
	if !profile.verifiedEmail || profile.email == "" {
		fail("email")
		return
	}
	uid, _, err := s.st.CreateOrLinkOAuth(r.Context(), p, profile.id, profile.email, store.CleanName(profile.name), oauthAvatar(p, profile.id))
	if err != nil {
		if errors.Is(err, store.ErrPasswordAccount) {
			s.log.Warn("oauth onto a password account refused", "provider", p)
			fail("registered")
			return
		}
		s.log.Error("oauth account", "provider", p, "err", err)
		fail("exchange")
		return
	}
	tok, err := s.startUserSession(r.Context(), w, uid)
	if err != nil {
		fail("exchange")
		return
	}
	s.log.Info("oauth sign-in", "provider", p, "user", uid)
	// bind the org like the password login does: without this the session's org stays
	// unset for org members who have never had a legacy office membership, and /api/me
	// reports no activeOrg (the dead-dashboard report)
	if firstOrg, ok := s.st.FirstOrgOfUser(r.Context(), uid); ok {
		_ = s.st.SwitchSessionOrg(r.Context(), tok, firstOrg, uid)
	}
	s.bindFirstOffice(r.Context(), tok, uid)
	http.Redirect(w, r, "/", http.StatusFound)
}

type oauthProfileInfo struct {
	id, name, email string
	verifiedEmail   bool
}

// oauthProfile exchanges the authorization code and fetches the verified identity.
func (s *Server) oauthProfile(ctx context.Context, p, code string) (*oauthProfileInfo, error) {
	accessToken, err := s.oauthExchange(ctx, p, code)
	if err != nil {
		return nil, err
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, oauthEndpoints[p].user, nil)
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Accept", "application/json")
	body, err := httpDo(req)
	if err != nil {
		return nil, err
	}
	if p == providerGithub {
		var u struct {
			ID    int64  `json:"id"`
			Login string `json:"login"`
			Name  string `json:"name"`
		}
		if err := json.Unmarshal(body, &u); err != nil || u.ID == 0 {
			return nil, errors.New("bad github profile")
		}
		name := u.Name
		if name == "" {
			name = u.Login
		}
		email, verified, err := s.githubEmail(ctx, accessToken)
		if err != nil {
			return nil, err
		}
		return &oauthProfileInfo{id: strconv.FormatInt(u.ID, 10), name: name, email: email, verifiedEmail: verified}, nil
	}
	var u struct {
		Sub           string `json:"sub"`
		Email         string `json:"email"`
		EmailVerified bool   `json:"email_verified"`
		Name          string `json:"name"`
	}
	if err := json.Unmarshal(body, &u); err != nil || u.Sub == "" {
		return nil, errors.New("bad google profile")
	}
	return &oauthProfileInfo{id: u.Sub, name: u.Name, email: u.Email, verifiedEmail: u.EmailVerified}, nil
}

// githubEmail picks the primary, verified address (scope user:email).
func (s *Server) githubEmail(ctx context.Context, accessToken string) (string, bool, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, oauthEndpoints[providerGithub].emails, nil)
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("Accept", "application/json")
	body, err := httpDo(req)
	if err != nil {
		return "", false, err
	}
	var list []struct {
		Email    string `json:"email"`
		Primary  bool   `json:"primary"`
		Verified bool   `json:"verified"`
	}
	if err := json.Unmarshal(body, &list); err != nil {
		return "", false, err
	}
	for _, e := range list {
		if e.Primary && e.Verified {
			return e.Email, true, nil
		}
	}
	return "", false, nil
}

func (s *Server) oauthExchange(ctx context.Context, p, code string) (string, error) {
	form := url.Values{
		"client_id":     {s.oauthClientID(p)},
		"client_secret": {s.oauthClientSecret(p)},
		"code":          {code},
		"redirect_uri":  {s.oauthRedirect(p)},
	}
	if p == providerGoogle {
		form.Set("grant_type", "authorization_code")
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, oauthEndpoints[p].token, strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	body, err := httpDo(req)
	if err != nil {
		return "", err
	}
	var out struct {
		AccessToken string `json:"access_token"`
	}
	if err := json.Unmarshal(body, &out); err != nil || out.AccessToken == "" {
		return "", errors.New("no access token")
	}
	return out.AccessToken, nil
}

// oauthHTTP bounds every outbound OAuth call, so a stalled provider cannot hold handlers.
var oauthHTTP = &http.Client{Timeout: 10 * time.Second}

func httpDo(req *http.Request) ([]byte, error) {
	resp, err := oauthHTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("status %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 1<<20))
}

// oauthAvatar derives a deterministic procedural avatar from the provider identity: each
// digest byte is reduced modulo the palette size so distinct identities look distinct.
func oauthAvatar(provider, id string) json.RawMessage {
	sum := sha256.Sum256([]byte(provider + ":" + id))
	v := sum[:]
	mk := func(i, n int) string { return strconv.Itoa(int(v[i]) % n) }
	return NormalizeAvatar(json.RawMessage(`{"sk":` + mk(0, 6) + `,"hs":` + mk(1, 6) +
		`,"hc":` + mk(2, 8) + `,"sh":` + mk(3, 8) + `,"pa":` + mk(4, 8) + `,"pt":` + mk(5, 9) + `}`))
}
