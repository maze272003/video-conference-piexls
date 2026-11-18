-- Phase 5: join requests and notifications. Additive only.

-- Exactly one PENDING request per (organization, user): the partial unique index also
-- wins concurrent creations (the loser sees the constraint error).
CREATE UNIQUE INDEX join_requests_pending ON join_requests(org_id, user_id) WHERE status='pending';

-- Unread counts scan (user_id, read_at IS NULL).
CREATE INDEX notifications_unread ON notifications(user_id) WHERE read_at IS NULL;
