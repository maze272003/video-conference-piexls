package config

import (
	"os"
	"testing"
)

// The release-blocker test: TILEWORK_FAKE_SFU=1 must abort a production startup.
func TestFakeSFUProductionRefused(t *testing.T) {
	t.Setenv("TILEWORK_ENV", "production")
	t.Setenv("TILEWORK_FAKE_SFU", "1")
	t.Setenv("TILEWORK_ALLOWED_ORIGINS", "https://example.com")
	t.Setenv("TILEWORK_ADMIN_TOKEN", "x")
	t.Setenv("TILEWORK_PUBLIC_URL", "https://example.com")
	if _, err := Load(); err == nil {
		t.Fatal("production startup must refuse the fake SFU")
	} else if want := "test-only mode"; !contains(err.Error(), want) {
		t.Fatalf("unexpected error: %v", err)
	}
	// the same environment without the flag must construct fine
	t.Setenv("TILEWORK_FAKE_SFU", "0")
	t.Setenv("LIVEKIT_URL", "wss://lk.example.com")
	t.Setenv("LIVEKIT_API_KEY", "devkey-override")
	t.Setenv("LIVEKIT_API_SECRET", "0123456789abcdef0123456789abcdef")
	if _, err := Load(); err != nil {
		t.Fatalf("production without fake mode must start: %v", err)
	}
}

func contains(s, sub string) bool {
	return len(s) >= len(sub) && (s == sub || len(sub) == 0 || indexOf(s, sub) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

// Dev may enable it; an unset or "0" value never turns it on.
func TestFakeSFUDevToggle(t *testing.T) {
	t.Setenv("TILEWORK_ENV", "dev")
	t.Setenv("TILEWORK_FAKE_SFU", "1")
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if !c.FakeSFU {
		t.Fatal("dev accepts the fake SFU flag")
	}
	os.Unsetenv("TILEWORK_FAKE_SFU")
	c, err = Load()
	if err != nil {
		t.Fatal(err)
	}
	if c.FakeSFU {
		t.Fatal("the fake SFU must default to off")
	}
}
