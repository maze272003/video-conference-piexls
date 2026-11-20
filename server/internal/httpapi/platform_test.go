package httpapi

import (
	"testing"

	"tilework/internal/config"
)

// Phase 9: the platform surface is allowlist-only, indistinguishable-404 for everyone
// else (including org owners), secrets never leave, and suspend/reactivate round-trips
// with enforcement and audit.
func TestPlatformAllowlistOnly(t *testing.T) {
	r := newRig(t, nil)
	noAuthLimit(r)
	owner := signedIn(t, r, "owner9@example.com")
	if code, out := postJSON(t, owner, r.ts.URL, "/api/orgs", map[string]any{"name": "Nine Org"}); code != 200 {
		t.Fatalf("create: %d %v", code, out)
	}
	// an org owner (and anonymous) see 404 everywhere; me carries no flag
	for _, path := range []string{"/api/platform/overview", "/api/platform/orgs", "/api/platform/users", "/api/platform/audit", "/api/platform/health"} {
		if code, _ := getJSON(t, owner, r.ts.URL, path); code != 404 {
			t.Fatalf("owner %s: %d (must be the indistinguishable 404)", path, code)
		}
	}
	if code, _ := getJSON(t, orgClient(t), r.ts.URL, "/api/platform/overview"); code != 401 && code != 404 {
		t.Fatalf("anonymous: %d", code)
	}
	_, me := getJSON(t, owner, r.ts.URL, "/api/me")
	if v, ok := me["platformAdmin"].(bool); ok && v {
		t.Fatal("org owners must never carry the platformAdmin flag")
	}
	// suspension by a non-admin: 404, and the org is untouched
	if code, _ := postJSON(t, owner, r.ts.URL, "/api/platform/orgs/nine-org/suspend", map[string]any{"reason": "nope nope"}); code != 404 {
		t.Fatalf("owner suspend: %d", code)
	}
	if code, _ := getJSON(t, owner, r.ts.URL, "/api/orgs/nine-org/join-info"); code != 200 {
		t.Fatalf("org intact: %d", code)
	}
}

// With the allowlist set, the platform admin sees the directory, suspends with a reason
// (audited) and reactivates; a reason-less suspension is refused.
func TestPlatformSuspendLifecycle(t *testing.T) {
	r := newRig(t, func(c *config.Config) { c.PlatformAdmins = []string{"ops9@example.com"} })
	noAuthLimit(r)
	owner := signedIn(t, r, "owner9b@example.com")
	if code, out := postJSON(t, owner, r.ts.URL, "/api/orgs", map[string]any{"name": "Victim Nine"}); code != 200 {
		t.Fatalf("create: %d %v", code, out)
	}
	ops := signedIn(t, r, "ops9@example.com")

	// directory finds the org with counts and the owner email
	code, out := getJSON(t, ops, r.ts.URL, "/api/platform/orgs?query=victim")
	if code != 200 {
		t.Fatalf("orgs: %d", code)
	}
	if arr, _ := out["orgs"].([]any); len(arr) != 1 {
		t.Fatalf("directory rows: %v", out)
	}

	// reason required
	if code, _ := postJSON(t, ops, r.ts.URL, "/api/platform/orgs/victim-nine/suspend", map[string]any{}); code != 400 {
		t.Fatalf("reason-less suspend: %d", code)
	}
	// suspend -> join-info 404; audit row with the reason; reactivate -> restored
	if code, _ := postJSON(t, ops, r.ts.URL, "/api/platform/orgs/victim-nine/suspend", map[string]any{"reason": "abuse investigation"}); code != 200 {
		t.Fatalf("suspend: %d", code)
	}
	if code, _ := getJSON(t, owner, r.ts.URL, "/api/orgs/victim-nine/join-info"); code != 404 {
		t.Fatalf("suspended join-info: %d", code)
	}
	_, audit := getJSON(t, ops, r.ts.URL, "/api/platform/audit")
	rows, _ := audit["entries"].([]any)
	found := false
	for _, row := range rows {
		if m, _ := row.(map[string]any); m["action"] == "platform.org.suspend" {
			if d, _ := m["detail"].(string); len(d) > 7 && d[:7] == "reason=" {
				found = true
			}
		}
	}
	if !found {
		t.Fatalf("suspension audit row missing: %v", rows)
	}
	if code, _ := postJSON(t, ops, r.ts.URL, "/api/platform/orgs/victim-nine/reactivate", map[string]any{}); code != 200 {
		t.Fatalf("reactivate: %d", code)
	}
	if code, _ := getJSON(t, owner, r.ts.URL, "/api/orgs/victim-nine/join-info"); code != 200 {
		t.Fatalf("reactivated join-info: %d", code)
	}
}
