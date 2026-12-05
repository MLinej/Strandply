-- 0005_name_uniqueness.sql
--
-- Names people type are unique by the app's "same name" rule (norm_name: case and repeated spaces ignored), as
-- the memory backend checks them: "Gujarat  Traders" is the same party as "GUJARAT TRADERS". The baseline only
-- ignored case (and outer spaces), so these unique indexes are rebuilt on norm_name().

DROP INDEX sl_customers_name_uq;
CREATE UNIQUE INDEX sl_customers_name_uq ON sl_customers (norm_name(name)) WHERE deleted_at IS NULL;

DROP INDEX sl_items_name_uq;
CREATE UNIQUE INDEX sl_items_name_uq ON sl_items (norm_name(name)) WHERE deleted_at IS NULL;

DROP INDEX vn_categories_name_uq;
CREATE UNIQUE INDEX vn_categories_name_uq ON vn_categories (norm_name(name::text)) WHERE deleted_at IS NULL;

DROP INDEX vn_products_name_uq;
CREATE UNIQUE INDEX vn_products_name_uq ON vn_products (norm_name(name::text)) WHERE deleted_at IS NULL;
