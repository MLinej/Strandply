-- 0010_delivered_date.sql
--
-- A sample dispatch marked Delivered records the day it was delivered (required from now on).
-- Dispatches already Delivered get the India date they last became Delivered (from the status history),
-- or their last update, never earlier than the dispatch date.

ALTER TABLE st_dispatches ADD COLUMN delivered_date date;

UPDATE st_dispatches d
SET delivered_date = GREATEST(
  d.date,
  coalesce(
    (SELECT (max(h.changed_at) AT TIME ZONE 'Asia/Kolkata')::date FROM st_dispatch_history h WHERE h.dispatch_id = d.id AND h.status = 'Delivered'),
    (d.updated_at AT TIME ZONE 'Asia/Kolkata')::date
  )
)
WHERE d.status = 'Delivered';

ALTER TABLE st_dispatches ADD CONSTRAINT st_dispatches_delivered_date_check
  CHECK ((status = 'Delivered') = (delivered_date IS NOT NULL));
