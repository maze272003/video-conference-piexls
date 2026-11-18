package store

import (
	"context"
	"errors"
	"regexp"
	"strings"
)

// Human-readable slugs: lowercase words separated by hyphens. They are route identifiers
// only — never authorization inputs; every route resolves the resource and checks access
// through database relationships.

var slugRe = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
var allDigits = regexp.MustCompile(`^[0-9]+$`)

// ReservedSlugs collide with server routes or reserved product words; they cannot be used
// as organization slugs (the only globally-scoped slug level).
var ReservedSlugs = map[string]bool{
	"api": true, "invite": true, "join": true, "organizations": true, "teams": true,
	"workspaces": true, "rooms": true, "admin": true, "ws": true, "assets": true,
	"auth": true, "login": true, "register": true, "logout": true, "me": true,
	"healthz": true, "readyz": true, "metrics": true, "static": true, "dev": true,
	"site": true, "docs": true, "default": true,
}

// ErrSlugTaken reports a slug conflict within its scope.
var ErrSlugTaken = errors.New("slug already in use")

// ErrUnavailable reports a suspended or archived organization.
var ErrUnavailable = errors.New("organization unavailable")

// ErrInvalidName reports an empty or over-long display name.
var ErrInvalidName = errors.New("invalid name: use 2 to 60 characters")

// ErrInvalidSlug reports a slug that fails the format or reserved-word rules.
var ErrInvalidSlug = errors.New("invalid slug: use 2-63 lowercase letters, digits and hyphens; it cannot be a reserved word")

// ValidSlug checks the format and reserved words. Purely numeric slugs are rejected: they
// would be ambiguous with the numeric entity IDs the API also accepts.
func ValidSlug(s string) bool {
	if len(s) < 2 || len(s) > 63 || ReservedSlugs[s] || !slugRe.MatchString(s) {
		return false
	}
	return !allDigits.MatchString(s)
}

// Slugify turns a display name into a slug candidate: lowercase, non-alphanumeric runs
// collapse to one hyphen, trimmed. The result may still be taken or reserved.
func Slugify(name string) string {
	var b strings.Builder
	lastHyphen := true
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			lastHyphen = false
		default:
			if !lastHyphen {
				b.WriteByte('-')
				lastHyphen = true
			}
		}
	}
	s := strings.Trim(b.String(), "-")
	if len(s) > 63 {
		s = strings.Trim(s[:63], "-")
	}
	return s
}

// UniqueSlug appends -2, -3, … until the exists callback reports a free slug. The base (and
// every candidate) must pass ValidSlug: reserved words and format violations are errors, never
// returned as if they were free.
func UniqueSlug(ctx context.Context, base string, exists func(ctx context.Context, slug string) (bool, error)) (string, error) {
	base = strings.Trim(Slugify(base), "-")
	if !ValidSlug(base) {
		return "", ErrInvalidSlug
	}
	slug := base
	for i := 2; ; i++ {
		taken, err := exists(ctx, slug)
		if err != nil {
			return "", err
		}
		if !taken {
			return slug, nil
		}
		if i > 100 {
			return "", ErrSlugTaken
		}
		slug = base + "-" + itoa(i)
		if !ValidSlug(slug) {
			return "", ErrInvalidSlug
		}
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [8]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}
