package store

import (
	"context"
	"testing"
	"time"
)

// A plain member of the organization can enter the teamless default office (access=team with
// no team is org-scoped by definition), but cannot enter a team-scoped workspace of a team
// they do not belong to.
func TestCanJoinWorkspaceMemberAccess(t *testing.T) {
	s := newOrgStore(t)
	ctx := context.Background()
	s.EnsureOffice(ctx, "default", "Office", "{}")
	// Mia joins the office as the second member: organization membership is mirrored
	_, _, err := s.AddMember(ctx, 1, "Ana", []byte("{}"), "") // first joiner: organization owner
	if err != nil {
		t.Fatal(err)
	}
	uid, _, err := s.AddMember(ctx, 1, "Mia", []byte("{}"), "") // second joiner: plain member
	if err != nil {
		t.Fatal(err)
	}
	ok, err := s.CanJoinWorkspace(ctx, 1, 1, uid)
	if err != nil || !ok {
		t.Fatalf("org member must enter the teamless default office: %v %v", ok, err)
	}
	if _, err := s.CreateTeam(ctx, 1, nil, "eng", "Engineering", "", 1); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	if _, err := s.DB.ExecContext(ctx, `INSERT INTO offices(org_id,team_id,slug,name,map_json,created_at,ws_slug,access) VALUES (1,1,'eng-office','Eng Office','{}',?,'eng-office','team')`, now); err != nil {
		t.Fatal(err)
	}
	var engID int64
	if err := s.DB.QueryRowContext(ctx, `SELECT id FROM offices WHERE ws_slug='eng-office'`).Scan(&engID); err != nil {
		t.Fatal(err)
	}
	if ok, err := s.CanJoinWorkspace(ctx, 1, engID, uid); err != nil || ok {
		t.Fatalf("a non-team member must not enter a team workspace: %v %v", ok, err)
	}
}
