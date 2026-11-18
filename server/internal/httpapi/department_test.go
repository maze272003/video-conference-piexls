package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

// orgMemberClient registers an account and inserts a direct organization membership with the
// given role (the store-level way to arrange roles the API intentionally cannot self-assign).
func orgMemberClient(t *testing.T, r *rig, orgID int64, email, role string) *http.Client {
	t.Helper()
	c := signedIn(t, r, email)
	var userID int64
	if err := r.st.DB.QueryRow(`SELECT id FROM users WHERE email=?`, email).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if _, err := r.st.DB.Exec(`INSERT INTO organization_members(org_id,user_id,role,joined_at) VALUES (?,?,?,strftime('%s','now'))`, orgID, userID, role); err != nil {
		t.Fatal(err)
	}
	return c
}

func createDept(t *testing.T, c *http.Client, base, orgSlug, name, slug string) (int, map[string]any) {
	t.Helper()
	return postJSON(t, c, base, "/api/orgs/"+orgSlug+"/departments", map[string]any{"name": name, "slug": slug})
}

func TestDepartmentLifecycleAndPermissions(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	noOrgLimit(r)
	owner := signedIn(t, r, "owner@example.com")
	code, org := postJSON(t, owner, r.ts.URL, "/api/orgs", map[string]any{"name": "Acme"})
	if code != 200 {
		t.Fatalf("org: %d %v", code, org)
	}
	slug := org["slug"].(string)

	// owner creates two departments
	if code, out := createDept(t, owner, r.ts.URL, slug, "Engineering", "engineering"); code != 200 || out["slug"] != "engineering" {
		t.Fatalf("create: %d %v", code, out)
	}
	if code, _ := createDept(t, owner, r.ts.URL, slug, "Marketing", "marketing"); code != 200 {
		t.Fatalf("create 2: %d", code)
	}
	// duplicate slug within the org: 409; reserved word: 400; short name: 400
	if code, _ := createDept(t, owner, r.ts.URL, slug, "Eng 2", "engineering"); code != 409 {
		t.Fatalf("duplicate: %d", code)
	}
	if code, _ := createDept(t, owner, r.ts.URL, slug, "Admin things", "admin"); code != 400 {
		t.Fatalf("reserved: %d", code)
	}
	if code, _ := createDept(t, owner, r.ts.URL, slug, "X", "x-dept"); code != 400 {
		t.Fatalf("short name: %d", code)
	}

	// member: may list, may not create or patch
	member := orgMemberClient(t, r, int64(org["id"].(float64)), "member@example.com", "member")
	if code, out := getJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/departments"); code != 200 || len(out["departments"].([]any)) != 2 {
		t.Fatalf("member list: %d %v", code, out)
	}
	if code, _ := createDept(t, member, r.ts.URL, slug, "Sneaky", "sneaky"); code != 403 {
		t.Fatalf("member create: %d", code)
	}
	if code, _ := patchJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering", map[string]any{"name": "Hacked"}); code != 403 {
		t.Fatalf("member patch: %d", code)
	}

	// guest: no department visibility at all
	guest := orgMemberClient(t, r, int64(org["id"].(float64)), "guest@example.com", "guest")
	if code, _ := getJSON(t, guest, r.ts.URL, "/api/orgs/"+slug+"/departments"); code != 403 {
		t.Fatalf("guest list: %d", code)
	}

	// a stranger (non-member) gets 404 for everything — no tenant existence leak
	stranger := signedIn(t, r, "stranger@example.com")
	if code, _ := getJSON(t, stranger, r.ts.URL, "/api/orgs/"+slug+"/departments"); code != 404 {
		t.Fatalf("stranger list: %d", code)
	}
	if code, _ := createDept(t, stranger, r.ts.URL, slug, "Nope", "nope"); code != 404 {
		t.Fatalf("stranger create: %d", code)
	}

	// another tenant's owner gets 404 on Acme's departments too
	ownerB := signedIn(t, r, "b@example.com")
	postJSON(t, ownerB, r.ts.URL, "/api/orgs", map[string]any{"name": "Beta"})
	if code, _ := getJSON(t, ownerB, r.ts.URL, "/api/orgs/"+slug+"/departments"); code != 404 {
		t.Fatalf("cross-tenant list: %d", code)
	}
	if code, _ := patchJSON(t, ownerB, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering", map[string]any{"name": "Beta Eng"}); code != 404 {
		t.Fatalf("cross-tenant patch: %d", code)
	}

	// suspended organization: members cannot even list
	if _, err := r.st.DB.Exec(`UPDATE organizations SET status='suspended' WHERE slug=?`, slug); err != nil {
		t.Fatal(err)
	}
	if code, _ := getJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/departments"); code != 403 {
		t.Fatalf("suspended list: %d", code)
	}
	if _, err := r.st.DB.Exec(`UPDATE organizations SET status='active' WHERE slug=?`, slug); err != nil {
		t.Fatal(err)
	}

	// rename and re-slug by the owner, then a conflict on the new slug
	if code, out := patchJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering", map[string]any{"name": "Platform", "slug": "platform"}); code != 200 || out["slug"] != "platform" {
		t.Fatalf("patch: %d %v", code, out)
	}
	if code, _ := patchJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/departments/marketing", map[string]any{"slug": "platform"}); code != 409 {
		t.Fatalf("rename conflict: %d", code)
	}
}

func TestDepartmentMembers(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	noOrgLimit(r)
	owner := signedIn(t, r, "owner@example.com")
	code, org := postJSON(t, owner, r.ts.URL, "/api/orgs", map[string]any{"name": "Acme"})
	if code != 200 {
		t.Fatalf("org: %d", code)
	}
	orgID := int64(org["id"].(float64))
	slug := org["slug"].(string)
	if code, _ := createDept(t, owner, r.ts.URL, slug, "Engineering", "engineering"); code != 200 {
		t.Fatal("dept")
	}
	// an organization member (role member) joins the department
	member := orgMemberClient(t, r, orgID, "mia@example.com", "member")
	var miaID int64
	if err := r.st.DB.QueryRow(`SELECT id FROM users WHERE email='mia@example.com'`).Scan(&miaID); err != nil {
		t.Fatal(err)
	}

	// a non-org user cannot be added (404), a member of the org cannot manage (403)
	code, _ = postJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering/members", map[string]any{"userId": miaID})
	if code != 403 {
		t.Fatalf("member add: %d", code)
	}
	outsider := signedIn(t, r, "outsider@example.com")
	var outID int64
	_ = outsider // the added user simply must not be an organization member
	if err := r.st.DB.QueryRow(`SELECT id FROM users WHERE email='outsider@example.com'`).Scan(&outID); err != nil {
		t.Fatal(err)
	}
	if code, _ := postJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering/members", map[string]any{"userId": outID}); code != 404 {
		t.Fatalf("non-org user add: %d", code)
	}
	if code, out := postJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering/members", map[string]any{"userId": miaID}); code != 200 || out["added"].(float64) != float64(miaID) {
		t.Fatalf("add: %d %v", code, out)
	}
	// duplicate membership: 409
	if code, _ := postJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering/members", map[string]any{"userId": miaID}); code != 409 {
		t.Fatalf("duplicate add: %d", code)
	}

	// member lists the department's members
	code, out := getJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering/members")
	if code != 200 || len(out["members"].([]any)) != 2 {
		t.Fatalf("list members: %d %v", code, out) // owner + the added member
	}
	if code, _ := postJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering/members", map[string]any{"userId": miaID}); code != 403 {
		t.Fatalf("member re-add must stay 403: %d", code)
	}

	// removal by the owner, then the second removal is a 404
	if code, _ := deleteJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering/members/"+itoa(int(miaID))); code != 200 {
		t.Fatalf("remove: %d", code)
	}
	if code, _ := deleteJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering/members/"+itoa(int(miaID))); code != 404 {
		t.Fatalf("remove again: %d", code)
	}

	// deleting the department removes its memberships (cascade)
	if code, _ := deleteJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering"); code != 200 {
		t.Fatalf("delete dept: %d", code)
	}
	if code, _ := getJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/departments/engineering/members"); code != 404 {
		t.Fatalf("members of a deleted department: %d", code)
	}
}

func TestOrgMembersListAndOnboardingComplete(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	owner := signedIn(t, r, "owner@example.com")
	code, org := postJSON(t, owner, r.ts.URL, "/api/orgs", map[string]any{"name": "Acme"})
	if code != 200 {
		t.Fatalf("org: %d", code)
	}
	slug := org["slug"].(string)
	orgID := int64(org["id"].(float64))
	member := orgMemberClient(t, r, orgID, "mia@example.com", "member")

	// member list: shape and content
	code, out := getJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/members")
	if code != 200 {
		t.Fatalf("org members: %d", code)
	}
	list := out["members"].([]any)
	if len(list) != 2 {
		t.Fatalf("members: %v", out)
	}
	first := list[0].(map[string]any)
	if first["role"] == nil || first["name"] == nil || first["id"] == nil {
		t.Fatalf("member shape: %v", first)
	}
	// guest: forbidden
	guest := orgMemberClient(t, r, orgID, "g@example.com", "guest")
	if code, _ := getJSON(t, guest, r.ts.URL, "/api/orgs/"+slug+"/members"); code != 403 {
		t.Fatalf("guest org members: %d", code)
	}

	// before completion the dashboard flags onboarding as open
	_, me := getJSON(t, owner, r.ts.URL, "/api/me")
	if me["activeOrg"].(map[string]any)["onboardingDone"] != false {
		t.Fatalf("onboardingDone: %v", me)
	}

	// a plain member cannot complete onboarding; the owner can, and it sticks
	if code, _ := postJSON(t, member, r.ts.URL, "/api/orgs/"+slug+"/onboarding/complete", nil); code != 403 {
		t.Fatalf("member complete: %d", code)
	}
	if code, _ := postJSON(t, owner, r.ts.URL, "/api/orgs/"+slug+"/onboarding/complete", nil); code != 204 {
		t.Fatalf("owner complete: %d", code)
	}
	_, me = getJSON(t, owner, r.ts.URL, "/api/me")
	if me["activeOrg"].(map[string]any)["onboardingDone"] != true {
		t.Fatalf("onboardingDone after completion: %v", me)
	}
}

func deleteJSON(t *testing.T, c *http.Client, base, path string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodDelete, base+path, nil)
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var out map[string]any
	if strings.Contains(resp.Header.Get("Content-Type"), "json") {
		_ = json.NewDecoder(resp.Body).Decode(&out)
	}
	return resp.StatusCode, out
}
