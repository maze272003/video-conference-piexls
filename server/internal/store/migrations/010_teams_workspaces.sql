-- Phase 3: team management and organization-owned workspaces. Additive only.

-- Workspace description (the office row IS the workspace; the map keeps living in map_json).
ALTER TABLE offices ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE offices ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

-- Onboarding progress becomes a step counter (0=not started, 2=organization created,
-- 3=first team, 4=first workspace). The 008 boolean stays for compatibility; reads compute
-- onboarding_done from the step once set.
ALTER TABLE organizations ADD COLUMN onboarding_step INTEGER NOT NULL DEFAULT 0;
UPDATE organizations SET onboarding_step = CASE WHEN onboarding_done = 1 THEN 4 ELSE 0 END;

-- Position lookups per user (the world writes per workspace on movement).
CREATE INDEX wp_user ON workspace_positions(user_id);
