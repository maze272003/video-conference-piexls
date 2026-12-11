// Package config loads runtime configuration from environment variables.
// TILEWORK_ENV=dev enables developer conveniences; TILEWORK_ENV=production refuses to
// start with insecure defaults.
package config

import (
	"bufio"
	"errors"
	"fmt"
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Version is the build stamp (git short commit) injected with -ldflags -X at build time.
// "dev" (source builds) and "" are omitted from the client's hello, so they never banner.
var Version = "dev"

type Config struct {
	Env            string // dev | production
	Addr           string
	DBPath         string
	StaticDir      string
	AllowedOrigins []string
	OfficeSlug     string
	OfficeName     string
	SessionTTL     time.Duration
	// MetricsToken protects /metrics with a bearer token. In dev, an empty token leaves /metrics open;
	// in production an empty token disables the endpoint (404).
	MetricsToken string
	// Version is the build stamp advertised in the hello config; the client compares it
	// with the last one it saw to show an update banner. Overridable for tests.
	Version string

	LiveKitURL    string // public ws(s) URL used by browsers
	LiveKitAPIURL string // http(s) URL used by this server for admin calls
	LiveKitKey    string
	LiveKitSecret string

	// OAuth sign-in (GitHub, Google). A provider is enabled by setting both its client id and
	// secret. PublicURL is the origin browsers reach the app on (needed to build redirect URIs).
	OAuthGitHubClientID     string
	OAuthGitHubClientSecret string
	OAuthGoogleClientID     string
	OAuthGoogleClientSecret string
	PublicURL               string

	TickHz         int
	AOICells       int
	MaxPlayers     int
	MaxGroup       int
	MediaTTL       time.Duration // validity of a media join token
	MediaReconcile time.Duration // how often SFU rooms are compared with the world's membership
	JoinRate       int           // dev /api/join requests per second per IP (raise for load tests only)

	AuthRate       float64      // auth-family requests per second per key (IP, or user for session endpoints); load-test knob
	AllowSpeech    bool         // opt-in: adds Chrome's speech endpoint to CSP connect-src (Web Speech API)
	TrustedProxies []*net.IPNet // peers allowed to set X-Forwarded-For for rate-limit keying; empty = ignore XFF entirely

	// SMTP delivery for invitation emails. Without TILEWORK_SMTP_HOST the server runs in
	// dev mode: invitation links are returned to the inviter and logged, nothing is sent.
	SMTPHost     string
	SMTPPort     string
	SMTPUser     string
	SMTPPassword string
	SMTPFrom     string
	SMTPFromName string

	// PlatformAdmins is the allowlist of account emails that may use the platform console
	// (Phase 9). It is deliberately independent of organization roles: no escalation in
	// either direction. Empty disables the platform surface entirely.
	PlatformAdmins []string
	// FakeSFU turns the media client into a deterministic no-op fake for CI smoke tests.
	// Dev/test environments only: production startup refuses to run with it enabled.
	FakeSFU bool

	// EgressDir is the shared volume where LiveKit egress writes recordings (and this
	// server reads them back). Empty disables meeting recording entirely.
	EgressDir string
	// Retention for the janitor: recordings and transcripts older than N days are deleted.
	RecordingRetentionDays  int
	TranscriptRetentionDays int

	// Demo turns a production deployment into a public sandbox: anyone may join WITHOUT an invite (always
	// as a member, never as admin), joins are rate limited per IP, and the office content (map, office chat,
	// whiteboards) is reset to the starter office every DemoReset.
	Demo      bool
	DemoReset time.Duration
}

func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

func envInt(k string, d int) int {
	if v := os.Getenv(k); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return d
}

func envFloat(k string, d float64) float64 {
	if v := os.Getenv(k); v != "" {
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			return f
		}
	}
	return d
}

func (c *Config) Dev() bool { return c.Env != "production" }

// envLineRe bounds keys to the usual shell-variable shape, so a stray line in .env cannot
// inject anything odd into the environment.
var envLineRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// loadDotEnv applies a .env file from the working directory for keys that are not already
// set in the environment: one KEY=VALUE per line, # comments (whole line or after a space),
// optional surrounding quotes. Real environment variables always win, so Compose, systemd
// or scripts/dev.sh overrides keep working.
func loadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return // no .env: nothing to do
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(sc.Text()), "export "))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		if !envLineRe.MatchString(k) {
			continue
		}
		if len(v) >= 2 && (v[0] == '"' || v[0] == '\'') && v[len(v)-1] == v[0] {
			v = v[1 : len(v)-1] // quoted: keep everything, including '#'
		} else if i := strings.Index(v, " #"); i >= 0 {
			v = strings.TrimSpace(v[:i]) // trailing comment
		}
		if _, set := os.LookupEnv(k); !set {
			_ = os.Setenv(k, v)
		}
	}
}

func Load() (*Config, error) {
	loadDotEnv(".env")
	// Reject retired configuration so a production upgrade cannot silently use dev defaults.
	for _, entry := range os.Environ() {
		key, value, _ := strings.Cut(entry, "=")
		if strings.HasPrefix(key, "OG_") && value != "" {
			return nil, fmt.Errorf("rename environment variable %s to TILEWORK_%s before starting Tilework", key, strings.TrimPrefix(key, "OG_"))
		}
	}
	c := &Config{
		Env:          env("TILEWORK_ENV", "dev"),
		Addr:         env("TILEWORK_ADDR", ":8080"),
		DBPath:       env("TILEWORK_DB", "data/tilework.db"),
		StaticDir:    env("TILEWORK_STATIC_DIR", ""),
		OfficeSlug:   env("TILEWORK_OFFICE_SLUG", "default"),
		OfficeName:   env("TILEWORK_OFFICE_NAME", "Office"),
		MetricsToken: env("TILEWORK_METRICS_TOKEN", ""),
		Version: func() string {
			if v := env("TILEWORK_VERSION", ""); v != "" {
				return v
			}
			return Version
		}(),
		SessionTTL:              time.Duration(envInt("TILEWORK_SESSION_DAYS", 30)) * 24 * time.Hour,
		LiveKitURL:              env("LIVEKIT_URL", ""),
		LiveKitAPIURL:           env("LIVEKIT_API_URL", ""),
		LiveKitKey:              env("LIVEKIT_API_KEY", ""),
		LiveKitSecret:           env("LIVEKIT_API_SECRET", ""),
		TickHz:                  envInt("TILEWORK_TICK_HZ", 20),
		AOICells:                envInt("TILEWORK_AOI_CELLS", 2),
		MaxPlayers:              envInt("TILEWORK_MAX_PLAYERS", 2000),
		MaxGroup:                envInt("TILEWORK_MAX_GROUP", 8),
		JoinRate:                envInt("TILEWORK_JOIN_RATE", 20),
		AuthRate:                envFloat("TILEWORK_AUTH_RATE", 0.5),
		AllowSpeech:             env("TILEWORK_ALLOW_SPEECH", "") == "1",
		SMTPHost:                env("TILEWORK_SMTP_HOST", ""),
		SMTPPort:                env("TILEWORK_SMTP_PORT", "587"),
		SMTPUser:                env("TILEWORK_SMTP_USER", ""),
		SMTPPassword:            env("TILEWORK_SMTP_PASSWORD", ""),
		SMTPFrom:                env("TILEWORK_SMTP_FROM", ""),
		SMTPFromName:            env("TILEWORK_SMTP_FROM_NAME", "Tilework"),
		FakeSFU:                 env("TILEWORK_FAKE_SFU", "") == "1",
		EgressDir:               env("TILEWORK_EGRESS_DIR", ""),
		RecordingRetentionDays:  envInt("TILEWORK_RECORDING_RETENTION_DAYS", 30),
		TranscriptRetentionDays: envInt("TILEWORK_TRANSCRIPT_RETENTION_DAYS", 30),
		MediaTTL:                time.Duration(envInt("TILEWORK_MEDIA_TOKEN_TTL_SECONDS", 30)) * time.Second,
		MediaReconcile:          time.Duration(envInt("TILEWORK_MEDIA_RECONCILE_SECONDS", 10)) * time.Second,
		Demo:                    env("TILEWORK_DEMO", "") == "1" || env("TILEWORK_DEMO", "") == "true",
		DemoReset:               time.Duration(envInt("TILEWORK_DEMO_RESET_HOURS", 6)) * time.Hour,
		OAuthGitHubClientID:     env("TILEWORK_OAUTH_GITHUB_CLIENT_ID", ""),
		OAuthGitHubClientSecret: env("TILEWORK_OAUTH_GITHUB_CLIENT_SECRET", ""),
		OAuthGoogleClientID:     env("TILEWORK_OAUTH_GOOGLE_CLIENT_ID", ""),
		OAuthGoogleClientSecret: env("TILEWORK_OAUTH_GOOGLE_CLIENT_SECRET", ""),
		PublicURL:               env("TILEWORK_PUBLIC_URL", ""),
	}
	platAdmins := []string{}
	for _, e := range strings.Split(env("TILEWORK_PLATFORM_ADMINS", ""), ",") {
		if e = strings.ToLower(strings.TrimSpace(e)); e != "" {
			platAdmins = append(platAdmins, e)
		}
	}
	c.PlatformAdmins = platAdmins
	for _, e := range strings.Split(env("TILEWORK_TRUSTED_PROXIES", ""), ",") {
		if e = strings.TrimSpace(e); e == "" {
			continue
		}
		if _, n, err := net.ParseCIDR(e); err == nil {
			c.TrustedProxies = append(c.TrustedProxies, n)
			continue
		}
		if ip := net.ParseIP(e); ip != nil {
			bits := 32
			if ip.To4() == nil {
				bits = 128
			}
			c.TrustedProxies = append(c.TrustedProxies, &net.IPNet{IP: ip, Mask: net.CIDRMask(bits, bits)})
			continue
		}
		return nil, fmt.Errorf("TILEWORK_TRUSTED_PROXIES: %q is not an IP address or CIDR range", e)
	}
	if c.AuthRate <= 0 {
		return nil, errors.New("TILEWORK_AUTH_RATE must be a positive number of requests per second")
	}
	if c.Env == "production" && c.FakeSFU {
		return nil, errors.New("TILEWORK_FAKE_SFU is a test-only mode and must never run in production")
	}
	// retention guard rails: a zero-day retention would wipe everything on the first
	// janitor pass; anything beyond a decade is almost certainly a typo
	clampDays := func(v int) int {
		if v < 1 {
			return 1
		}
		if v > 3650 {
			return 3650
		}
		return v
	}
	c.RecordingRetentionDays = clampDays(c.RecordingRetentionDays)
	c.TranscriptRetentionDays = clampDays(c.TranscriptRetentionDays)
	if c.PublicURL == "" {
		if c.Env == "production" {
			if c.OAuthGitHubClientID != "" || c.OAuthGoogleClientID != "" {
				return nil, errors.New("OAuth sign-in in production requires TILEWORK_PUBLIC_URL (the https origin browsers use)")
			}
		} else {
			c.PublicURL = "http://127.0.0.1:5173" // the dev stack's Vite origin
		}
	}
	c.PublicURL = strings.TrimRight(c.PublicURL, "/")
	if o := env("TILEWORK_ALLOWED_ORIGINS", ""); o != "" {
		c.AllowedOrigins = strings.Split(o, ",")
	}
	if c.Env != "dev" && c.Env != "production" {
		return nil, errors.New("TILEWORK_ENV must be dev or production")
	}
	if c.LiveKitAPIURL == "" && c.LiveKitURL != "" {
		u := c.LiveKitURL
		u = strings.Replace(u, "wss://", "https://", 1)
		u = strings.Replace(u, "ws://", "http://", 1)
		c.LiveKitAPIURL = u
	}
	if c.TickHz < 5 || c.TickHz > 30 {
		return nil, errors.New("TILEWORK_TICK_HZ must be within 5..30")
	}
	if c.Env == "production" {
		if c.LiveKitKey == "" || c.LiveKitSecret == "" || c.LiveKitURL == "" {
			return nil, errors.New("production requires LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET")
		}
		if c.LiveKitKey == "devkey" || len(c.LiveKitSecret) < 32 {
			return nil, errors.New("production requires a non-default LiveKit key and a secret with at least 32 characters")
		}
		if !strings.HasPrefix(c.LiveKitURL, "wss://") {
			return nil, errors.New("production requires LIVEKIT_URL to use wss://")
		}
		if c.MetricsToken != "" && len(c.MetricsToken) < 16 {
			return nil, errors.New("TILEWORK_METRICS_TOKEN must have at least 16 characters")
		}
		if len(c.AllowedOrigins) == 0 {
			return nil, errors.New("production requires TILEWORK_ALLOWED_ORIGINS (e.g. office.example.com)")
		}
	}
	return c, nil
}
