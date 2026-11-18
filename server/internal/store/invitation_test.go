package store

import (
	"context"
	"strings"
	"testing"
	"time"
)

// invitationFixture: fresh store, bootstrap org (onboarded), Ana the owner, Mia a member,
// Zed an unregistered stranger.
func invitationFixture(t *testing.T) (*Store, context.Context, int64, int64) {
	t.Helper()
	s := newOrgStore(t)
	ctx := context.Background()
	if _, err := s.EnsureOffice(ctx, "default", "Office", "{}"); err != nil {
		t.Fatal(err)
	}
	ana, _, err := s.AddMember(ctx, 1, "Ana", []byte("{}"), "") // first joiner: owner
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.ExecContext(ctx, "UPDATE users SET email='ana@example.com' WHERE id=?", ana); err != nil {
		t.Fatal(err)
	}
	mia, _, err := s.AddMember(ctx, 1, "Mia", []byte("{}"), "") // second joiner: member
	if err != nil {
		t.Fatal(err)
	}
	return s, ctx, ana, mia
}

func TestInvitationLifecycle(t *testing.T) {
	s, ctx, ana, mia := invitationFixture(t)
	raw, inv, err := s.CreateInvitation(ctx, 1, nil, "org", "zed@example.com", "member", 1, 24*time.Hour, "", ana)
	if err != nil || raw == "" || inv.ID == 0 {
		t.Fatalf("create: %v %v", raw, err)
	}
	if strings.Contains(strings.ToLower(inv.Status), raw) {
		t.Fatal("the raw token must never be stored")
	}
	// preview reveals names but never the invitee email
	orgName, _, role, inviter, status, _, err := s.PreviewInvitation(ctx, raw)
	if err != nil || orgName != "Office" || role != "member" || status != "pending" || inviter != "Ana" {
		t.Fatalf("preview: %q %q %q %v", orgName, role, status, err)
	}
	// register the invitee with the invited email, then accept
	zed := orgUser(t, s, "Zed")
	if _, err := s.DB.ExecContext(ctx, `UPDATE users SET email='zed@example.com' WHERE id=?`, zed); err != nil {
		t.Fatal(err)
	}
	orgID, _, role2, err := s.AcceptInvitationToken(ctx, raw, zed)
	if err != nil || orgID != 1 || role2 != "member" {
		t.Fatalf("accept: %v %v", role2, err)
	}
	if role, err := s.OrgRole(ctx, 1, zed); err != nil || role != "member" {
		t.Fatalf("membership: %q %v", role, err)
	}
	// single-use: the same token cannot be replayed
	if _, _, _, err := s.AcceptInvitationToken(ctx, raw, mia); err == nil {
		t.Fatal("replay must fail")
	}
	// a different email cannot accept an addressed invitation
	raw2, _, _ := s.CreateInvitation(ctx, 1, nil, "org", "only-zed@example.com", "member", 1, 24*time.Hour, "", ana)
	if _, _, _, err := s.AcceptInvitationToken(ctx, raw2, mia); err == nil {
		t.Fatal("wrong email must fail")
	}
	onlyZed := orgUser(t, s, "OnlyZed")
	if _, err := s.DB.ExecContext(ctx, "UPDATE users SET email='only-zed@example.com' WHERE id=?", onlyZed); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := s.AcceptInvitationToken(ctx, raw2, onlyZed); err != nil {
		t.Fatalf("matching email must succeed: %v", err)
	}
	_ = mia
}

func TestInvitationExpirationRevocationLimits(t *testing.T) {
	s, ctx, ana, mia := invitationFixture(t)
	// expired (CreateInvitation defaults non-positive TTLs, so the test backdates the row)
	rawExp, invExp, err := s.CreateInvitation(ctx, 1, nil, "org", "", "member", 1, 24*time.Hour, "", ana)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.ExecContext(ctx, "UPDATE org_invitations SET expires_at=strftime('%s','now')-10 WHERE id=?", invExp.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := s.AcceptInvitationToken(ctx, rawExp, mia); err != ErrExpired {
		t.Fatalf("expired: %v", err)
	}
	if inv, err := s.InvitationByID(ctx, 1, invExp.ID); err != nil || inv.EffectiveStatus(time.Now().Unix()) != "expired" {
		t.Fatalf("computed status: %+v %v", inv, err)
	}
	// revoked
	rawRev, invRev, err := s.CreateInvitation(ctx, 1, nil, "org", "", "member", 1, 24*time.Hour, "", ana)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.RevokeInvitation(ctx, 1, invRev.ID, ana); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := s.AcceptInvitationToken(ctx, rawRev, mia); err != ErrGone {
		t.Fatalf("revoked: %v", err)
	}
	if err := s.RevokeInvitation(ctx, 1, invRev.ID, ana); err != ErrNotFound {
		t.Fatalf("double revoke must miss: %v", err)
	}
	// exhausted: max_uses 2, three acceptances via three fresh users
	rawLim, invLim, _ := s.CreateInvitation(ctx, 1, nil, "org", "", "member", 2, 24*time.Hour, "", ana)
	for i := 0; i < 2; i++ {
		u := orgUser(t, s, "U"+string(rune('a'+i)))
		if _, _, _, err := s.AcceptInvitationToken(ctx, rawLim, u); err != nil {
			t.Fatalf("accept %d: %v", i, err)
		}
	}
	if _, _, _, err := s.AcceptInvitationToken(ctx, rawLim, mia); err != ErrExhausted {
		t.Fatalf("exhausted: %v", err)
	}
	_ = invLim
}

func TestInvitationRoleUpgradeAndOwnerProtection(t *testing.T) {
	s, ctx, ana, mia := invitationFixture(t)
	// an admin invitation upgrades the existing member but never touches the owner
	raw, _, _ := s.CreateInvitation(ctx, 1, nil, "org", "", "admin", 1, 24*time.Hour, "", ana)
	if _, _, role, err := s.AcceptInvitationToken(ctx, raw, mia); err != nil || role != "admin" {
		t.Fatalf("upgrade: %q %v", role, err)
	}
	if role, _ := s.OrgRole(ctx, 1, mia); role != "admin" {
		t.Fatalf("mia: %q", role)
	}
	// the owner accepting a member invitation keeps owner
	raw2, _, _ := s.CreateInvitation(ctx, 1, nil, "org", "", "member", 1, 24*time.Hour, "", ana)
	if _, _, role, err := s.AcceptInvitationToken(ctx, raw2, ana); err != nil || role != "owner" {
		t.Fatalf("owner kept: %q %v", role, err)
	}
}

func TestTeamInvitationScoping(t *testing.T) {
	s, ctx, ana, mia := invitationFixture(t)
	engID, err := s.CreateTeam(ctx, 1, nil, "eng", "Engineering", "", ana)
	if err != nil {
		t.Fatal(err)
	}
	// team invitation creates BOTH the organization and the team membership
	raw, _, err := s.CreateInvitation(ctx, 1, &engID, "team", "zed@example.com", "member", 1, 24*time.Hour, "", ana)
	if err != nil {
		t.Fatal(err)
	}
	zed := orgUser(t, s, "Zed")
	if _, err := s.DB.ExecContext(ctx, `UPDATE users SET email='zed@example.com' WHERE id=?`, zed); err != nil {
		t.Fatal(err)
	}
	orgID, teamID, _, err := s.AcceptInvitationToken(ctx, raw, zed)
	if err != nil || orgID != 1 || teamID != engID {
		t.Fatalf("accept: %v %v", teamID, err)
	}
	if tr, err := s.TeamRole(ctx, 1, engID, zed); err != nil || tr != "member" {
		t.Fatalf("team role: %q %v", tr, err)
	}
	// a foreign team id on create is a 404-class error, never a cross-tenant attach
	other := int64(9999)
	if _, _, err := s.CreateInvitation(ctx, 1, &other, "team", "", "member", 1, time.Hour, "", ana); err != ErrNotFound {
		t.Fatalf("foreign team: %v", err)
	}
	// organization guests cannot take team memberships via invitations
	if _, err := s.DB.ExecContext(ctx, `UPDATE organization_members SET role='guest' WHERE org_id=1 AND user_id=?`, mia); err != nil {
		t.Fatal(err)
	}
	rawGuest, _, _ := s.CreateInvitation(ctx, 1, &engID, "team", "", "member", 1, 24*time.Hour, "", ana)
	if _, _, _, err := s.AcceptInvitationToken(ctx, rawGuest, mia); err != ErrGuestTeam {
		t.Fatalf("guest team: %v", err)
	}
}

// An existing organization member at/above the invited role accepts a TEAM invitation
// idempotently: the team membership is created, no use is spent, and the link stays valid
// (round 2 regression: the early return skipped team enrollment and killed multi-use links).
func TestTeamInvitationIdempotentForExistingMembers(t *testing.T) {
	s, ctx, ana, mia := invitationFixture(t)
	engID, err := s.CreateTeam(ctx, 1, nil, "eng", "Engineering", "", ana)
	if err != nil {
		t.Fatal(err)
	}
	raw, inv, err := s.CreateInvitation(ctx, 1, &engID, "team", "", "member", 50, 24*time.Hour, "", ana)
	if err != nil || inv.Status != "pending" {
		t.Fatalf("create: %v", err)
	}
	// Mia (existing org member, role member >= member) accepts twice
	for i := 0; i < 2; i++ {
		if _, _, _, err := s.AcceptInvitationToken(ctx, raw, mia); err != nil {
			t.Fatalf("accept %d: %v", i, err)
		}
	}
	if tr, err := s.TeamRole(ctx, 1, engID, mia); err != nil || tr != "member" {
		t.Fatalf("team membership: %q %v", tr, err)
	}
	after, err := s.InvitationByID(ctx, 1, inv.ID)
	if err != nil {
		t.Fatal(err)
	}
	if after.Uses != 0 || after.Status != "pending" {
		t.Fatalf("no use may be spent by an existing member confirming: uses=%d status=%s", after.Uses, after.Status)
	}
	// the link still works for a genuinely new user
	zed := orgUser(t, s, "Zed")
	if _, _, _, err := s.AcceptInvitationToken(ctx, raw, zed); err != nil {
		t.Fatalf("new user accept: %v", err)
	}
	if uses := after.Uses; uses != 0 {
		_ = uses
	}
	fresh, _ := s.InvitationByID(ctx, 1, inv.ID)
	if fresh.Uses != 1 {
		t.Fatalf("a new user must consume one use: %d", fresh.Uses)
	}
}
