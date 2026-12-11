package httpapi

import (
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"tilework/internal/config"
)

// cspDirective returns the value of one directive from a CSP header string.
func cspDirective(got, name string) string {
	for _, d := range strings.Split(got, ";") {
		d = strings.TrimSpace(d)
		if strings.HasPrefix(d, name+" ") {
			return strings.TrimSpace(strings.TrimPrefix(d, name+" "))
		}
	}
	return ""
}

func cspOf(t *testing.T, r *rig) string {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, r.ts.URL+"/healthz", nil)
	rec := httptest.NewRecorder()
	r.srv.Handler().ServeHTTP(rec, req)
	return rec.Header().Get("Content-Security-Policy")
}

// The CSP is derived from config: the SFU host (all four schemes), the speech endpoint
// only when opted in, embed-capable img/frame sources, and no hardcoded tenant URL or
// scheme wildcards.
func TestCSPFromConfig(t *testing.T) {
	r1 := newRig(t, func(c *config.Config) { c.LiveKitURL = "wss://media.example.com" })
	got := cspOf(t, r1)
	connect := cspDirective(got, "connect-src")
	tokens := strings.Fields(connect)
	has := func(v string) bool { return slices.Contains(tokens, v) }
	if !has("'self'") || !has("wss://media.example.com") || !has("ws://media.example.com") ||
		!has("https://media.example.com") || !has("http://media.example.com") {
		t.Fatalf("connect-src must carry the configured host in all four schemes (the LiveKit SDK also probes the SFU over HTTP(S) when a signal connection fails): %q", connect)
	}
	if strings.Contains(got, "tilepixel") {
		t.Fatalf("the hardcoded tenant URL must be gone: %q", got)
	}
	if has("ws:") || has("wss:") {
		t.Fatalf("bare scheme wildcards must be gone from connect-src: %q", connect)
	}
	if img := cspDirective(got, "img-src"); !slices.Contains(strings.Fields(img), "https:") {
		t.Fatalf("img-src must allow https: for embedded images: %q", img)
	}
	if frame := cspDirective(got, "frame-src"); !slices.Contains(strings.Fields(frame), "https:") {
		t.Fatalf("frame-src must allow https: for embedded sites: %q", frame)
	}
	if strings.Contains(got, "www.google.com/speech-api") {
		t.Fatalf("the speech endpoint needs TILEWORK_ALLOW_SPEECH=1: %q", got)
	}

	r2 := newRig(t, func(c *config.Config) { c.LiveKitURL = "wss://media.example.com"; c.AllowSpeech = true })
	got2 := cspOf(t, r2)
	if !strings.Contains(got2, "https://www.google.com/speech-api/") {
		t.Fatalf("AllowSpeech must add Chrome's speech endpoint to connect-src: %q", cspDirective(got2, "connect-src"))
	}

	r3 := newRig(t, func(c *config.Config) { c.LiveKitURL = "" })
	if connect := cspDirective(cspOf(t, r3), "connect-src"); connect != "'self'" {
		t.Fatalf("without a LiveKit URL connect-src must be exactly 'self': %q", connect)
	}
}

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
		if tokens := strings.Fields(cspDirective(got, "connect-src")); !slices.Contains(tokens, "'self'") || slices.Contains(tokens, "ws:") || slices.Contains(tokens, "wss:") || slices.Contains(tokens, "*") {
			t.Fatalf("%s CSP connect-src must stay restricted without scheme wildcards: %q", path, got)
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
