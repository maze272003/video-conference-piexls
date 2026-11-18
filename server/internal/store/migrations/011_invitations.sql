-- Phase 4: organization and team invitations. Additive only; the 008 table keeps its
-- pending/accepted/revoked/expired lifecycle ("exhausted" is computed from uses/max_uses).

ALTER TABLE org_invitations ADD COLUMN revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX org_invitations_team ON org_invitations(team_id);
CREATE INDEX org_invitations_email ON org_invitations(invited_email);
CREATE INDEX org_invitations_expiry ON org_invitations(expires_at);
