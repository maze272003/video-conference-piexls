-- Per-member office map-editor grant. Organization owners/admins can always edit the map;
-- this column lets an organization grant a plain member the same right (see PermMapEdit).
ALTER TABLE organization_members ADD COLUMN can_edit_map INTEGER NOT NULL DEFAULT 0;
