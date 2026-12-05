-- 0003_natural_sort.sql
--
-- Sort order for names and numbers in lists, the same as the memory backend (and the screens): case and accents
-- ignored, digits compared as numbers, so "Item 2" comes before "item 10". Used as
-- `ORDER BY name::text COLLATE natural_ci` by the repos; it is not set on any column.

CREATE COLLATION IF NOT EXISTS natural_ci (provider = icu, locale = 'und-u-ks-level1-kn-true', deterministic = false);
