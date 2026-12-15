-- 0014_party_master.sql
--
-- Common Party Master: st_parties becomes the one party record shared by Samples and CRM.
-- 1. Parties gain a type (category), a status (Active / Inactive / Under Review / Merged), the party they were
--    merged into, and dup_key: the normalised Name + City + State. A unique index on dup_key stops two normal saves of
--    the same party, even at the same moment; an admin's override (dup_override) and merged parties are left out.
--    Parties that are already exact duplicates keep the oldest as is and go to Under Review for an admin to merge.
-- 2. Every CRM customer is linked to a party (crm_customers.party_id): to the party with the same Name + City + State,
--    or else to a new party made from the CRM profile. Nothing is merged automatically.
-- 3. Super Admin and Admin get the party_master permission.
-- party_norm must stay the same as partyNorm in api/src/contracts/party.ts.

CREATE OR REPLACE FUNCTION party_norm(s text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE RETURNS NULL ON NULL INPUT
  AS $$ SELECT btrim(regexp_replace(replace(lower(s), '&', ' and '), '[^[:alnum:]]+', ' ', 'g')) $$;

ALTER TABLE st_parties ADD COLUMN category text;
ALTER TABLE st_parties ADD COLUMN status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive', 'Under Review', 'Merged'));
ALTER TABLE st_parties ADD COLUMN merged_into_id text REFERENCES st_parties(id);
ALTER TABLE st_parties ADD COLUMN dup_override boolean NOT NULL DEFAULT false;
ALTER TABLE st_parties ADD COLUMN dup_key text GENERATED ALWAYS AS (
  CASE WHEN party_norm(name::text) <> '' AND party_norm(city) <> '' AND party_norm(state) <> ''
    THEN party_norm(name::text) || '|' || party_norm(city) || '|' || party_norm(state) END
) STORED;

-- Exact duplicates already saved: all but the oldest wait for review.
WITH ranked AS (
  SELECT id, row_number() OVER (PARTITION BY dup_key ORDER BY created_at, id) AS n
  FROM st_parties WHERE deleted_at IS NULL AND dup_key IS NOT NULL
)
UPDATE st_parties p SET dup_override = true, status = 'Under Review', updated_at = now()
FROM ranked WHERE p.id = ranked.id AND ranked.n > 1;

CREATE UNIQUE INDEX st_parties_dup_key_uq ON st_parties (dup_key)
  WHERE deleted_at IS NULL AND NOT dup_override AND status <> 'Merged' AND dup_key IS NOT NULL;
CREATE INDEX st_parties_status_idx ON st_parties (status) WHERE deleted_at IS NULL;

ALTER TABLE crm_customers ADD COLUMN party_id text REFERENCES st_parties(id);
CREATE UNIQUE INDEX crm_customers_party_uq ON crm_customers (party_id) WHERE deleted_at IS NULL AND party_id IS NOT NULL;

-- Link every live CRM customer, oldest first.
DO $$
DECLARE
  c record;
  st text;
  k text;
  pid text;
  mob text;
  mob2 text;
  n integer;
  clash boolean;
BEGIN
  FOR c IN SELECT * FROM crm_customers WHERE deleted_at IS NULL ORDER BY created_at, id LOOP
    SELECT s.name::text INTO st FROM st_states s WHERE s.deleted_at IS NULL AND s.name = btrim(coalesce(c.state, ''))::extensions.citext LIMIT 1;
    k := CASE WHEN party_norm(c.company_name) <> '' AND party_norm(c.city) <> '' AND party_norm(st) <> ''
      THEN party_norm(c.company_name) || '|' || party_norm(c.city) || '|' || party_norm(st) END;
    pid := NULL;
    IF k IS NOT NULL THEN
      SELECT p.id INTO pid FROM st_parties p
      WHERE p.deleted_at IS NULL AND p.status <> 'Merged' AND p.dup_key = k
        AND NOT EXISTS (SELECT 1 FROM crm_customers x WHERE x.party_id = p.id AND x.deleted_at IS NULL)
      ORDER BY p.dup_override, p.created_at, p.id LIMIT 1;
    END IF;

    IF pid IS NULL THEN
      -- A new party from the CRM profile. If its key is taken (another CRM customer with the same name and place),
      -- it is saved as an override and waits for review.
      clash := k IS NOT NULL AND EXISTS (SELECT 1 FROM st_parties p WHERE p.deleted_at IS NULL AND p.status <> 'Merged' AND p.dup_key = k);
      mob := substring(regexp_replace(coalesce(c.mobile, ''), '\D', '', 'g') FROM '([6-9][0-9]{9})$');
      mob2 := substring(regexp_replace(coalesce(c.mobile2, ''), '\D', '', 'g') FROM '([6-9][0-9]{9})$');
      IF mob2 = mob THEN mob2 := NULL; END IF;
      INSERT INTO st_counters (name, last_value) VALUES ('PTY', 1)
        ON CONFLICT (name) DO UPDATE SET last_value = st_counters.last_value + 1, updated_at = now()
        RETURNING last_value INTO n;
      pid := 'pty-' || c.id;
      INSERT INTO st_parties (id, code, name, contact, mobile, mobile2, email, gst, address, city, state, pin, industry, type, category, status, dup_override, remarks, created_by, created_at, updated_at)
      VALUES (
        pid,
        'PTY-' || CASE WHEN n < 10000 THEN lpad(n::text, 4, '0') ELSE n::text END,
        btrim(c.company_name),
        nullif(btrim(coalesce(c.contact_person, '')), ''),
        mob,
        mob2,
        nullif(lower(btrim(coalesce(c.email, ''))), ''),
        CASE WHEN upper(btrim(coalesce(c.gstin, ''))) ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' THEN upper(btrim(c.gstin)) END,
        nullif(btrim(coalesce(c.address, '')), ''),
        nullif(btrim(coalesce(c.city, '')), ''),
        st,
        CASE WHEN btrim(coalesce(c.pincode, '')) ~ '^[1-9][0-9]{5}$' THEN btrim(c.pincode) END,
        NULL,
        'Existing Customer',
        CASE WHEN c.customer_type IN ('Customer', 'Dealer', 'Distributor', 'Architect', 'OEM', 'Contractor', 'Builder', 'Furniture Manufacturer', 'Plywood/Hardware Dealer', 'Project Customer', 'Other') THEN c.customer_type END,
        CASE WHEN clash THEN 'Under Review' ELSE 'Active' END,
        clash,
        'Added from the CRM customer profile when the Party Master was set up',
        c.created_by,
        c.created_at,
        now()
      );
    ELSE
      -- An existing party: fill its missing type and GSTIN from the CRM profile.
      UPDATE st_parties p SET
        category = coalesce(p.category, CASE WHEN c.customer_type IN ('Customer', 'Dealer', 'Distributor', 'Architect', 'OEM', 'Contractor', 'Builder', 'Furniture Manufacturer', 'Plywood/Hardware Dealer', 'Project Customer', 'Other') THEN c.customer_type END),
        gst = coalesce(p.gst, CASE WHEN upper(btrim(coalesce(c.gstin, ''))) ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' THEN upper(btrim(c.gstin)) END),
        updated_at = now()
      WHERE p.id = pid;
    END IF;

    -- The CRM profile shows the party's identity from now on.
    UPDATE crm_customers x SET
      party_id = p.id, company_name = p.name::text, city = p.city, state = p.state, gstin = p.gst, customer_type = p.category, updated_at = now()
    FROM st_parties p WHERE p.id = pid AND x.id = c.id;
  END LOOP;
END $$;

-- Super Admin and Admin can manage the Party Master (core details, override, merge).
UPDATE st_role_permissions
SET permissions = jsonb_set(permissions, '{actions}', (permissions -> 'actions') || '"party_master"'::jsonb), updated_at = now()
WHERE role IN ('superadmin', 'admin') AND NOT (permissions -> 'actions') ? 'party_master';
