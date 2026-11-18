package store

import (
	"context"
	"time"
)

// Notifications: one durable system on the existing 008 table. Every read path is scoped to
// the recipient; payloads are untrusted data rendered as text by clients.

type Notification struct {
	ID        int64  `json:"id"`
	OrgID     int64  `json:"orgId"`
	Kind      string `json:"kind"`
	Payload   string `json:"payload"`
	ReadAt    int64  `json:"readAt"` // 0 = unread
	CreatedAt int64  `json:"createdAt"`
}

// InsertNotification persists one notification for a single recipient.
func (s *Store) InsertNotification(ctx context.Context, orgID, userID int64, kind, payload string) error {
	_, err := s.DB.ExecContext(ctx, `INSERT INTO notifications(org_id,user_id,kind,payload,created_at) VALUES (?,?,?,?,?)`,
		orgID, userID, kind, payload, time.Now().Unix())
	return err
}

// ListNotifications returns the recipient's notifications, newest first, keyset-paginated
// by id (before=0 means "newest").
func (s *Store) ListNotifications(ctx context.Context, userID int64, limit, before int64) ([]Notification, error) {
	if limit < 1 || limit > 50 {
		limit = 20
	}
	q := `SELECT id, COALESCE(org_id,0), kind, payload, COALESCE(read_at,0), created_at FROM notifications WHERE user_id=?`
	args := []any{userID}
	if before > 0 {
		q += ` AND id<?`
		args = append(args, before)
	}
	q += ` ORDER BY id DESC LIMIT ?`
	args = append(args, limit)
	rows, err := s.DB.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Notification{}
	for rows.Next() {
		var n Notification
		if err := rows.Scan(&n.ID, &n.OrgID, &n.Kind, &n.Payload, &n.ReadAt, &n.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// UnreadCount returns the recipient's unread notification count.
func (s *Store) UnreadCount(ctx context.Context, userID int64) (int64, error) {
	var n int64
	err := s.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id=? AND read_at IS NULL`, userID).Scan(&n)
	return n, err
}

// MarkNotificationRead flags one notification read for its recipient. Another user's id (or
// a missing one) is ErrNotFound: ownership is part of the UPDATE. Idempotent.
func (s *Store) MarkNotificationRead(ctx context.Context, userID, id int64) error {
	res, err := s.DB.ExecContext(ctx, `UPDATE notifications SET read_at=COALESCE(read_at,?) WHERE id=? AND user_id=?`, time.Now().Unix(), id, userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// MarkAllNotificationsRead flags every unread notification of the recipient read. Idempotent.
func (s *Store) MarkAllNotificationsRead(ctx context.Context, userID int64) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE notifications SET read_at=COALESCE(read_at,?) WHERE user_id=? AND read_at IS NULL`, time.Now().Unix(), userID)
	return err
}
