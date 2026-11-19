package authz

import "testing"

// The room-permission matrix: every combination the engine must resolve deterministically.
// Workspace admission is upstream; here wsRole is the proven workspace role.
func TestRoomAccessMatrix(t *testing.T) {
	cases := []struct {
		name         string
		wsRole       string
		mode         string
		areaUsers    []int64
		grants       map[int64]string
		grantRole    string
		wantEnter    bool
		wantModerate bool
		wantManage   bool
		wantRole     string
	}{
		{"not a member", "", "open", nil, nil, "", false, false, false, ""},
		{"ws admin anything", "admin", "admins", nil, nil, "", true, true, true, "admin"},
		{"member open", "member", "open", nil, nil, "", true, false, false, "member"},
		{"member members-mode", "member", "members", nil, nil, "", true, false, false, "member"},
		{"member admins-mode bare", "member", "admins", nil, nil, "", false, false, false, ""},
		{"member legacy list", "member", "list", []int64{7}, nil, "", true, false, false, "member"},
		{"member legacy office owner", "member", "office", []int64{7}, nil, "", true, true, true, "owner"},
		{"guest no grant", "guest", "open", nil, nil, "", false, false, false, ""},
		{"guest with member grant", "guest", "list", nil, nil, "member", true, false, false, "guest"},
		{"member moderator grant on admins room", "member", "admins", nil, nil, "moderator", true, true, false, "moderator"},
		{"member owner grant on admins room", "member", "admins", nil, nil, "owner", true, true, true, "owner"},
		{"member guest grant enters list room", "member", "list", nil, nil, "guest", true, false, false, "guest"},
		{"member grant via map", "member", "list", nil, map[int64]string{7: "moderator"}, "", true, true, false, "moderator"},
	}
	for _, c := range cases {
		p := RoomAccess(c.wsRole, c.mode, c.areaUsers, 7, c.grants, c.grantRole)
		if p.Enter != c.wantEnter || p.Moderate != c.wantModerate || p.Manage != c.wantManage || p.Role != c.wantRole {
			t.Errorf("%s: got %+v want enter=%v mod=%v manage=%v role=%q", c.name, p, c.wantEnter, c.wantModerate, c.wantManage, c.wantRole)
		}
	}
}

// Grant authority: nobody grants above themselves; no self-grants; moderators never mint
// moderators or owners.
func TestCanGrantRole(t *testing.T) {
	if CanGrantRole("moderator", "moderator", false) {
		t.Fatal("a moderator cannot appoint moderators")
	}
	if CanGrantRole("moderator", "owner", false) {
		t.Fatal("a moderator cannot appoint owners")
	}
	if !CanGrantRole("moderator", "member", false) {
		t.Fatal("a moderator may add members")
	}
	if CanGrantRole("moderator", "member", true) {
		t.Fatal("nobody self-grants")
	}
	if CanGrantRole("member", "member", false) {
		t.Fatal("a plain member grants nothing")
	}
	if !CanGrantRole("owner", "moderator", false) || !CanGrantRole("admin", "owner", false) {
		t.Fatal("owners and workspace admins keep authority")
	}
}

func TestCanModifyGrant(t *testing.T) {
	if CanModifyGrant("moderator", "owner") || CanModifyGrant("moderator", "moderator") {
		t.Fatal("a moderator touches only member/guest grants")
	}
	if !CanModifyGrant("moderator", "member") || !CanModifyGrant("owner", "moderator") || !CanModifyGrant("admin", "owner") {
		t.Fatal("expected authority")
	}
	if CanModifyGrant("", "member") {
		t.Fatal("no role, no authority")
	}
}
