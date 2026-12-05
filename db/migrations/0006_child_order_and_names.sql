-- 0006_child_order_and_names.sql
--
-- 1. Child rows that had no order column keep the order they were entered in (as the API and memory backend do):
--    a transporter's operating cities, a production summary's resin and WIP links.
-- 2. CRM and Transport master names are unique by norm_name (case and repeated spaces ignored), like 0005.

ALTER TABLE tr_transporter_cities ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE pr_summary_resin ADD COLUMN position integer NOT NULL DEFAULT 0;
ALTER TABLE pr_summary_wip ADD COLUMN position integer NOT NULL DEFAULT 0;

DROP INDEX crm_campaigns_name_uq;
CREATE UNIQUE INDEX crm_campaigns_name_uq ON crm_campaigns (norm_name(name)) WHERE deleted_at IS NULL;
DROP INDEX crm_products_name_uq;
CREATE UNIQUE INDEX crm_products_name_uq ON crm_products (norm_name(name)) WHERE deleted_at IS NULL;
DROP INDEX crm_salespersons_name_uq;
CREATE UNIQUE INDEX crm_salespersons_name_uq ON crm_salespersons (norm_name(name)) WHERE deleted_at IS NULL;
DROP INDEX tr_vehicle_types_name_uq;
CREATE UNIQUE INDEX tr_vehicle_types_name_uq ON tr_vehicle_types (norm_name(name)) WHERE deleted_at IS NULL;
DROP INDEX tr_transporters_name_uq;
CREATE UNIQUE INDEX tr_transporters_name_uq ON tr_transporters (norm_name(name)) WHERE deleted_at IS NULL;
