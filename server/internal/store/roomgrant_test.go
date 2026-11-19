package store

import (
	"context"
	"testing"

	"tilework/internal/gamemap"
)

// rgFixture: fresh store, bootstrap org, Ana owner, Mia member, a workspace with a room
// area (mode "list"), and a plain users row for outsiders.
func rgFixture(t *testing.T) (*Store, context.Context, int64, int64, int64, int64, int64) {
	t.Helper()
	s := newOrgStore(t)
	ctx := context.Background()
	if _, err := s.EnsureOffice(ctx, "default", "Office", "{}"); err != nil {
		t.Fatal(err)
	}
	ana, _, err := s.AddMember(ctx, 1, "Ana", []byte("{}"), "")
	if err != nil {
		t.Fatal(err)
	}
	mia, _, err := s.AddMember(ctx, 1, "Mia", []byte("{}"), "")
	if err != nil {
		t.Fatal(err)
	}
	ws, err := s.CreateWorkspace(ctx, 1, nil, "office", "Office", "", "org", ana)
	if err != nil {
		t.Fatal(err)
	}
	// a list-mode room area inside the workspace map
	m, err := workspaceMap(ws)
	if err != nil {
		t.Fatal(err)
	}
	m.Areas = append(m.Areas, gamemap.Area{ID: "war-room", Name: "War Room", Kind: gamemap.KindRoom, X: 2, Y: 2, W: 4, H: 3, Access: gamemap.Access{Mode: gamemap.AccessList}})
	if _, err := saveOfficeMap(ctx, s, 1, ws.ID, m); err != nil {
		t.Fatal(err)
	}
	zed, _, err := s.AddMember(ctx, 1, "Zed", []byte("{}"), "") // third joiner: member
	if err != nil {
		t.Fatal(err)
	}
	// an actual outsider for the negative test
	out := orgUser(t, s, "Outsider")
	return s, ctx, ana, mia, ws.ID, zed, out
}

func TestRoomGrantLifecycleAndGuards(t *testing.T) {
	s, ctx, ana, mia, wsID, zed, out := rgFixture(t)
	// add Mia as moderator
	if err := s.AddRoomGrant(ctx, 1, wsID, "war-room", mia, "moderator", ana); err != nil {
		t.Fatal(err)
	}
	// duplicate is rejected — including the unique-index race mapping
	if err := s.AddRoomGrant(ctx, 1, wsID, "war-room", mia, "member", ana); err != ErrAlreadyMember {
		t.Fatalf("duplicate: %v", err)
	}
	// a non-room area id is refused
	if err := s.AddRoomGrant(ctx, 1, wsID, "nope", mia, "member", ana); err != ErrNoRoom {
		t.Fatalf("non-room: %v", err)
	}
	// a foreign office is a 404
	if err := s.AddRoomGrant(ctx, 99, wsID, "war-room", mia, "member", ana); err != ErrNotFound {
		t.Fatalf("foreign office: %v", err)
	}
	// an outsider (no org membership) cannot be granted
	if err := s.AddRoomGrant(ctx, 1, wsID, "war-room", out, "member", ana); err != ErrNotFound {
		t.Fatalf("outsider: %v", err)
	}
	// grant + map_rev propagation: the bump is what live worlds reload on
	revBefore := mapRev(t, s, wsID)
	if err := s.AddRoomGrant(ctx, 1, wsID, "war-room", zed, "guest", ana); err != nil {
		t.Fatal(err)
	}
	if mapRev(t, s, wsID) <= revBefore {
		t.Fatal("grant mutations must bump map_rev")
	}
	// last-owner protection: making Mia the only owner then demoting her is refused
	if err := s.SetRoomGrantRole(ctx, 1, wsID, "war-room", mia, "owner", ana); err != nil {
		t.Fatal(err)
	}
	if err := s.SetRoomGrantRole(ctx, 1, wsID, "war-room", mia, "member", ana); err != ErrLastOwner {
		t.Fatalf("last owner demote: %v", err)
	}
	if err := s.RemoveRoomGrant(ctx, 1, wsID, "war-room", mia, ana); err != ErrLastOwner {
		t.Fatalf("last owner remove: %v", err)
	}
	// with a second owner, removal works and audits (Zed upgrades from guest to owner)
	if err := s.SetRoomGrantRole(ctx, 1, wsID, "war-room", zed, "owner", ana); err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveRoomGrant(ctx, 1, wsID, "war-room", mia, ana); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_log WHERE action IN ('room.member.add','room.member.remove','room.member.role') AND org_id=1`).Scan(&n); err != nil || n < 4 {
		t.Fatalf("room audit rows: %d %v", n, err)
	}
}

func TestRoomGrantUsers(t *testing.T) {
	s, ctx, ana, mia, wsID, zed, _ := rgFixture(t)
	if err := s.AddRoomGrant(ctx, 1, wsID, "war-room", mia, "moderator", ana); err != nil {
		t.Fatal(err)
	}
	if err := s.AddRoomGrant(ctx, 1, wsID, "war-room", zed, "guest", ana); err != nil {
		t.Fatal(err)
	}
	g, err := s.RoomGrantUsers(ctx, wsID, "war-room")
	if err != nil || g[mia] != "moderator" || g[zed] != "guest" || len(g) != 2 {
		t.Fatalf("grants: %v %v", g, err)
	}
}

func mapRev(t *testing.T, s *Store, officeID int64) int64 {
	t.Helper()
	var rev int64
	if err := s.DB.QueryRow(`SELECT COALESCE(map_rev,0) FROM offices WHERE id=?`, officeID).Scan(&rev); err != nil {
		t.Fatal(err)
	}
	return rev
}

// Round-1/2 regression: mutation paths prove tenancy, guests never take moderation, and
// legacy office holders count toward the last-owner guard.
func TestRoomGrantTenantAndGuestGuards(t *testing.T) {
	s, ctx, ana, mia, wsID, zed, _ := rgFixture(t)
	// a second organization with its own office: cross-tenant mutations must 404
	res, err := s.DB.ExecContext(ctx, "INSERT INTO organizations(slug,name,status,created_at) VALUES ('other','Other','active',strftime('%s','now'))")
	if err != nil {
		t.Fatal(err)
	}
	org2, _ := res.LastInsertId()
	ws2, err := s.CreateWorkspace(ctx, org2, nil, "other-office", "Other Office", "", "org", ana)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.AddRoomGrant(ctx, 1, wsID, "war-room", mia, "owner", ana); err != nil {
		t.Fatal(err)
	}
	if err := s.SetRoomGrantRole(ctx, 1, ws2.ID, "war-room", mia, "member", ana); err != ErrNotFound {
		t.Fatalf("foreign office role change: %v", err)
	}
	if err := s.RemoveRoomGrant(ctx, 1, ws2.ID, "war-room", mia, ana); err != ErrNotFound {
		t.Fatalf("foreign office removal: %v", err)
	}
	// an organization guest cannot be promoted to moderator/owner
	if _, err := s.DB.ExecContext(ctx, "UPDATE organization_members SET role='guest' WHERE org_id=1 AND user_id=?", zed); err != nil {
		t.Fatal(err)
	}
	if err := s.AddRoomGrant(ctx, 1, wsID, "war-room", zed, "guest", ana); err != nil {
		t.Fatal(err)
	}
	if err := s.SetRoomGrantRole(ctx, 1, wsID, "war-room", zed, "moderator", ana); err != ErrInvalidRole {
		t.Fatalf("guest promotion: %v", err)
	}
	// legacy office holders count toward the last-owner guard: with Ana assigned in the
	// map, the only grant owner (Mia) can be removed
	w, err := s.WorkspaceByID(ctx, 1, wsID)
	if err != nil {
		t.Fatal(err)
	}
	m, err := workspaceMap(w)
	if err != nil {
		t.Fatal(err)
	}
	for i := range m.Areas {
		if m.Areas[i].ID == "war-room" {
			m.Areas[i].Access = gamemap.Access{Mode: gamemap.AccessOffice, Users: []int64{ana}}
		}
	}
	if _, err := saveOfficeMap(ctx, s, 1, wsID, m); err != nil {
		t.Fatal(err)
	}
	if err := s.RemoveRoomGrant(ctx, 1, wsID, "war-room", mia, ana); err != nil {
		t.Fatalf("legacy owner must satisfy the last-owner guard: %v", err)
	}
}
