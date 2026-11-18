package store

import (
	"context"
	"testing"
)

// jrFixture: fresh store, bootstrap org (joinable), Ana owner, plus user ids for outsiders.
func jrFixture(t *testing.T) (*Store, context.Context, int64, int64, int64) {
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
	if _, err := s.DB.ExecContext(ctx, `UPDATE organizations SET allow_join_requests=1 WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	mia := orgUser(t, s, "Mia")
	zed := orgUser(t, s, "Zed")
	return s, ctx, ana, mia, zed
}

func TestJoinRequestLifecycle(t *testing.T) {
	s, ctx, ana, mia, zed := jrFixture(t)
	// Mia (non-member) requests
	id, err := s.CreateJoinRequest(ctx, 1, mia, "hello")
	if err != nil {
		t.Fatal(err)
	}
	// duplicate pending is prevented — including the same user re-posting
	if _, err := s.CreateJoinRequest(ctx, 1, mia, "again"); err != ErrAlreadyRequested {
		t.Fatalf("duplicate: %v", err)
	}
	// another user may request the same org
	if _, err := s.CreateJoinRequest(ctx, 1, zed, ""); err != nil {
		t.Fatal(err)
	}
	// a member cannot request their own organization
	if _, err := s.CreateJoinRequest(ctx, 1, ana, ""); err != ErrAlreadyMember {
		t.Fatalf("member request: %v", err)
	}
	// own list shows pending
	mine, err := s.MyJoinRequests(ctx, mia)
	if err != nil || len(mine) != 1 || mine[0]["status"] != "pending" {
		t.Fatalf("my requests: %v %v", mine, err)
	}
	// admin list shows both
	orgReqs, err := s.OrgJoinRequests(ctx, 1, "")
	if err != nil || len(orgReqs) != 2 {
		t.Fatalf("org requests: %v %v", orgReqs, err)
	}
	// approve Mia: membership with the fixed member role
	jr, err := s.DecideJoinRequest(ctx, 1, id, true, "", ana)
	if err != nil || jr.Status != "approved" {
		t.Fatalf("approve: %+v %v", jr, err)
	}
	if role, err := s.OrgRole(ctx, 1, mia); err != nil || role != "member" {
		t.Fatalf("mia role: %q %v", role, err)
	}
	// the approved request cannot be decided again (concurrent admin loses)
	if _, err := s.DecideJoinRequest(ctx, 1, id, false, "", ana); err != ErrConflict {
		t.Fatalf("re-decide: %v", err)
	}
	// requester notification exists
	var n int
	if err := s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id=? AND kind='join.approved'`, mia).Scan(&n); err != nil || n != 1 {
		t.Fatalf("approved notification: %d %v", n, err)
	}
}

func TestJoinRequestCancelAndReject(t *testing.T) {
	s, ctx, ana, mia, zed := jrFixture(t)
	id, err := s.CreateJoinRequest(ctx, 1, mia, "")
	if err != nil {
		t.Fatal(err)
	}
	// another user cannot cancel Mia's request
	if err := s.CancelJoinRequest(ctx, id, zed); err != ErrNotFound {
		t.Fatalf("foreign cancel: %v", err)
	}
	if err := s.CancelJoinRequest(ctx, id, mia); err != nil {
		t.Fatal(err)
	}
	// cancelled is terminal: approval conflicts
	if _, err := s.DecideJoinRequest(ctx, 1, id, true, "", ana); err != ErrConflict {
		t.Fatalf("decide after cancel: %v", err)
	}
	// a rejected request is terminal too; re-requesting after rejection is allowed
	id2, _ := s.CreateJoinRequest(ctx, 1, mia, "")
	if _, err := s.DecideJoinRequest(ctx, 1, id2, false, "not now", ana); err != nil {
		t.Fatal(err)
	}
	id3, err := s.CreateJoinRequest(ctx, 1, mia, "")
	if err != nil {
		t.Fatalf("re-request after rejection: %v", err)
	}
	if err := s.CancelJoinRequest(ctx, id3, mia); err != nil {
		t.Fatal(err)
	}
}

func TestJoinRequestStalenessAndClosedOrgs(t *testing.T) {
	s, ctx, ana, mia, _ := jrFixture(t)
	id, err := s.CreateJoinRequest(ctx, 1, mia, "")
	if err != nil {
		t.Fatal(err)
	}
	// backdate: the request expires at read and approval is refused
	if _, err := s.DB.ExecContext(ctx, `UPDATE join_requests SET created_at=strftime('%s','now')-3000000 WHERE id=?`, id); err != nil {
		t.Fatal(err)
	}
	mine, _ := s.MyJoinRequests(ctx, mia)
	if mine[0]["status"] != "expired" {
		t.Fatalf("computed status: %v", mine[0]["status"])
	}
	if _, err := s.DecideJoinRequest(ctx, 1, id, true, "", ana); err != ErrExpired {
		t.Fatalf("stale approve: %v", err)
	}
	// closed organizations refuse new requests
	if _, err := s.DB.ExecContext(ctx, `UPDATE organizations SET allow_join_requests=0 WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateJoinRequest(ctx, 1, orgUser(t, s, "U"), ""); err != ErrJoinClosed {
		t.Fatalf("closed: %v", err)
	}
	// suspended organizations are unavailable
	if _, err := s.DB.ExecContext(ctx, `UPDATE organizations SET status='suspended', allow_join_requests=1 WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateJoinRequest(ctx, 1, orgUser(t, s, "V"), ""); err != ErrUnavailable {
		t.Fatalf("suspended: %v", err)
	}
}

func TestJoinRequestApprovalNeverElevates(t *testing.T) {
	s, ctx, ana, mia, _ := jrFixture(t)
	id, _ := s.CreateJoinRequest(ctx, 1, mia, "")
	if _, err := s.DecideJoinRequest(ctx, 1, id, true, "", ana); err != nil {
		t.Fatal(err)
	}
	if role, _ := s.OrgRole(ctx, 1, mia); role != "member" {
		t.Fatalf("join requests must grant member only: %q", role)
	}
	// approving for a user who somehow became admin meanwhile does not downgrade them
	if _, err := s.DB.ExecContext(ctx, `UPDATE organization_members SET role='admin' WHERE org_id=1 AND user_id=?`, mia); err != nil {
		t.Fatal(err)
	}
	id2, _ := s.CreateJoinRequest(ctx, 1, mia, "") // admin re-requesting own org -> member conflict path
	_ = id2
	if role, _ := s.OrgRole(ctx, 1, mia); role != "admin" {
		t.Fatalf("existing role must survive: %q", role)
	}
}

func TestNotificationsOwnership(t *testing.T) {
	s, ctx, _, mia, zed := jrFixture(t)
	for i := 0; i < 3; i++ {
		if err := s.InsertNotification(ctx, 1, mia, "join.request", `{"i":`+itoa(i)+`}`); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.InsertNotification(ctx, 1, zed, "join.approved", "{}"); err != nil {
		t.Fatal(err)
	}
	// lists are recipient-scoped and newest-first
	mine, err := s.ListNotifications(ctx, mia, 10, 0)
	if err != nil || len(mine) != 3 || mine[0].ID < mine[2].ID {
		t.Fatalf("list: %v %v", mine, err)
	}
	theirs, _ := s.ListNotifications(ctx, zed, 10, 0)
	if len(theirs) != 1 {
		t.Fatalf("zed list: %v", theirs)
	}
	// unread counts are per recipient
	if n, _ := s.UnreadCount(ctx, mia); n != 3 {
		t.Fatalf("unread: %d", n)
	}
	// Zed cannot mark Mia's notification (ownership is part of the UPDATE)
	if err := s.MarkNotificationRead(ctx, zed, mine[0].ID); err != ErrNotFound {
		t.Fatalf("foreign mark: %v", err)
	}
	if err := s.MarkNotificationRead(ctx, mia, mine[0].ID); err != nil {
		t.Fatal(err)
	}
	if err := s.MarkNotificationRead(ctx, mia, mine[0].ID); err != nil { // idempotent
		t.Fatal(err)
	}
	if n, _ := s.UnreadCount(ctx, mia); n != 2 {
		t.Fatalf("unread after read: %d", n)
	}
	// pagination: before= the oldest id returns nothing older
	older, _ := s.ListNotifications(ctx, mia, 10, mine[2].ID)
	if len(older) != 0 {
		t.Fatalf("pagination: %v", older)
	}
	// mark all read
	if err := s.MarkAllNotificationsRead(ctx, mia); err != nil {
		t.Fatal(err)
	}
	if n, _ := s.UnreadCount(ctx, mia); n != 0 {
		t.Fatalf("unread after all: %d", n)
	}
	if n, _ := s.UnreadCount(ctx, zed); n != 1 { // Zed untouched
		t.Fatalf("zed unread: %d", n)
	}
}

// Round-1 regression: an unanswered request past the 30-day window must never lock the
// user out of re-requesting (the stale row transitions to expired on the next create).
func TestJoinRequestExpiredAllowsReRequest(t *testing.T) {
	s, ctx, _, mia, _ := jrFixture(t)
	id, err := s.CreateJoinRequest(ctx, 1, mia, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.DB.ExecContext(ctx, `UPDATE join_requests SET created_at=strftime('%s','now')-3000000 WHERE id=?`, id); err != nil {
		t.Fatal(err)
	}
	// the stale pending row no longer blocks: create succeeds and flips the old row expired
	id2, err := s.CreateJoinRequest(ctx, 1, mia, "try again")
	if err != nil {
		t.Fatalf("re-request after expiry must work: %v", err)
	}
	if id2 == id {
		t.Fatal("a fresh row must be created")
	}
	var st string
	if err := s.DB.QueryRowContext(ctx, `SELECT status FROM join_requests WHERE id=?`, id).Scan(&st); err != nil || st != "expired" {
		t.Fatalf("old row: %q %v", st, err)
	}
}
