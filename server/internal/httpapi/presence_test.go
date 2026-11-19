package httpapi

import "testing"

// Phase 8: organization presence is org-scoped and reflects live worlds; the connected
// path is covered by the presence-directory browser scenario.
func TestOrgPresenceTenantScoped(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	a := signedIn(t, r, "a@example.com")
	b := signedIn(t, r, "b@example.com")
	if code, out := postJSON(t, a, r.ts.URL, "/api/orgs", map[string]any{"name": "Org A"}); code != 200 {
		t.Fatalf("create A: %d %v", code, out)
	} else if _, ok := out["slug"].(string); !ok {
		t.Fatalf("slug: %v", out)
	}
	if code, out := postJSON(t, b, r.ts.URL, "/api/orgs", map[string]any{"name": "Org B"}); code != 200 {
		t.Fatalf("create B: %d %v", code, out)
	}

	// nobody connected: both orgs see zero, and the shape is correct
	code, out := getJSON(t, a, r.ts.URL, "/api/orgs/org-a/presence")
	if code != 200 {
		t.Fatalf("presence: %d", code)
	}
	if out["count"].(float64) != 0 {
		t.Fatalf("empty presence: %v", out)
	}
	if arr, ok := out["online"].([]any); !ok || len(arr) != 0 {
		t.Fatalf("online: %v", out)
	}
	// a foreign member gets 404 (orgRef: membership scoping, no existence leak)
	if code, _ := getJSON(t, b, r.ts.URL, "/api/orgs/org-a/presence"); code != 404 {
		t.Fatalf("foreign org presence: %d", code)
	}
	// an anonymous caller is unauthorized
	if code, _ := getJSON(t, orgClient(t), r.ts.URL, "/api/orgs/org-a/presence"); code != 401 {
		t.Fatalf("anonymous presence: %d", code)
	}
}

// The room directory carries the caller's resolved permissions (occupancy exercised in
// the browser scenario, which has a live world).
func TestRoomDirectoryCarriesPerms(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	a := signedIn(t, r, "dir@example.com")
	if code, out := postJSON(t, a, r.ts.URL, "/api/orgs", map[string]any{"name": "Dir Org"}); code != 200 {
		t.Fatalf("create: %d %v", code, out)
	}
	code, out := postJSON(t, a, r.ts.URL, "/api/orgs/dir-org/workspaces", map[string]any{"name": "Main", "access": "org"})
	if code != 200 {
		t.Fatalf("workspace: %d %v", code, out)
	}
	ws, _ := out["slug"].(string)
	code, out = getJSON(t, a, r.ts.URL, "/api/orgs/dir-org/workspaces/"+ws+"/rooms")
	if code != 200 {
		t.Fatalf("directory: %d", code)
	}
	rooms, _ := out["rooms"].([]any)
	if len(rooms) == 0 {
		t.Fatal("the starter workspace exposes rooms")
	}
	first, _ := rooms[0].(map[string]any)
	if _, ok := first["myPerms"].(map[string]any); !ok {
		t.Fatalf("room %v must carry myPerms: %v", first["id"], first)
	}
}
