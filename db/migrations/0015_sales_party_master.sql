-- 0015_sales_party_master.sql
--
-- Sales joins the Common Party Master (0014): every Sales party record (sl_customers) belongs to one Party Master
-- party (sl_customers.party_id), which gives it its name, city, state and GSTIN. Sales pickers list the Party Master.
-- Each live Sales record is linked to the party with the same Name + City + State that has no Sales record yet, or else
-- to a new party made from it (Under Review when its Name + City + State is already taken). Nothing is merged.
-- Same steps as api/src/seed/party-master.ts (setUpSalesParties).

ALTER TABLE sl_customers ADD COLUMN party_id text REFERENCES st_parties(id);
CREATE UNIQUE INDEX sl_customers_party_uq ON sl_customers (party_id) WHERE deleted_at IS NULL AND party_id IS NOT NULL;

DO $$
DECLARE
  c record;
  st text;
  k text;
  pid text;
  mob text;
  mob2 text;
  vgst text;
  n integer;
  clash boolean;
BEGIN
  FOR c IN SELECT * FROM sl_customers WHERE deleted_at IS NULL AND party_id IS NULL ORDER BY created_at, id LOOP
    SELECT s.name::text INTO st FROM st_states s WHERE s.deleted_at IS NULL AND s.name = btrim(coalesce(c.state, ''))::extensions.citext LIMIT 1;
    k := CASE WHEN party_norm(c.name) <> '' AND party_norm(c.city) <> '' AND party_norm(st) <> ''
      THEN party_norm(c.name) || '|' || party_norm(c.city) || '|' || party_norm(st) END;
    vgst := CASE WHEN upper(btrim(coalesce(c.gstin, ''))) ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' THEN upper(btrim(c.gstin)) END;
    pid := NULL;
    IF k IS NOT NULL THEN
      SELECT p.id INTO pid FROM st_parties p
      WHERE p.deleted_at IS NULL AND p.status <> 'Merged' AND p.dup_key = k
        AND NOT EXISTS (SELECT 1 FROM sl_customers x WHERE x.party_id = p.id AND x.deleted_at IS NULL)
      ORDER BY p.dup_override, p.created_at, p.id LIMIT 1;
    END IF;

    IF pid IS NULL THEN
      clash := k IS NOT NULL AND EXISTS (SELECT 1 FROM st_parties p WHERE p.deleted_at IS NULL AND p.status <> 'Merged' AND p.dup_key = k);
      mob := substring(regexp_replace(coalesce(c.mobile1, ''), '\D', '', 'g') FROM '([6-9][0-9]{9})$');
      mob2 := substring(regexp_replace(coalesce(c.mobile2, ''), '\D', '', 'g') FROM '([6-9][0-9]{9})$');
      IF mob2 = mob THEN mob2 := NULL; END IF;
      INSERT INTO st_counters (name, last_value) VALUES ('PTY', 1)
        ON CONFLICT (name) DO UPDATE SET last_value = st_counters.last_value + 1, updated_at = now()
        RETURNING last_value INTO n;
      pid := 'pty-s-' || c.id;
      INSERT INTO st_parties (id, code, name, contact, mobile, mobile2, email, gst, address, city, state, pin, industry, type, category, status, dup_override, remarks, created_by, created_at, updated_at)
      VALUES (
        pid,
        'PTY-' || CASE WHEN n < 10000 THEN lpad(n::text, 4, '0') ELSE n::text END,
        btrim(c.name),
        nullif(btrim(coalesce(c.contact_person, '')), ''),
        mob,
        mob2,
        nullif(lower(btrim(coalesce(c.email, ''))), ''),
        vgst,
        nullif(btrim(coalesce(c.address, '')), ''),
        nullif(btrim(coalesce(c.city, '')), ''),
        st,
        CASE WHEN btrim(coalesce(c.pincode, '')) ~ '^[1-9][0-9]{5}$' THEN btrim(c.pincode) END,
        NULL,
        'Existing Customer',
        CASE c.dealer_type WHEN 'OEM' THEN 'OEM' WHEN 'Distributor' THEN 'Distributor' WHEN 'Dealer' THEN 'Dealer' ELSE 'Other' END,
        CASE WHEN clash THEN 'Under Review' ELSE 'Active' END,
        clash,
        'Added from the Sales party master when Sales joined the Party Master',
        c.created_by,
        c.created_at,
        now()
      );
    ELSE
      -- An existing party: fill its missing GSTIN and type from the Sales record.
      UPDATE st_parties p SET
        gst = coalesce(p.gst, vgst),
        category = coalesce(p.category, CASE c.dealer_type WHEN 'OEM' THEN 'OEM' WHEN 'Distributor' THEN 'Distributor' WHEN 'Dealer' THEN 'Dealer' END),
        updated_at = now()
      WHERE p.id = pid;
    END IF;

    -- The Sales record keeps its own name (Sales names stay unique) and takes the party's place and GSTIN.
    UPDATE sl_customers x SET party_id = p.id, city = p.city, state = p.state, gstin = coalesce(p.gst, x.gstin), updated_at = now()
    FROM st_parties p WHERE p.id = pid AND x.id = c.id;
  END LOOP;
END $$;
