package media

// Fake-SFU mode: a deterministic, credentials-free stand-in for CI smoke tests. It never
// signs a real LiveKit JWT, never contacts a server, and no-ops participant operations.
// Dev/test-only: config.Load refuses to construct a production config with
// TILEWORK_FAKE_SFU=1 (fail-closed). Authorization is untouched — the world's admission
// and Phase-6 room checks run identically; only transport plumbing is faked.

import (
	"encoding/base64"
	"errors"
	"log/slog"
)

// NewFake builds a Client in fake mode. Enabled() reports true so the world issues
// conversation joins; tokens are self-describing fakes that LiveKit would reject.
func NewFake(log *slog.Logger) *Client {
	return &Client{fake: true, log: log}
}

// fakeToken returns a deterministic, clearly-marked pseudo-token. It is not a JWT and
// cannot authenticate against a real SFU.
func fakeToken(room, identity string) string {
	return b64([]byte("fakesfu." + room + "." + identity))
}

// decodeFake proves a token is a fake (used by tests), never a signed JWT.
func decodeFake(tok string) (string, error) {
	b, err := base64.RawURLEncoding.DecodeString(tok)
	if err != nil {
		return "", err
	}
	s := string(b)
	if len(s) < 8 || s[:8] != "fakesfu." {
		return "", errors.New("not a fake token")
	}
	return s[8:], nil
}

var errFakeAdmin = errors.New("fake sfu never issues admin tokens")

// fakeEnabled: enabled without any key material.
func fakeEnabled() bool { return true }

// fakeRevoke is a deterministic no-op.
func fakeRevoke() {}
