-- 0016_view_levels.sql
--
-- Teams, what each user can see, and permissions per user.
--   users.view_level   organisation = every record; team = the records of the user's team (and every party);
--                      user = only records they entered or that are assigned to them. Existing users keep seeing everything.
--   users.team_id      the user's team.
--   users.permissions  this user's own pages / actions / widgets. NULL = the same as their role.
--   teams.manager_id   the manager, who may set the permissions of the team's members.
CREATE TABLE teams (
  id         text PRIMARY KEY,
  name       extensions.citext NOT NULL CHECK (char_length(name::text) BETWEEN 2 AND 60),
  manager_id text REFERENCES users(id),
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE UNIQUE INDEX teams_name_uq ON teams (name) WHERE deleted_at IS NULL;
CREATE INDEX teams_manager_idx ON teams (manager_id) WHERE deleted_at IS NULL;
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;

ALTER TABLE users ADD COLUMN view_level text NOT NULL DEFAULT 'organisation' CONSTRAINT users_view_level_check CHECK (view_level IN ('organisation', 'team', 'user'));
ALTER TABLE users ADD COLUMN team_id text REFERENCES teams(id);
ALTER TABLE users ADD COLUMN permissions jsonb CONSTRAINT users_permissions_check CHECK (permissions IS NULL OR jsonb_typeof(permissions) = 'object');
CREATE INDEX users_team_idx ON users (team_id) WHERE team_id IS NOT NULL;
