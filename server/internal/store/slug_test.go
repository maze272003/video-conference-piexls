package store

import (
	"context"
	"testing"
)

func TestSlugify(t *testing.T) {
	cases := map[string]string{
		"Acme Corporation":     "acme-corporation",
		"  Engineering  Team ": "engineering-team",
		"R&D & Operations!":    "r-d-operations",
		"---weird---name---":   "weird-name",
		"123 start":            "123-start",
		"":                     "",
	}
	for in, want := range cases {
		if got := Slugify(in); got != want {
			t.Errorf("Slugify(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestValidSlug(t *testing.T) {
	valid := []string{"acme", "acme-corporation", "team-2", "a1"}
	for _, s := range valid {
		if !ValidSlug(s) {
			t.Errorf("%q must be valid", s)
		}
	}
	invalid := []string{"", "a", "-x", "x-", "Acme", "acme_corp", "acme corp", "api", "admin", "login",
		"organizations", "invite", "ws", "me", "metrics"}
	for _, s := range invalid {
		if ValidSlug(s) {
			t.Errorf("%q must be invalid", s)
		}
	}
}

func TestUniqueSlugAppendsNumbers(t *testing.T) {
	taken := map[string]bool{"acme": true, "acme-2": true}
	got, err := UniqueSlug(context.Background(), "acme", func(_ context.Context, slug string) (bool, error) { return taken[slug], nil })
	if err != nil || got != "acme-3" {
		t.Fatalf("UniqueSlug: %q %v", got, err)
	}
	if got, err := UniqueSlug(context.Background(), "free", func(_ context.Context, _ string) (bool, error) { return false, nil }); err != nil || got != "free" {
		t.Fatalf("free slug: %q %v", got, err)
	}
	// a reserved or malformed base is an error even when it would be "free" in the database
	if got, err := UniqueSlug(context.Background(), "api", func(_ context.Context, _ string) (bool, error) { return false, nil }); err != ErrInvalidSlug {
		t.Fatalf("reserved base: %q %v", got, err)
	}
}

// Purely numeric slugs are rejected: they would shadow the numeric entity IDs the routes
// also accept.
func TestValidSlugRejectsNumbersOnly(t *testing.T) {
	if ValidSlug("54321") {
		t.Fatal("a numeric-only slug must be invalid")
	}
	if !ValidSlug("team-2") {
		t.Fatal("digits inside a slug stay valid")
	}
}
