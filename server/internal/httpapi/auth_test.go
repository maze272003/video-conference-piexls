package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	"tilework/internal/config"
)

// authClient is a cookie-carrying client for the auth endpoints (no redirect following).
func authClient(t *testing.T) *http.Client {
	t.Helper()
	jar, _ := cookiejar.New(nil)
	return &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func postJSON(t *testing.T, c *http.Client, base, path string, body any) (int, map[string]any) {
	t.Helper()
	b, _ := json.Marshal(body)
	resp, err := c.Post(base+path, "application/json", strings.NewReader(string(b)))
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func getJSON(t *testing.T, c *http.Client, base, path string) (int, map[string]any) {
	t.Helper()
	resp, err := c.Get(base + path)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func noAuthLimit(r *rig) { r.srv.authLim = newLimiter(1000, 1000) }
func noOrgLimit(r *rig)  { r.srv.orgLim = newLimiter(1000, 1000) }

func TestRegisterLoginAndSessionLifecycle(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	c := authClient(t)

	code, out := postJSON(t, c, r.ts.URL, "/api/auth/register", map[string]any{"email": "Ana@Example.com", "password": "longenough1", "name": "Ana"})
	if code != 200 {
		t.Fatalf("register: %d %v", code, out)
	}
	codes, _ := out["recoveryCodes"].([]any)
	if len(codes) != 5 {
		t.Fatalf("recovery codes: %v", out)
	}
	uid := int64(out["id"].(float64))

	_, me := getJSON(t, c, r.ts.URL, "/api/me")
	if me["authenticated"] != true || me["inOffice"] != false {
		t.Fatalf("me after register: %v", me)
	}
	if m := me["auth"].(map[string]any); m["password"] != true || m["github"] != false {
		t.Fatalf("auth methods: %v", m)
	}

	if code, _ := postJSON(t, c, r.ts.URL, "/api/auth/login", map[string]any{"email": "ana@example.com", "password": "wrong-password"}); code != 401 {
		t.Fatalf("wrong password: %d", code)
	}
	if code, out := postJSON(t, c, r.ts.URL, "/api/auth/login", map[string]any{"email": "ana@example.com", "password": "longenough1"}); code != 200 || int64(out["id"].(float64)) != uid {
		t.Fatalf("login: %d %v", code, out)
	}

	// a signed-in account joins the office as itself, not as a new user
	resp, err := c.Post(r.ts.URL+"/api/join", "application/json", strings.NewReader(`{"name":"Ana"}`))
	if err != nil {
		t.Fatal(err)
	}
	var joined struct {
		ID   int64  `json:"id"`
		Role string `json:"role"`
	}
	json.NewDecoder(resp.Body).Decode(&joined)
	resp.Body.Close()
	if joined.ID != uid {
		t.Fatalf("join must attach the signed-in account: got %d want %d", joined.ID, uid)
	}
	if _, me := getJSON(t, c, r.ts.URL, "/api/me"); me["inOffice"] != true || me["role"] != joined.Role {
		t.Fatalf("me after join: %v, role %s", me, joined.Role)
	}

	// sign out invalidates the session server-side
	if resp, err := c.Post(r.ts.URL+"/api/auth/logout", "", nil); err != nil || resp.StatusCode != 204 {
		t.Fatalf("logout: %v", resp)
	} else {
		resp.Body.Close()
	}
	if _, me := getJSON(t, c, r.ts.URL, "/api/me"); me["authenticated"] != false {
		t.Fatalf("me after logout: %v", me)
	}
}

func TestRegisterValidation(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	c := authClient(t)
	if code, _ := postJSON(t, c, r.ts.URL, "/api/auth/register", map[string]any{"email": "a@b.co", "password": "short", "name": "A"}); code != 400 {
		t.Fatalf("weak password: %d", code)
	}
	if code, _ := postJSON(t, c, r.ts.URL, "/api/auth/register", map[string]any{"email": "not-an-email", "password": "longenough1", "name": "A"}); code != 400 {
		t.Fatalf("bad email: %d", code)
	}
	if code, _ := postJSON(t, c, r.ts.URL, "/api/auth/register", map[string]any{"email": "a@b.co", "password": "longenough1", "name": "A"}); code != 200 {
		t.Fatalf("first register: %d", code)
	}
	if code, _ := postJSON(t, c, r.ts.URL, "/api/auth/register", map[string]any{"email": "A@B.CO", "password": "longenough1", "name": "B"}); code != 409 {
		t.Fatalf("duplicate email must be case-insensitive: %d", code)
	}
}

func TestRecoveryCodeFlow(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	c := authClient(t)
	_, out := postJSON(t, c, r.ts.URL, "/api/auth/register", map[string]any{"email": "a@b.co", "password": "longenough1", "name": "A"})
	code, _ := out["recoveryCodes"].([]any)[0].(string)

	if status, _ := postJSON(t, c, r.ts.URL, "/api/auth/recover", map[string]any{"email": "a@b.co", "code": code, "newPassword": "freshpassword"}); status != 200 {
		t.Fatalf("recover: %d", status)
	}
	if status, _ := postJSON(t, c, r.ts.URL, "/api/auth/login", map[string]any{"email": "a@b.co", "password": "longenough1"}); status != 401 {
		t.Fatalf("old password must fail: %d", status)
	}
	if status, _ := postJSON(t, c, r.ts.URL, "/api/auth/login", map[string]any{"email": "a@b.co", "password": "freshpassword"}); status != 200 {
		t.Fatalf("new password must work: %d", status)
	}
	if status, _ := postJSON(t, c, r.ts.URL, "/api/auth/recover", map[string]any{"email": "a@b.co", "code": code, "newPassword": "anotherpass1"}); status != 401 {
		t.Fatalf("a spent recovery code must be rejected: %d", status)
	}
}

// stubProvider fakes the GitHub/Google OAuth endpoints end to end.
func stubProvider(t *testing.T, verified bool) (*httptest.Server, func()) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch req.URL.Path {
		case "/token":
			if req.FormValue("client_secret") == "" {
				t.Error("token exchange must include the client secret")
			}
			w.Write([]byte(`{"access_token":"stub-token"}`))
		case "/user":
			w.Write([]byte(`{"id":424242,"login":"octocat","name":"Octo Cat","sub":"g-1","email":"octo@example.com","email_verified":` + boolJSON(verified) + `}`))
		case "/emails":
			w.Write([]byte(`[{"email":"octo@example.com","primary":true,"verified":` + boolJSON(verified) + `}]`))
		default:
			http.NotFound(w, req)
		}
	}))
	t.Cleanup(srv.Close)
	orig := oauthEndpoints
	oauthEndpoints = map[string]struct{ authorize, token, user, emails string }{
		providerGithub: {authorize: srv.URL + "/authorize", token: srv.URL + "/token", user: srv.URL + "/user", emails: srv.URL + "/emails"},
		providerGoogle: {authorize: srv.URL + "/authorize", token: srv.URL + "/token", user: srv.URL + "/user"},
	}
	return srv, func() { oauthEndpoints = orig }
}

func boolJSON(b bool) string {
	if b {
		return "true"
	}
	return "false"
}

func oauthRig(t *testing.T, verified bool) *rig {
	stub, restore := stubProvider(t, verified)
	r := newRig(t, func(c *config.Config) {
		c.OAuthGitHubClientID = "gh-id"
		c.OAuthGitHubClientSecret = "gh-secret"
		c.OAuthGoogleClientID = "go-id"
		c.OAuthGoogleClientSecret = "go-secret"
		c.PublicURL = stub.URL
	})
	t.Cleanup(restore)
	noAuthLimit(r)
	return r
}

// oauthSignIn walks start -> callback with the state cookie, like a browser.
func oauthSignIn(t *testing.T, r *rig, c *http.Client, provider string) (int, *url.URL) {
	t.Helper()
	resp, err := c.Get(r.ts.URL + "/api/auth/oauth/" + provider + "/start")
	if err != nil {
		t.Fatal(err)
	}
	loc, _ := url.Parse(resp.Header.Get("Location"))
	resp.Body.Close()
	if resp.StatusCode != 302 || loc == nil {
		t.Fatalf("start: %d %v", resp.StatusCode, resp.Header.Get("Location"))
	}
	if loc.Query().Get("client_id") == "" || loc.Query().Get("state") == "" {
		t.Fatalf("authorize url: %v", loc)
	}
	cb := r.ts.URL + "/api/auth/oauth/" + provider + "/callback?code=abc&state=" + url.QueryEscape(loc.Query().Get("state"))
	resp2, err := c.Get(cb)
	if err != nil {
		t.Fatal(err)
	}
	defer resp2.Body.Close()
	back, _ := url.Parse(resp2.Header.Get("Location"))
	return resp2.StatusCode, back
}

func TestOAuthSignInLinksAndReusesTheAccount(t *testing.T) {
	r := oauthRig(t, true)
	if _, me := getJSON(t, authClient(t), r.ts.URL, "/api/me"); me["auth"].(map[string]any)["github"] != true {
		t.Fatalf("github must be advertised: %v", me)
	}

	c := authClient(t)
	if code, back := oauthSignIn(t, r, c, "github"); code != 302 || back.Path != "/" || back.Query().Get("authError") != "" {
		t.Fatalf("callback: %d %v", code, back)
	}
	_, me := getJSON(t, c, r.ts.URL, "/api/me")
	if me["authenticated"] != true || me["name"] != "Octo Cat" {
		t.Fatalf("me after oauth: %v", me)
	}
	uid := int64(me["id"].(float64))

	// the same provider identity signs in to the same account
	c2 := authClient(t)
	if code, back := oauthSignIn(t, r, c2, "github"); code != 302 || back.Query().Get("authError") != "" {
		t.Fatalf("second callback: %d %v", code, back)
	}
	if _, me2 := getJSON(t, c2, r.ts.URL, "/api/me"); int64(me2["id"].(float64)) != uid {
		t.Fatalf("provider identity must map to one account: %d vs %d", int64(me2["id"].(float64)), uid)
	}

	// google is a separate identity on the same verified email: it links to the same account
	c3 := authClient(t)
	if code, back := oauthSignIn(t, r, c3, "google"); code != 302 || back.Query().Get("authError") != "" {
		t.Fatalf("google callback: %d %v", code, back)
	}
	if _, me3 := getJSON(t, c3, r.ts.URL, "/api/me"); int64(me3["id"].(float64)) != uid {
		t.Fatalf("same verified email must link to the same account: %v", me3)
	}
}

func TestOAuthRejectsUnverifiedEmailAndBadState(t *testing.T) {
	r := oauthRig(t, false)
	c := authClient(t)
	if code, back := oauthSignIn(t, r, c, "github"); code != 302 || back.Query().Get("authError") != "email" {
		t.Fatalf("unverified email: %d %v", code, back)
	}
	if _, me := getJSON(t, c, r.ts.URL, "/api/me"); me["authenticated"] != false {
		t.Fatalf("unverified email must not create an account: %v", me)
	}

	// a forged state (no matching cookie) never reaches the token endpoint
	c2 := authClient(t)
	resp, err := c2.Get(r.ts.URL + "/api/auth/oauth/github/callback?code=abc&state=github.forged")
	if err != nil {
		t.Fatal(err)
	}
	back, _ := url.Parse(resp.Header.Get("Location"))
	resp.Body.Close()
	if back == nil || back.Query().Get("authError") != "state" {
		t.Fatalf("forged state: %v", back)
	}

	// provider-side denial
	c3 := authClient(t)
	resp3, err := c3.Get(r.ts.URL + "/api/auth/oauth/github/start")
	if err != nil {
		t.Fatal(err)
	}
	resp3.Body.Close()
	resp4, err := c3.Get(r.ts.URL + "/api/auth/oauth/github/callback?error=access_denied")
	if err != nil {
		t.Fatal(err)
	}
	back4, _ := url.Parse(resp4.Header.Get("Location"))
	resp4.Body.Close()
	if back4 == nil || back4.Query().Get("authError") != "denied" {
		t.Fatalf("denied: %v", back4)
	}
}

func TestOAuthHiddenWhenNotConfigured(t *testing.T) {
	r := newRig(t, nil)
	resp, err := authClient(t).Get(r.ts.URL + "/api/auth/oauth/github/start")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 404 {
		t.Fatalf("unconfigured provider must 404: %d", resp.StatusCode)
	}
}

// A password registration proves nothing about email ownership, so a provider identity must
// never be linked onto it: that would let an attacker pre-register an address and capture the
// owner's later GitHub/Google sign-in (pre-hijack).
func TestOAuthRefusesToLinkOntoAPasswordAccount(t *testing.T) {
	r := oauthRig(t, true)
	owner := authClient(t)
	if code, _ := postJSON(t, owner, r.ts.URL, "/api/auth/register", map[string]any{"email": "octo@example.com", "password": "longenough1", "name": "Squatter"}); code != 200 {
		t.Fatal("register")
	}

	attacker := authClient(t)
	if code, back := oauthSignIn(t, r, attacker, "github"); code != 302 || back.Query().Get("authError") != "registered" {
		t.Fatalf("oauth onto a password account: %d %v", code, back)
	}
	if _, me := getJSON(t, attacker, r.ts.URL, "/api/me"); me["authenticated"] != false {
		t.Fatalf("no session may be created: %v", me)
	}
	// the password account is untouched: its owner still signs in, and the provider identity is not linked
	if code, out := postJSON(t, owner, r.ts.URL, "/api/auth/login", map[string]any{"email": "octo@example.com", "password": "longenough1"}); code != 200 || out["name"] != "Squatter" {
		t.Fatalf("password owner must be unaffected: %d %v", code, out)
	}
	var links int
	if err := r.st.DB.QueryRow(`SELECT COUNT(*) FROM oauth_accounts`).Scan(&links); err != nil || links != 0 {
		t.Fatalf("the provider identity must not be linked: %d %v", links, err)
	}
}

// A recovery reset must end every session issued before it.
func TestRecoveryRevokesOtherSessions(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	laptop := authClient(t)
	phone := authClient(t)
	_, out := postJSON(t, laptop, r.ts.URL, "/api/auth/register", map[string]any{"email": "a@b.co", "password": "longenough1", "name": "A"})
	code, _ := out["recoveryCodes"].([]any)[1].(string)
	if status, _ := postJSON(t, phone, r.ts.URL, "/api/auth/login", map[string]any{"email": "a@b.co", "password": "longenough1"}); status != 200 {
		t.Fatal("second session")
	}
	fresh := authClient(t)
	if status, _ := postJSON(t, fresh, r.ts.URL, "/api/auth/recover", map[string]any{"email": "a@b.co", "code": code, "newPassword": "freshpassword"}); status != 200 {
		t.Fatal("recover")
	}
	for name, c := range map[string]*http.Client{"register session": laptop, "login session": phone} {
		if _, me := getJSON(t, c, r.ts.URL, "/api/me"); me["authenticated"] != false {
			t.Fatalf("%s must be revoked by the recovery", name)
		}
	}
	if _, me := getJSON(t, fresh, r.ts.URL, "/api/me"); me["authenticated"] != true {
		t.Fatal("the recovery session itself must work")
	}
}

// Distinct provider identities get distinct procedural avatars (the digest bytes are reduced
// modulo each palette size, not clamped to zero).
func TestOAuthAvatarUsesTheWholePalette(t *testing.T) {
	seen := map[string]bool{}
	for i := 0; i < 64; i++ {
		seen[string(oauthAvatar("github", strconv.Itoa(i)))] = true
	}
	if len(seen) < 24 {
		t.Fatalf("avatars collapse to too few looks: %d distinct in 64 identities", len(seen))
	}
}

func TestPasswordsAreHashedNeverStored(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	c := authClient(t)
	if _, out := postJSON(t, c, r.ts.URL, "/api/auth/register", map[string]any{"email": "a@b.co", "password": "longenough1", "name": "A"}); out["password"] != nil {
		t.Fatalf("register response leaks the password: %v", out)
	}
	var stored int
	if err := r.st.DB.QueryRow(`SELECT COUNT(*) FROM users WHERE password_hash LIKE '%longenough1%'`).Scan(&stored); err != nil || stored != 0 {
		t.Fatalf("password stored in clear: %d %v", stored, err)
	}
	var hash string
	if err := r.st.DB.QueryRow(`SELECT password_hash FROM users WHERE email='a@b.co'`).Scan(&hash); err != nil || !strings.HasPrefix(hash, "pbkdf2$") {
		t.Fatalf("hash format: %q %v", hash, err)
	}
}
