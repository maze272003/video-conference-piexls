package authz

import (
	"context"
	"path/filepath"
	"testing"

	"tilework/internal/store"
)

func newAuthzStore(t *testing.T) *store.Store {
	t.Helper()
	s, err := store.Open(filepath.Join(t.TempDir(), "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func user(t *testing.T, s *store.Store, name string) int64 {
	t.Helper()
	res, err := s.DB.Exec(`INSERT INTO users(name,avatar_json,created_at) VALUES (?,'{}',strftime('%s','now'))`, name)
	if err != nil {
		t.Fatal(err)
	}
	id, _ := res.LastInsertId()
	return id
}

func setRole(t *testing.T, s *store.Store, orgID, userID, role string) {
	t.Helper()
	if _, err := s.DB.Exec(`UPDATE organization_members SET role=? WHERE org_id=? AND user_id=?`, role, orgID, userID); err != nil {
		t.Fatal(err)
	}
}

func TestPermissionMatrix(t *testing.T) {
	s := newAuthzStore(t)
	ctx := context.Background()
	owner := user(t, s, "Owner")
	org, err := s.CreateOrganization(ctx, "acme", "Acme", "", "", owner)
	if err != nil {
		t.Fatal(err)
	}
	admin := user(t, s, "Admin")
	member := user(t, s, "Member")
	guest := user(t, s, "Guest")
	for _, m := range []struct {
		id   int64
		role string
	}{{admin, "admin"}, {member, "member"}, {guest, "guest"}} {
		if _, err := s.DB.Exec(`INSERT INTO organization_members(org_id,user_id,role,joined_at) VALUES (?,?,?,strftime('%s','now'))`,
			org.ID, m.id, m.role); err != nil {
			t.Fatal(err)
		}
	}
	outsider := user(t, s, "Outsider")

	for _, tc := range []struct {
		role                         string
		userID                       int64
		settings, transfer, ws, room bool
	}{
		{"owner", owner, true, true, true, true},
		{"admin", admin, true, false, true, true},
		{"member", member, false, false, true, true},
		{"guest", guest, false, false, false, false},
	} {
		c, err := New(ctx, s, tc.userID, org.ID)
		if err != nil {
			t.Fatal(err)
		}
		if c.Can(PermOrgSettings) != tc.settings {
			t.Errorf("%s org.settings = %v", tc.role, c.Can(PermOrgSettings))
		}
		if c.Can(PermOrgTransfer) != tc.transfer {
			t.Errorf("%s org.transfer = %v", tc.role, c.Can(PermOrgTransfer))
		}
		if c.Can(PermWsEdit) != tc.ws {
			t.Errorf("%s ws.edit = %v", tc.role, c.Can(PermWsEdit))
		}
		if c.Can(PermRoomEdit) != tc.room {
			t.Errorf("%s room.edit = %v", tc.role, c.Can(PermRoomEdit))
		}
	}

	// a non-member resolves to nothing at all
	if _, err := New(ctx, s, outsider, org.ID); err == nil {
		t.Fatal("an outsider must not resolve an org context")
	}

	// suspended organizations refuse everything, even for the owner
	if _, err := s.DB.Exec(`UPDATE organizations SET status='suspended' WHERE id=?`, org.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := New(ctx, s, owner, org.ID); err == nil {
		t.Fatal("a suspended organization must refuse every context")
	}
}

func TestTeamScoping(t *testing.T) {
	s := newAuthzStore(t)
	ctx := context.Background()
	owner := user(t, s, "Owner")
	org, _ := s.CreateOrganization(ctx, "acme", "Acme", "", "", owner)
	member := user(t, s, "Member")
	if _, err := s.DB.Exec(`INSERT INTO organization_members(org_id,user_id,role,joined_at) VALUES (?,?, 'member', strftime('%s','now'))`, org.ID, member); err != nil {
		t.Fatal(err)
	}

	teamID, err := s.CreateTeam(ctx, org.ID, nil, "engineering", "Engineering", "", member)
	if err != nil {
		t.Fatal(err)
	}
	// the team creator became team owner
	c, err := New(ctx, s, member, org.ID)
	if err != nil {
		t.Fatal(err)
	}
	if role, err := c.TeamRole(ctx, teamID); err != nil || role != "owner" {
		t.Fatalf("team role: %q %v", role, err)
	}
	// org admins manage teams they are not in; plain members manage none
	if !CanManageTeam("admin", "") {
		t.Fatal("org admin manages every team")
	}
	if CanManageTeam("member", "") {
		t.Fatal("org member manages no team without a team role")
	}
	if !CanManageTeam("member", "admin") {
		t.Fatal("team admin manages their team")
	}

	// a team from another organization never resolves
	other, _ := s.CreateOrganization(ctx, "beta", "Beta", "", "", owner)
	otherTeam, _ := s.CreateTeam(ctx, other.ID, nil, "engineering", "Engineering", "", owner)
	if _, err := c.TeamRole(ctx, otherTeam); err == nil {
		t.Fatal("a team of another organization must not resolve inside Acme's context")
	}

	// the world role contract: admins administer, everyone else walks
	if EffectiveWorkspaceRole("owner", "") != "admin" || EffectiveWorkspaceRole("member", "admin") != "admin" ||
		EffectiveWorkspaceRole("member", "") != "member" {
		t.Fatal("effective workspace role mapping")
	}
	// guests are NOT members: the world denies them members-only areas
	if EffectiveWorkspaceRole("guest", "") != "guest" {
		t.Fatal("a guest must not escalate to workspace member")
	}
	// duplicate team slug within the same org is rejected
	if _, err := s.CreateTeam(ctx, org.ID, nil, "engineering", "Engineering 2", "", owner); err != store.ErrSlugTaken {
		t.Fatalf("duplicate team slug: %v", err)
	}
	// the same slug under a different org is fine
	gamma, _ := s.CreateOrganization(ctx, "gamma", "Gamma", "", "", owner)
	if _, err := s.CreateTeam(ctx, gamma.ID, nil, "engineering", "Engineering", "", owner); err != nil {
		t.Fatalf("same team slug in another org: %v", err)
	}
	// a department from another org cannot be attached
	deptRes, err := s.DB.Exec(`INSERT INTO departments(org_id,slug,name,created_at) VALUES (?,?,?,strftime('%s','now'))`, org.ID, "eng", "Eng Dept")
	if err != nil {
		t.Fatal(err)
	}
	deptID, _ := deptRes.LastInsertId()
	if _, err := s.CreateTeam(ctx, other.ID, &deptID, "other-dept", "Other", "", owner); err != store.ErrNotFound {
		t.Fatalf("cross-org department must be rejected: %v", err)
	}
}

// The world role merges both sources: legacy office promotions keep working, org guests stay
// restricted (ws.go regression guard for the phase-3 admin scenario).
func TestMergeWorkspaceRole(t *testing.T) {
	cases := []struct{ legacy, derived, want string }{
		{"admin", "member", "admin"}, // office promotion survives the org derivation
		{"member", "admin", "admin"}, // org/team roles grant admin
		{"member", "member", "member"},
		{"", "member", "member"},
		{"member", "guest", "guest"}, // an org guest is restricted even with a legacy office row // legacy office member keeps working
		{"guest", "member", "member"},
		{"guest", "guest", "guest"}, // org guests stay restricted
	}
	for _, c := range cases {
		if got := MergeWorkspaceRole(c.legacy, c.derived); got != c.want {
			t.Errorf("MergeWorkspaceRole(%q, %q) = %q, want %q", c.legacy, c.derived, got, c.want)
		}
	}
}
