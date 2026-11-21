package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"testing"

	"tilework/internal/gamemap"
)

func uProbe(r *rig) (int, map[string]any) {
	jar, _ := cookiejar.New(nil)
	c := &http.Client{Jar: jar}
	resp, err := c.Get(r.ts.URL + "/api/me")
	if err != nil {
		r.t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	startURL := r.ts.URL + "/api/auth/oauth/github/start"
	r.t.Logf("probe start URL: %s", startURL)
	startResp, err2 := c.Get(startURL)
	if err2 == nil {
		body, _ := io.ReadAll(startResp.Body)
		r.t.Logf("probe start: %d body=%q redirect=%q", startResp.StatusCode, string(body), startResp.Header.Get("Location"))
		startResp.Body.Close()
	} else {
		r.t.Logf("probe start err: %v", err2)
	}
	return resp.StatusCode, out
}

// oauthUser walks the SSO flow on a fresh cookie jar and returns the client.
func oauthUser(t *testing.T, r *rig, provider string) *user {
	t.Helper()
	jar, _ := cookiejar.New(nil)
	u := &user{r: r, c: &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	if code, back := oauthSignIn(t, r, u.c, provider); code != 302 || back.Query().Get("authError") != "" {
		t.Fatalf("oauth sign-in: %d %v", code, back.RawQuery)
	}
	return u
}

// orgAdminRig creates an org with one org workspace and enters it as the SSO owner.
// No legacy office-memberships row exists for this user: the exact bug-1/2/3 population.
func orgAdminRig(t *testing.T) (*rig, *user, string) {
	r := oauthRig(t, true)
	u := oauthUser(t, r, "github")
	code, out := u.do("POST", "/api/orgs", map[string]any{"name": "Acme"})
	if code != 200 {
		t.Fatalf("create org: %d %v", code, out)
	}
	slug, _ := out["slug"].(string)
	if slug == "" {
		t.Fatalf("create org: no slug: %v", out)
	}
	if code, out := u.do("POST", "/api/orgs/"+slug+"/onboarding/complete", map[string]any{}); code != 200 && code != 204 {
		t.Fatalf("onboarding complete: %d %v", code, out)
	}
	if code, out := u.do("POST", "/api/orgs/"+slug+"/workspaces", map[string]any{"name": "HQ", "access": "org"}); code != 200 {
		t.Fatalf("create workspace: %d %v", code, out)
	}
	if code, out := u.do("POST", "/api/orgs/"+slug+"/workspaces/hq/enter", nil); code != 200 {
		t.Fatalf("enter workspace: %d %v", code, out)
	}
	return r, u, slug
}

// TestOAuthAdminSurfaceWithoutALegacyMembership pins bugs 1-3: an SSO account that owns
// an org but never went through the legacy office join must reach the org-scoped admin
// surface (me heal, members list, map save) and must not be gated by the legacy
// session role.
func TestOAuthAdminSurfaceWithoutALegacyMembership(t *testing.T) {
	r, owner, slug := orgAdminRig(t)

	// /api/me healed the session's org binding and reports the active org
	code, me := owner.do("GET", "/api/me", nil)
	if code != 200 {
		t.Fatalf("me: %d", code)
	}
	ao, _ := me["activeOrg"].(map[string]any)
	if ao == nil || ao["slug"] != slug {
		t.Fatalf("me activeOrg: %v", me["activeOrg"])
	}

	// the Administration modal lists the org members (org branch)
	code, out := owner.do("GET", "/api/admin/members", nil)
	if code != 200 {
		t.Fatalf("admin members: %d %v", code, out)
	}
	members, _ := out["members"].([]any)
	if len(members) != 1 || out["surface"] != "org" {
		t.Fatalf("members: %v", out)
	}

	// the org admin saves the office map (no legacy role needed)
	mj, _ := json.Marshal(gamemap.Default())
	req, _ := http.NewRequest("PUT", r.ts.URL+"/api/map", bytes.NewReader(mj))
	req.Header.Set("Content-Type", "application/json")
	resp, err := owner.c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != 200 {
		t.Fatalf("put map as org admin: %d body=%s", resp.StatusCode, string(body))
	}

	// invite a member through the same dialog create path (org branch of /api/invites)
	code, out = owner.do("POST", "/api/invites", map[string]any{"role": "member", "maxUses": 1, "hours": 2})
	if code != 200 {
		t.Fatalf("create invite: %d %v", code, out)
	}
	token, _ := out["token"].(string)
	if token == "" {
		t.Fatalf("create invite: no token: %v", out)
	}

	// second account: registers with a password, accepts the org invitation, enters
	jar, _ := cookiejar.New(nil)
	member := &user{r: r, c: &http.Client{Jar: jar}}
	reg := map[string]any{"name": "Member Two", "email": "member-two@example.com", "password": "longenough-1"}
	regJSON, _ := json.Marshal(reg)
	resp2, err := member.c.Post(r.ts.URL+"/api/auth/register", "application/json", bytes.NewReader(regJSON))
	if err != nil {
		t.Fatal(err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != 200 {
		t.Fatalf("register member: %d", resp2.StatusCode)
	}
	if code, out := member.do("POST", "/api/invitations/"+token+"/accept", nil); code != 200 {
		t.Fatalf("accept invitation: %d %v", code, out)
	}
	if code, out := member.do("POST", "/api/orgs/"+slug+"/workspaces/hq/enter", nil); code != 200 {
		t.Fatalf("member enter: %d %v", code, out)
	}

	// without the grant: the map is denied
	mj2, _ := json.Marshal(gamemap.Default())
	req3, _ := http.NewRequest("PUT", r.ts.URL+"/api/map", bytes.NewReader(mj2))
	req3.Header.Set("Content-Type", "application/json")
	resp3, err := member.c.Do(req3)
	if err != nil {
		t.Fatal(err)
	}
	resp3.Body.Close()
	if resp3.StatusCode != 403 {
		t.Fatalf("put map without grant: %d (want 403)", resp3.StatusCode)
	}

	// the owner grants the member via the Administration members tab
	code, out = owner.do("GET", "/api/admin/members", nil)
	if code != 200 {
		t.Fatalf("admin members: %d", code)
	}
	list, _ := out["members"].([]any)
	var memberID int64
	var orgOwnerID int64
	for _, m := range list {
		mm, _ := m.(map[string]any)
		if mm["role"] == "owner" {
			if v, ok3 := mm["id"].(float64); ok3 {
				orgOwnerID = int64(v)
			}
		}
		if mm["name"] == "Member Two" {
			if _, has := mm["canEditMap"]; !has {
				t.Fatalf("org members rows must carry canEditMap: %v", mm)
			}
			if v, ok2 := mm["id"].(float64); ok2 {
				memberID = int64(v)
			}
		}
	}
	if memberID == 0 {
		t.Fatalf("member not in org list: %v", list)
	}
	if code, out = owner.do("PATCH", "/api/admin/members/"+itoa64(memberID), map[string]any{"canEditMap": true}); code != 200 {
		t.Fatalf("grant map edit: %d %v", code, out)
	}
	if code, out = owner.do("PATCH", "/api/admin/members/"+itoa64(int64(memberID)), map[string]any{"canEditMap": true}); code != 200 {
		t.Fatalf("grant map edit: %d %v", code, out)
	}

	// with the grant: the map is allowed
	resp4, err := member.c.Do(req3)
	if err != nil {
		t.Fatal(err)
	}
	resp4.Body.Close()
	if resp4.StatusCode != 200 {
		t.Fatalf("put map with grant: %d (want 200)", resp4.StatusCode)
	}

	// revoke → denied again
	if code, out = owner.do("PATCH", "/api/admin/members/"+itoa64(int64(memberID)), map[string]any{"canEditMap": false}); code != 200 {
		t.Fatalf("revoke map edit: %d %v", code, out)
	}
	resp5, err := member.c.Do(req3)
	if err != nil {
		t.Fatal(err)
	}
	resp5.Body.Close()
	if resp5.StatusCode != 403 {
		t.Fatalf("put map after revoke: %d (want 403)", resp5.StatusCode)
	}

	// a plain member cannot announce
	if code, out = member.do("POST", "/api/admin/announce", map[string]any{"text": "hi"}); code != 403 {
		t.Fatalf("announce as member: %d %v", code, out)
	}

	// security (review C1/H2/L7): plain members get no admin surface, cannot self-promote,
	// and a demotion to guest clears a stale map-editor grant
	if code, out = member.do("GET", "/api/admin/members", nil); code != 403 {
		t.Fatalf("member admin members: %d (want 403)", code)
	}
	if code, out = member.do("PATCH", "/api/admin/members/"+itoa64(memberID), map[string]any{"role": "owner"}); code != 403 {
		t.Fatalf("member grant owner: %d (want 403)", code)
	}
	if code, out = member.do("DELETE", "/api/admin/members/"+itoa64(orgOwnerID), nil); code != 403 {
		t.Fatalf("member remove owner: %d (want 403) %v", code, out)
	}
	if code, out = owner.do("PATCH", "/api/admin/members/"+itoa64(memberID), map[string]any{"role": "guest", "canEditMap": true}); code != 400 {
		t.Fatalf("guest with flag: %d (want 400)", code)
	}
	if code, out = owner.do("PATCH", "/api/admin/members/"+itoa64(memberID), map[string]any{"role": "member"}); code != 200 {
		t.Fatalf("back to member: %d %v", code, out)
	}
	if code, out = owner.do("PATCH", "/api/admin/members/"+itoa64(memberID), map[string]any{"canEditMap": true}); code != 200 {
		t.Fatalf("re-grant: %d %v", code, out)
	}
	if code, out = owner.do("PATCH", "/api/admin/members/"+itoa64(memberID), map[string]any{"role": "guest"}); code != 200 {
		t.Fatalf("demote to guest: %d %v", code, out)
	}
	if code, out = owner.do("PATCH", "/api/admin/members/"+itoa64(memberID), map[string]any{"role": "member"}); code != 200 {
		t.Fatalf("re-promote: %d %v", code, out)
	}
	if code, out = member.do("GET", "/api/admin/members", nil); code != 403 {
		t.Fatalf("member admin members after round trip: %d (want 403)", code)
	}
	resp6, err := member.c.Do(req3)
	if err != nil {
		t.Fatal(err)
	}
	resp6.Body.Close()
	if resp6.StatusCode != 403 {
		t.Fatalf("put map after flag clear: %d (want 403)", resp6.StatusCode)
	}

	// the last administrator cannot demote themselves
	ownerID := int64(0)
	for _, m := range list {
		mm, _ := m.(map[string]any)
		if mm["role"] == "owner" {
			if v, ok3 := mm["id"].(float64); ok3 {
				ownerID = int64(v)
			}
		}
	}
	if code, out = owner.do("PATCH", "/api/admin/members/"+itoa64(ownerID), map[string]any{"role": "member"}); code != 409 {
		t.Fatalf("last admin demotion: %d %v", code, out)
	}
}

func itoa64(n int64) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

// TestBootstrapAdminKeepsTheLegacySurface pins round-2 finding N1: the anonymous-join
// bootstrap admin has an org-less session and must keep the office (legacy) admin
// surface, unaffected by the /api/me heal or the org branch.
func TestBootstrapAdminKeepsTheLegacySurface(t *testing.T) {
	r := newRig(t, nil)
	admin, code := r.join("Admin", "")
	if code != 200 {
		t.Fatalf("bootstrap join: %d", code)
	}

	// /api/me: the heal must NOT bind anything (no org membership rows exist)
	code, me := admin.do("GET", "/api/me", nil)
	if code != 200 {
		t.Fatalf("me: %d", code)
	}
	if ao, ok := me["activeOrg"].(map[string]any); ok && ao != nil {
		t.Fatalf("bootstrap admin must stay org-less, got activeOrg %v", ao)
	}

	// the legacy office admin surface still works
	if code, out := admin.do("GET", "/api/admin/members", nil); code != 200 {
		t.Fatalf("legacy members: %d %v", code, out)
	}
	mj, _ := json.Marshal(gamemap.Default())
	req, _ := http.NewRequest("PUT", r.ts.URL+"/api/map", bytes.NewReader(mj))
	req.Header.Set("Content-Type", "application/json")
	resp, err := admin.c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("legacy put map: %d (want 200)", resp.StatusCode)
	}
}
