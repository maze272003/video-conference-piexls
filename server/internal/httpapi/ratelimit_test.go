package httpapi

import (
	"net/http"
	"testing"
)

// Per-account limiter fairness: two signed-in sessions behind one shared RemoteAddr
// (every httptest request comes from 127.0.0.1, exactly the reverse-proxy shape) each
// keep their own acceptance and org-switch budget, while cookie-less hammering stays
// limited by the shared per-IP bucket. These tests deliberately do NOT call
// noAuthLimit: they exercise the real authLim (0.5/s, burst 10).
func TestAcceptInvitationPerUserBudgetBehindOneIP(t *testing.T) {
	r := newRig(t, nil)
	u1 := signedIn(t, r, "one@example.com")
	u2 := signedIn(t, r, "two@example.com")

	// user 1 spends their own accept budget on garbage tokens (each 404s after consuming a token)
	saw429 := false
	for i := 0; i < 12; i++ {
		if code, _ := postJSON(t, u1, r.ts.URL, "/api/invitations/garbage-token/accept", nil); code == http.StatusTooManyRequests {
			saw429 = true
		}
	}
	if !saw429 {
		t.Fatal("user 1 exhausting their own budget must hit 429 within 12 requests")
	}
	// user 2 has their own budget: not rate limited (404 for the garbage token is fine)
	if code, out := postJSON(t, u2, r.ts.URL, "/api/invitations/garbage-token/accept", nil); code == http.StatusTooManyRequests {
		t.Fatalf("user 2 must not share user 1's rate budget behind one IP: %d %v", code, out)
	}
	// unauthenticated hammering stays IP-limited: a cookie-less flood hits 429 quickly
	anon := &http.Client{}
	limited := false
	for i := 0; i < 15 && !limited; i++ {
		if code, _ := postJSON(t, anon, r.ts.URL, "/api/invitations/garbage-token/accept", nil); code == http.StatusTooManyRequests {
			limited = true
		}
	}
	if !limited {
		t.Fatal("a cookie-less flood must stay rate limited by the shared per-IP bucket")
	}
}

// The switchOrg twin of the per-user budget test: same shared-IP shape, same assertions.
func TestSwitchOrgPerUserBudgetBehindOneIP(t *testing.T) {
	r := newRig(t, nil)
	u1 := signedIn(t, r, "one@example.com")
	u2 := signedIn(t, r, "two@example.com")

	saw429 := false
	for i := 0; i < 12; i++ {
		if code, _ := postJSON(t, u1, r.ts.URL, "/api/orgs/no-such-org/switch", nil); code == http.StatusTooManyRequests {
			saw429 = true
		}
	}
	if !saw429 {
		t.Fatal("user 1 exhausting their own budget must hit 429 within 12 requests")
	}
	if code, out := postJSON(t, u2, r.ts.URL, "/api/orgs/no-such-org/switch", nil); code == http.StatusTooManyRequests {
		t.Fatalf("user 2 must not share user 1's rate budget behind one IP: %d %v", code, out)
	}
	anon := &http.Client{}
	limited := false
	for i := 0; i < 15 && !limited; i++ {
		if code, _ := postJSON(t, anon, r.ts.URL, "/api/orgs/no-such-org/switch", nil); code == http.StatusTooManyRequests {
			limited = true
		}
	}
	if !limited {
		t.Fatal("a cookie-less flood must stay rate limited by the shared per-IP bucket")
	}
}
