-- Raw material consumption is recorded per day (date, ledger key, qty) instead of one total per FY and key,
-- so the stock ledger can be read between any two dates. Each FY total already saved becomes one dated entry:
-- on the day it was last changed (India time), kept inside its FY.
CREATE TABLE pu_consumption_entries (
  id         text PRIMARY KEY,
  date       date NOT NULL,
  key        text NOT NULL CHECK (length(key) BETWEEN 1 AND 260), -- a material id, or nilgiri::<product>
  qty        double precision NOT NULL CHECK (qty > 0),
  remarks    text,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX pu_consumption_entries_date_idx ON pu_consumption_entries (date) WHERE deleted_at IS NULL;
ALTER TABLE pu_consumption_entries ENABLE ROW LEVEL SECURITY;

INSERT INTO pu_consumption_entries (id, date, key, qty, remarks, created_by, created_at, updated_at)
SELECT
  'cons-' || md5(fy || '|' || key),
  greatest(make_date(left(fy, 4)::int, 4, 1), least(make_date(left(fy, 4)::int + 1, 3, 31), (updated_at AT TIME ZONE 'Asia/Kolkata')::date)),
  key,
  qty,
  'Total for FY ' || fy || ', as entered before consumption was recorded by date',
  created_by,
  created_at,
  updated_at
FROM pu_consumption
WHERE deleted_at IS NULL AND qty > 0;

DROP TABLE pu_consumption;
