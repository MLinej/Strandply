-- 0004_norm_name.sql
--
-- The app's "same name" rule (api/src/lib/text.ts normName): trim, collapse runs of whitespace to one space,
-- lower-case. Used by the repos for duplicate-name checks and name filters, e.g. WHERE norm_name(name) = norm_name($1).

CREATE OR REPLACE FUNCTION norm_name(s text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE RETURNS NULL ON NULL INPUT
  AS $$ SELECT lower(regexp_replace(regexp_replace(s, '^\s+|\s+$', '', 'g'), '\s+', ' ', 'g')) $$;
