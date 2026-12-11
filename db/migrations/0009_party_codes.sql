-- 0009_party_codes.sql
--
-- 1. Every party gets a code (PTY-0001), searchable wherever a party is picked. Existing parties are numbered
--    oldest first (deleted ones too, so a code is never reused), and new parties continue from st_counters 'PTY'.
-- 2. Parties can have a second mobile.

ALTER TABLE st_parties ADD COLUMN code text;
ALTER TABLE st_parties ADD COLUMN mobile2 text;

WITH numbered AS (SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM st_parties)
UPDATE st_parties p
SET code = 'PTY-' || CASE WHEN numbered.n < 10000 THEN lpad(numbered.n::text, 4, '0') ELSE numbered.n::text END
FROM numbered
WHERE p.id = numbered.id;

ALTER TABLE st_parties ALTER COLUMN code SET NOT NULL;
CREATE UNIQUE INDEX st_parties_code_uq ON st_parties (code);

INSERT INTO st_counters (name, last_value) VALUES ('PTY', (SELECT count(*) FROM st_parties))
ON CONFLICT (name) DO UPDATE SET last_value = GREATEST(st_counters.last_value, EXCLUDED.last_value), updated_at = now();
