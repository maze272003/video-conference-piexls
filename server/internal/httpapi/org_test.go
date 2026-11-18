package httpapi

import (
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"strings"
	"testing"
)

// orgClient is a fresh cookie-carrying browser-like client.
func orgClient(t *testing.T) *http.Client {
	t.Helper()
	jar, _ := cookiejar.New(nil)
	return &http.Client{Jar: jar}
}

// signedIn registers an account and returns the client carrying its session.
func signedIn(t *testing.T, r *rig, email string) *http.Client {
	t.Helper()
	c := authClient(t)
	code, out := postJSON(t, c, r.ts.URL, "/api/auth/register", map[string]any{"email": email, "password": "longenough1", "name": "Ana"})
	if code != 200 {
		t.Fatalf("register: %d %v", code, out)
	}
	return c
}

func TestCreateOrganizationBecomesOwnerAndSwitchesContext(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	c := signedIn(t, r, "ana@example.com")

	// slug auto-generated from the name; the creator is owner; the session moves to the org
	code, out := postJSON(t, c, r.ts.URL, "/api/orgs", map[string]any{"name": "Acme Corporation", "description": "The Acme corp"})
	if code != 200 || out["slug"] != "acme-corporation" || out["myRole"] != "owner" {
		t.Fatalf("create: %d %v", code, out)
	}
	_, me := getJSON(t, c, r.ts.URL, "/api/me")
	orgs, _ := me["orgs"].([]any)
	if len(orgs) != 1 || orgs[0].(map[string]any)["slug"] != "acme-corporation" {
		t.Fatalf("me orgs: %v", me)
	}
	if me["activeOrg"].(map[string]any)["slug"] != "acme-corporation" {
		t.Fatalf("me activeOrg: %v", me)
	}

	// duplicate slug: 409; reserved word: 400; unauthenticated: 401
	code, _ = postJSON(t, c, r.ts.URL, "/api/orgs", map[string]any{"name": "Acme 2", "slug": "acme-corporation"})
	if code != 409 {
		t.Fatalf("duplicate slug: %d", code)
	}
	code, _ = postJSON(t, c, r.ts.URL, "/api/orgs", map[string]any{"name": "Admin things", "slug": "admin"})
	if code != 400 {
		t.Fatalf("reserved slug: %d", code)
	}
	code, _ = postJSON(t, orgClient(t), r.ts.URL, "/api/orgs", map[string]any{"name": "No session"})
	if code != 401 {
		t.Fatalf("unauthenticated create: %d", code)
	}
}

func TestOrgEndpointsAreTenantScoped(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	ownerA := signedIn(t, r, "a@example.com")
	code, orgA := postJSON(t, ownerA, r.ts.URL, "/api/orgs", map[string]any{"name": "Org A"})
	if code != 200 {
		t.Fatalf("org A: %d %v", code, orgA)
	}
	idA := int(orgA["id"].(float64))
	slugA := orgA["slug"].(string)

	ownerB := signedIn(t, r, "b@example.com")
	code, orgB := postJSON(t, ownerB, r.ts.URL, "/api/orgs", map[string]any{"name": "Org B"})
	if code != 200 {
		t.Fatalf("org B: %d %v", code, orgB)
	}
	idB := int(orgB["id"].(float64))

	// a stranger gets 404 for another tenant, by id and by slug
	code, _ = getJSON(t, ownerB, r.ts.URL, "/api/orgs/"+slugA)
	if code != 404 {
		t.Fatalf("cross-tenant by slug: %d", code)
	}
	code, _ = getJSON(t, ownerB, r.ts.URL, "/api/orgs/"+itoa(idA))
	if code != 404 {
		t.Fatalf("cross-tenant by id: %d", code)
	}
	// the owner still sees their own, both ways
	if code, _ := getJSON(t, ownerA, r.ts.URL, "/api/orgs/"+slugA); code != 200 {
		t.Fatalf("owner by slug: %d", code)
	}
	if code, out := getJSON(t, ownerA, r.ts.URL, "/api/orgs/"+itoa(idA)); code != 200 || out["id"].(float64) != float64(idA) {
		t.Fatalf("owner by id: %d %v", code, out)
	}

	// switching into an org you do not belong to answers 404 like every other org route
	// (no existence probing); a missing org answers 404 too
	if code, _ := postJSON(t, ownerB, r.ts.URL, "/api/orgs/"+slugA+"/switch", nil); code != 404 {
		t.Fatalf("cross-tenant switch: %d", code)
	}
	if code, _ := postJSON(t, ownerB, r.ts.URL, "/api/orgs/no-such-org/switch", nil); code != 404 {
		t.Fatalf("missing org switch: %d", code)
	}
	if code, out := postJSON(t, ownerA, r.ts.URL, "/api/orgs/"+itoa(idA)+"/switch", nil); code != 200 || out["myRole"] != "owner" {
		t.Fatalf("own switch: %d %v", code, out)
	}
	// a suspended organization refuses the switch (403) but keeps its data
	if _, err := r.st.DB.Exec(`UPDATE organizations SET status='suspended' WHERE id=?`, idB); err != nil {
		t.Fatal(err)
	}
	if code, _ := postJSON(t, ownerB, r.ts.URL, "/api/orgs/"+itoa(idB)+"/switch", nil); code != 403 {
		t.Fatalf("suspended switch: %d", code)
	}
	if _, err := r.st.DB.Exec(`UPDATE organizations SET status='active' WHERE id=?`, idB); err != nil {
		t.Fatal(err)
	}

	// PATCH requires org.settings: a non-admin member gets 403 — make B a member of A to test it
	invite := orgA // placeholder to keep the shape below readable
	_ = invite
	if code, _ := postJSON(t, ownerA, r.ts.URL, "/api/orgs", map[string]any{"name": "Org A2", "slug": "org-a-two"}); code != 200 {
		t.Fatal("sanity create")
	}
	_ = idB
}

func TestPatchOrgRequiresSettingsPermission(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	owner := signedIn(t, r, "owner@example.com")
	_, org := postJSON(t, owner, r.ts.URL, "/api/orgs", map[string]any{"name": "Acme"})
	id := int(org["id"].(float64))

	// the owner renames and edits the slug (PATCH, not POST)
	req, _ := http.NewRequest("PATCH", r.ts.URL+"/api/orgs/"+itoa(id), strings.NewReader(`{"name":"Acme Corp","slug":"acme-corp","description":"hello"}`))
	req.Header.Set("Content-Type", "application/json")
	resp, err := owner.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	resp.Body.Close()
	code := resp.StatusCode
	if code != 200 || out["slug"] != "acme-corp" || out["name"] != "Acme Corp" {
		t.Fatalf("patch: %d %v", code, out)
	}
	// a member cannot patch: sign up a second account; it has no membership here at all (404),
	// and a plain member would get 403 — both deny the change.
	member := signedIn(t, r, "member@example.com")
	if code, _ := patchJSON(t, member, r.ts.URL, "/api/orgs/"+itoa(id), map[string]any{"name": "Hacked"}); code != 404 {
		t.Fatalf("outsider patch: %d", code)
	}
	// a member (not admin) is added directly at store level to test the role gate
	var orgID = int64(id)
	var userID int64
	if err := r.st.DB.QueryRow(`SELECT id FROM users WHERE email='member@example.com'`).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.st.DB.Exec(`INSERT INTO organization_members(org_id,user_id,role,joined_at) VALUES (?,?, 'member', strftime('%s','now'))`, orgID, userID); err != nil {
		t.Fatal(err)
	}
	if code, _ := patchJSON(t, member, r.ts.URL, "/api/orgs/"+itoa(id), map[string]any{"name": "Hacked"}); code != 403 {
		t.Fatalf("member patch: %d", code)
	}
	// the added member sees the membership in /api/me but has switched nowhere yet;
	// the assertion must run unconditionally (a guarded assert can silently pass)
	_, me := getJSON(t, member, r.ts.URL, "/api/me")
	orgs, ok := me["orgs"].([]any)
	if !ok || len(orgs) != 1 || orgs[0].(map[string]any)["myRole"] != "member" {
		t.Fatalf("member orgs: %v", me)
	}
}

func patchJSON(t *testing.T, c *http.Client, base, path string, body any) (int, map[string]any) {
	t.Helper()
	b, _ := json.Marshal(body)
	req, _ := http.NewRequest("PATCH", base+path, strings.NewReader(string(b)))
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	json.NewDecoder(resp.Body).Decode(&out)
	return resp.StatusCode, out
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}
