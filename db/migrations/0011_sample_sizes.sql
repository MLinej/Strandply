-- Sample sizes are now picked from a fixed list (SAMPLE_SIZES in api/src/contracts/sampletrack.ts).
-- Rewrite stored sizes that are one of them spelled another way ('8x4 ft', '8×4 ft', '4x4') into the list's
-- spelling, so the dropdowns show them as selected. Any other size is left as it is.
CREATE FUNCTION pg_temp.sample_size(s text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE regexp_replace(translate(regexp_replace(lower(s), 'feet|foot|ft|''', '', 'g'), '×*', 'xx'), '\s+', '', 'g')
    WHEN 'a4' THEN 'A4'
    WHEN 'a5' THEN 'A5'
    WHEN '1x1' THEN '1 ft x 1 ft'
    WHEN '2x1' THEN '2 ft x 1 ft'
    WHEN '4x4' THEN '4 ft x 4 ft'
    WHEN '8x4' THEN '8 ft x 4 ft'
    ELSE s
  END
$$;

UPDATE st_products SET size = pg_temp.sample_size(size) WHERE size IS DISTINCT FROM pg_temp.sample_size(size);
UPDATE st_request_items SET size = pg_temp.sample_size(size) WHERE size IS DISTINCT FROM pg_temp.sample_size(size);
DROP FUNCTION pg_temp.sample_size(text);
