-- Phase 2: department descriptions and attribution, plus onboarding completion for
-- organizations that predate the wizard (they are already fully operational).

ALTER TABLE departments ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE departments ADD COLUMN created_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

-- Every organization created before the onboarding wizard shipped is already in use;
-- they must not be pushed through the wizard.
UPDATE organizations SET onboarding_done = 1;
