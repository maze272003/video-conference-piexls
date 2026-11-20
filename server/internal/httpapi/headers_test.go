package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Phase 10: the complete security-header set rides on every response, API and SPA alike.
func TestSecurityHeaders(t *testing.T) {
	r := newRig(t, nil)
	for _, path := range []string{"/healthz", "/api/orgs", "/"} {
		req := httptest.NewRequest(http.MethodGet, r.ts.URL+path, nil)
		rec := httptest.NewRecorder()
		r.srv.Handler().ServeHTTP(rec, req)
		hd := rec.Header()
		got := hd.Get("Content-Security-Policy")
		if !strings.Contains(got, "default-src 'self'") || !strings.Contains(got, "frame-ancestors 'none'") {
			t.Fatalf("%s CSP: %q", path, got)
		}
		if !strings.Contains(got, "connect-src 'self' ws: wss:") || strings.Contains(got, "connect-src *") {
			t.Fatalf("%s CSP connect-src must stay restricted: %q", path, got)
		}
		if strings.Contains(got, "font-src 'self' data:") {
			t.Fatalf("%s CSP font-src over-permissive: %q", path, got)
		}
		if hd.Get("X-Frame-Options") != "DENY" {
			t.Fatalf("%s frame options: %q", path, hd.Get("X-Frame-Options"))
		}
		if hd.Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("%s nosniff missing", path)
		}
		if hd.Get("Referrer-Policy") == "" || hd.Get("Permissions-Policy") == "" {
			t.Fatalf("%s referrer/permissions missing", path)
		}
		// HSTS only belongs to TLS-fronted production deployments
		if env := r.srv.cfg.Env; env == "production" && hd.Get("Strict-Transport-Security") == "" {
			t.Fatalf("%s production must send HSTS", path)
		} else if env != "production" && hd.Get("Strict-Transport-Security") != "" {
			t.Fatalf("%s non-production must not send HSTS", path)
		}
	}
}
