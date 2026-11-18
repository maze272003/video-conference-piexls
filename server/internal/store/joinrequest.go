package store

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"time"
)

// Organization join requests. A request is created by an authenticated NON-member and
// decided by organization owners/admins. "expired" is computed at read time (pending older
// than 30 days); the status column only carries explicit transitions.

// JoinRequestTTL is how long a pending request stays decidable.
const JoinRequestTTL = 30 * 24 * time.Hour

var (
	// ErrJoinClosed reports an organization that does not accept join requests.
	ErrJoinClosed = errors.New("this organization does not accept join requests")
	// ErrAlreadyRequested reports a pending request that already exists.
	ErrAlreadyRequested = errors.New("you already have a pending request for this organization")
)

type JoinRequest struct {
	ID            int64
	OrgID         int64
	TeamID        int64
	UserID        int64
	RequestedRole string
	Message       string
	Status        string // pending | approved | rejected | cancelled (expired computed)
	ReviewedBy    int64
	ReviewedAt    int64
	ReviewMessage string
	CreatedAt     int64
}

// EffectiveStatus adds the computed expired state to the stored one.
func (j *JoinRequest) EffectiveStatus(now int64) string {
	if j.Status == "pending" && j.CreatedAt <= now-int64(JoinRequestTTL.Seconds()) {
		return "expired"
	}
	return j.Status
}

// Stale reports whether a pending request is past its decision window.
func (j *JoinRequest) Stale(now int64) bool {
	return j.Status == "pending" && j.CreatedAt <= now-int64(JoinRequestTTL.Seconds())
}

const jrColumns = `id, org_id, COALESCE(team_id,0), user_id, requested_role, message, status, COALESCE(reviewed_by,0), COALESCE(reviewed_at,0), review_message, created_at`

func scanJoinRequest(row interface{ Scan(...any) error }) (*JoinRequest, error) {
	j := &JoinRequest{}
	err := row.Scan(&j.ID, &j.OrgID, &j.TeamID, &j.UserID, &j.RequestedRole, &j.Message, &j.Status,
		&j.ReviewedBy, &j.ReviewedAt, &j.ReviewMessage, &j.CreatedAt)
	if err != nil {
		return nil, err
	}
	return j, nil
}

// CreateJoinRequest files one membership request. The caller resolves and permission-checks
// the organization; this transaction proves the user is not a member, that the organization
// accepts requests, and that no pending request exists (the partial unique index also wins
// concurrent creations).
func (s *Store) CreateJoinRequest(ctx context.Context, orgID, userID int64, message string) (int64, error) {
	message = strings.TrimSpace(message)
	if len([]rune(message)) > 300 {
		return 0, ErrInvalidName
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var allows int
	var status string
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(allow_join_requests,0), status FROM organizations WHERE id=?`, orgID).Scan(&allows, &status); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		return 0, err
	}
	if status != "active" {
		return 0, ErrUnavailable
	}
	if allows != 1 {
		return 0, ErrJoinClosed
	}
	var one int
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM organization_members WHERE org_id=? AND user_id=?`, orgID, userID).Scan(&one); err == nil {
		return 0, ErrAlreadyMember
	} else if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	// stale pending rows transition to expired first: an unanswered request must never
	// lock the user out of re-requesting
	if _, err := tx.ExecContext(ctx, `UPDATE join_requests SET status='expired' WHERE org_id=? AND user_id=? AND status='pending' AND created_at<=?`,
		orgID, userID, time.Now().Unix()-int64(JoinRequestTTL.Seconds())); err != nil {
		return 0, err
	}
	if err := tx.QueryRowContext(ctx, `SELECT 1 FROM join_requests WHERE org_id=? AND user_id=? AND status='pending'`, orgID, userID).Scan(&one); err == nil {
		return 0, ErrAlreadyRequested
	} else if !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	res, err := tx.ExecContext(ctx, `INSERT INTO join_requests(org_id,team_id,user_id,requested_role,message,status,created_at) VALUES (?,NULL,?,?,?,'pending',?)`,
		orgID, userID, "member", message, time.Now().Unix())
	if err != nil {
		if strings.Contains(err.Error(), "join_requests_pending") || strings.Contains(err.Error(), "join_requests.org_id") {
			return 0, ErrAlreadyRequested // a concurrent create won the partial unique index
		}
		return 0, err
	}
	id, _ := res.LastInsertId()
	// audit + notification to the organization's owners/admins inside the same transaction
	if _, err := tx.ExecContext(ctx, `INSERT INTO audit_log(org_id,office_id,actor_id,action,target_id,target_name,detail,created_at) VALUES (?,NULL,?,'join.request',?,'','user=' || ?,?)`,
		orgID, userID, id, userID, time.Now().Unix()); err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO notifications(org_id,user_id,kind,payload,created_at)
SELECT ?, om.user_id, 'join.request', ?, ? FROM organization_members om WHERE om.org_id=? AND om.role IN ('owner','admin')`,
		orgID, `{"entity":"join_request","id":`+strconv.FormatInt(id, 10)+`,"userId":`+strconv.FormatInt(userID, 10)+`}`, time.Now().Unix(), orgID); err != nil {
		return 0, err
	}
	return id, tx.Commit()
}

// MyJoinRequests lists the user's own requests with organization names, newest first.
func (s *Store) MyJoinRequests(ctx context.Context, userID int64) ([]map[string]any, error) {
	rows, err := s.DB.QueryContext(ctx, `
SELECT j.id, j.org_id, o.slug, o.name, j.status, j.message, j.created_at, COALESCE(j.reviewed_at,0), COALESCE(j.review_message,'')
FROM join_requests j JOIN organizations o ON o.id = j.org_id
WHERE j.user_id = ? ORDER BY j.id DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := time.Now().Unix()
	out := []map[string]any{}
	for rows.Next() {
		var id, orgID, createdAt, reviewedAt int64
		var slug, name, status, message, reviewMessage string
		if err := rows.Scan(&id, &orgID, &slug, &name, &status, &message, &createdAt, &reviewedAt, &reviewMessage); err != nil {
			return nil, err
		}
		j := &JoinRequest{Status: status, CreatedAt: createdAt, Message: message, ReviewMessage: reviewMessage}
		out = append(out, map[string]any{"id": id, "orgId": orgID, "orgSlug": slug, "orgName": name,
			"status": j.EffectiveStatus(now), "message": message, "createdAt": createdAt, "reviewedAt": reviewedAt, "reviewMessage": reviewMessage})
	}
	return out, rows.Err()
}

// CancelJoinRequest lets the requester drop their own pending request (terminal state).
func (s *Store) CancelJoinRequest(ctx context.Context, id, userID int64) error {
	res, err := s.DB.ExecContext(ctx, `UPDATE join_requests SET status='cancelled' WHERE id=? AND user_id=? AND status='pending'`, id, userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound // missing, someone else's, or no longer pending
	}
	return nil
}

// OrgJoinRequests lists an organization's requests (admin view) with requester details.
func (s *Store) OrgJoinRequests(ctx context.Context, orgID int64, status string) ([]map[string]any, error) {
	q := `
SELECT j.id, j.user_id, COALESCE(u.name,''), COALESCE(u.email,''), j.status, j.message, j.created_at, COALESCE(j.reviewed_at,0), COALESCE(j.review_message,'')
FROM join_requests j LEFT JOIN users u ON u.id = j.user_id
WHERE j.org_id = ?`
	args := []any{orgID}
	switch status {
	case "pending":
		q += ` AND j.status='pending' AND j.created_at>?`
		args = append(args, time.Now().Unix()-int64(JoinRequestTTL.Seconds()))
	case "expired":
		q += ` AND j.status IN ('pending','expired') AND j.created_at<=?`
		args = append(args, time.Now().Unix()-int64(JoinRequestTTL.Seconds()))
	case "", "all":
	default:
		q += ` AND j.status=?`
		args = append(args, status)
	}
	q += ` ORDER BY j.id DESC LIMIT 200`
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	now := time.Now().Unix()
	out := []map[string]any{}
	for rows.Next() {
		var id, uid, createdAt, reviewedAt int64
		var name, email, st, message, reviewMessage string
		if err := rows.Scan(&id, &uid, &name, &email, &st, &message, &createdAt, &reviewedAt, &reviewMessage); err != nil {
			return nil, err
		}
		j := &JoinRequest{Status: st, CreatedAt: createdAt}
		out = append(out, map[string]any{"id": id, "userId": uid, "name": name, "email": email,
			"status": j.EffectiveStatus(now), "message": message, "createdAt": createdAt, "reviewedAt": reviewedAt, "reviewMessage": reviewMessage})
	}
	return out, rows.Err()
}

// DecideJoinRequest approves or rejects one request in a single transaction: pending and
// not stale, requester proven non-member (or already member -> approve without inserting),
// membership inserted with the fixed default role, status flipped by a guarded UPDATE (the
// loser of a concurrent decision sees ErrConflict), audit + requester notification written
// in-transaction.
func (s *Store) DecideJoinRequest(ctx context.Context, orgID, id int64, approve bool, reviewMessage string, by int64) (*JoinRequest, error) {
	reviewMessage = strings.TrimSpace(reviewMessage)
	if len([]rune(reviewMessage)) > 300 {
		return nil, ErrInvalidName
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	now := time.Now().Unix()
	j, err := scanJoinRequest(tx.QueryRowContext(ctx, `SELECT `+jrColumns+` FROM join_requests WHERE org_id=? AND id=?`, orgID, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if j.Stale(now) {
		_, _ = s.DB.ExecContext(ctx, `UPDATE join_requests SET status='expired' WHERE id=? AND status='pending'`, id)
		return nil, ErrExpired
	}
	next := "rejected"
	if approve {
		next = "approved"
	}
	res, err := tx.ExecContext(ctx, `UPDATE join_requests SET status=?, reviewed_by=?, reviewed_at=?, review_message=? WHERE id=? AND status='pending'`,
		next, by, now, reviewMessage, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, ErrConflict // another admin decided, or the requester cancelled, first
	}
	if approve {
		var one int
		err := tx.QueryRowContext(ctx, `SELECT 1 FROM organization_members WHERE org_id=? AND user_id=?`, orgID, j.UserID).Scan(&one)
		if errors.Is(err, sql.ErrNoRows) {
			if _, err := tx.ExecContext(ctx, `INSERT INTO organization_members(org_id,user_id,role,joined_at) VALUES (?,?,'member',?)`, orgID, j.UserID, now); err != nil {
				return nil, err
			}
		} else if err != nil {
			return nil, err
		}
		// an existing member keeps their role; the request still completes
	}
	auditAction := "join.reject"
	if approve {
		auditAction = "join.approve"
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO audit_log(org_id,office_id,actor_id,action,target_id,target_name,detail,created_at) VALUES (?,NULL,?,?,?,?,'request user=' || ?,?)`,
		orgID, by, auditAction, id, next, j.UserID, now); err != nil {
		return nil, err
	}
	kind := "join.rejected"
	if approve {
		kind = "join.approved"
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO notifications(org_id,user_id,kind,payload,created_at) VALUES (?,?,?,?,?)`,
		orgID, j.UserID, kind, `{"entity":"join_request","id":`+strconv.FormatInt(id, 10)+`}`, now); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.joinRequestByID(ctx, orgID, id)
}

func (s *Store) joinRequestByID(ctx context.Context, orgID, id int64) (*JoinRequest, error) {
	j, err := scanJoinRequest(s.DB.QueryRowContext(ctx, `SELECT `+jrColumns+` FROM join_requests WHERE org_id=? AND id=?`, orgID, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	return j, err
}

// JoinInfo returns the minimal public shape of an ACTIVE organization for the join flow:
// its name, slug and whether it accepts requests. Nothing else is exposed.
func (s *Store) JoinInfo(ctx context.Context, slug string) (id int64, name string, allows bool, err error) {
	var status string
	var a int
	err = s.DB.QueryRowContext(ctx, `SELECT id, name, status, COALESCE(allow_join_requests,0) FROM organizations WHERE slug=?`, slug).Scan(&id, &name, &status, &a)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, "", false, ErrNotFound
	}
	if err != nil {
		return 0, "", false, err
	}
	if status != "active" {
		return 0, "", false, ErrNotFound // suspended orgs are indistinguishable from missing ones
	}
	return id, name, a == 1, nil
}

// OrganizationAdminEmails returns the contact emails of an organization's owners/admins.
func (s *Store) OrganizationAdminEmails(ctx context.Context, orgID int64) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT COALESCE(u.email,'') FROM organization_members m JOIN users u ON u.id=m.user_id WHERE m.org_id=? AND m.role IN ('owner','admin') AND COALESCE(u.email,'')<>''`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var e string
		if err := rows.Scan(&e); err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// UserEmail returns one user's contact email ("" when unset).
func (s *Store) UserEmail(ctx context.Context, userID int64) (string, error) {
	var email string
	err := s.DB.QueryRowContext(ctx, `SELECT COALESCE(email,'') FROM users WHERE id=?`, userID).Scan(&email)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	return email, err
}
