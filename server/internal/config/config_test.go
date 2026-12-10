package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestTileworkConfiguration(t *testing.T) {
	t.Setenv("TILEWORK_ENV", "production")
	t.Setenv("TILEWORK_ADDR", "127.0.0.1:19001")
	t.Setenv("TILEWORK_DB", "data/preserved.db")
	t.Setenv("TILEWORK_ALLOWED_ORIGINS", "office.example.com")
	t.Setenv("LIVEKIT_URL", "wss://lk.example.com")
	t.Setenv("LIVEKIT_API_KEY", "prodkey")
	t.Setenv("LIVEKIT_API_SECRET", "0123456789abcdef0123456789abcdef")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.Dev() || c.Addr != "127.0.0.1:19001" || c.DBPath != "data/preserved.db" {
		t.Fatalf("Tilework configuration was ignored: %+v", c)
	}
}

func TestLegacyConfigurationRequiresMigration(t *testing.T) {
	for _, key := range []string{"OG_ENV", "OG_DB", "OG_ALLOWED_ORIGINS"} {
		t.Run(key, func(t *testing.T) {
			t.Setenv(key, "legacy-value")
			if _, err := Load(); err == nil || !strings.Contains(err.Error(), "TILEWORK_") {
				t.Fatalf("legacy configuration must fail with migration guidance: %v", err)
			}
		})
	}
}

// The server reads ./.env for keys that are not already in the environment: comments,
// inline comments, quotes and 'export' prefixes are handled; real variables win.
func TestDotEnvFillsUnsetVariablesOnly(t *testing.T) {
	dir := t.TempDir()
	t.Chdir(dir)
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte(`
# comment line
TILEWORK_OFFICE_NAME=DotEnv Office   # trailing comment
TILEWORK_OFFICE_SLUG="quoted-slug"
export TILEWORK_METRICS_TOKEN=0123456789abcdef
MALFORMED LINE WITHOUT EQUALS
=NOKEY
TILEWORK_SESSION_DAYS=7
`), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TILEWORK_ENV", "dev")
	t.Setenv("TILEWORK_SESSION_DAYS", "30") // real environment wins over .env
	t.Setenv("LIVEKIT_URL", "")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.OfficeName != "DotEnv Office" || c.OfficeSlug != "quoted-slug" || c.MetricsToken != "0123456789abcdef" {
		t.Fatalf("dotenv values not applied: %+v", c)
	}
	if c.SessionTTL != 30*24*time.Hour {
		t.Fatalf("a real environment variable must win over .env: %v", c.SessionTTL)
	}
}

func setProd(t *testing.T) {
	t.Helper()
	t.Setenv("TILEWORK_ENV", "production")
	t.Setenv("LIVEKIT_URL", "wss://lk.example.com")
	t.Setenv("LIVEKIT_API_KEY", "prodkey")
	t.Setenv("LIVEKIT_API_SECRET", "0123456789abcdef0123456789abcdef")
	t.Setenv("TILEWORK_ALLOWED_ORIGINS", "office.example.com")
}

func TestProductionAcceptsAFullConfiguration(t *testing.T) {
	setProd(t)
	if _, err := Load(); err != nil {
		t.Fatal(err)
	}
}

func TestProductionRefusesInsecureDefaults(t *testing.T) {
	for name, mutate := range map[string]func(*testing.T){
		"dev LiveKit key":     func(t *testing.T) { t.Setenv("LIVEKIT_API_KEY", "devkey") },
		"short secret":        func(t *testing.T) { t.Setenv("LIVEKIT_API_SECRET", "short") },
		"plain ws://":         func(t *testing.T) { t.Setenv("LIVEKIT_URL", "ws://lk.example.com") },
		"no allowed origins":  func(t *testing.T) { t.Setenv("TILEWORK_ALLOWED_ORIGINS", "") },
		"short metrics token": func(t *testing.T) { t.Setenv("TILEWORK_METRICS_TOKEN", "short") },
	} {
		t.Run(name, func(t *testing.T) {
			setProd(t)
			mutate(t)
			if _, err := Load(); err == nil {
				t.Fatal("production must refuse this configuration")
			}
		})
	}
}

func TestMetricsTokenIsOptionalButValidated(t *testing.T) {
	setProd(t)
	t.Setenv("TILEWORK_METRICS_TOKEN", "0123456789abcdef")
	c, err := Load()
	if err != nil || c.MetricsToken == "" {
		t.Fatalf("%v %v", c, err)
	}
}

func TestAuthRateMustBePositive(t *testing.T) {
	t.Setenv("TILEWORK_AUTH_RATE", "0")
	if _, err := Load(); err == nil {
		t.Fatal("a zero auth rate must be rejected: it would brick every auth endpoint after the burst")
	}
}

func TestTrustedProxiesParsing(t *testing.T) {
	cases := []struct {
		in   string
		want int
		fail bool
	}{
		{"", 0, false},
		{"10.0.0.0/8, 192.168.1.1", 2, false},
		{"172.18.0.0/16", 1, false},
		{"not-an-ip", 0, true},
	}
	for _, c := range cases {
		t.Run(c.in, func(t *testing.T) {
			t.Setenv("TILEWORK_TRUSTED_PROXIES", c.in)
			cfg, err := Load()
			if c.fail {
				if err == nil {
					t.Fatalf("%q must be rejected", c.in)
				}
				return
			}
			if err != nil {
				t.Fatalf("%q: %v", c.in, err)
			}
			if len(cfg.TrustedProxies) != c.want {
				t.Fatalf("%q: got %d nets, want %d", c.in, len(cfg.TrustedProxies), c.want)
			}
		})
	}
}
