package media

import (
	"context"
	"log/slog"
	"testing"
)

// Fake-SFU invariants: enabled without key material, deterministic pseudo-tokens that are
// provably not signed JWTs, no-op revoke/reconcile, and never an admin token.
func TestFakeSFU(t *testing.T) {
	c := NewFake(slog.Default())
	if !c.Enabled() {
		t.Fatal("fake mode must be enabled for smoke tests")
	}
	tok, err := c.Token(Grants{Room: "inst1.5.g3", Identity: "u42", Name: "Mia", CanPublish: true})
	if err != nil {
		t.Fatal(err)
	}
	decoded, err := decodeFake(tok)
	if err != nil {
		t.Fatalf("the token must be a marked fake: %v (tok=%q)", err, tok)
	}
	if decoded != "inst1.5.g3.u42" {
		t.Fatalf("deterministic room+identity token: %q", decoded)
	}
	c.Revoke("inst1.5.g3", "u42") // no-op, must not block or panic
	n, err := c.Reconcile(context.Background(), "inst1.", func(context.Context) (map[string]map[string]bool, error) { return nil, nil })
	if err != nil || n != 0 {
		t.Fatalf("reconcile no-op: %d %v", n, err)
	}
	if at, err := c.adminToken("x"); err == nil || at != "" {
		t.Fatal("fake mode never issues admin tokens")
	}
	if c.PublicURL() != "fakesfu://test" {
		t.Fatalf("fake public url: %q", c.PublicURL())
	}
}
