-- 0008_custom_roles.sql
--
-- Roles a Super Admin adds on Roles & permissions. They live in st_role_permissions next to the five
-- built-in roles, with their own name; a user's role is the role key (users.role has no list of its own).
ALTER TABLE st_role_permissions DROP CONSTRAINT IF EXISTS st_role_permissions_role_check;
ALTER TABLE st_role_permissions ADD CONSTRAINT st_role_permissions_role_key CHECK (role ~ '^[a-z][a-z0-9_]{1,39}$');
-- NULL for the built-in roles, whose names are fixed in the app.
ALTER TABLE st_role_permissions ADD COLUMN IF NOT EXISTS label text;
ALTER TABLE st_role_permissions ADD CONSTRAINT st_role_permissions_label_length CHECK (label IS NULL OR char_length(label) BETWEEN 2 AND 40);
