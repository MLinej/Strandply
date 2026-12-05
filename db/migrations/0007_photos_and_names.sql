-- 0007_photos_and_names.sql
--
-- 1. A work-order photo keeps the uploader's name as it was (the API shows it even if the user is later removed).
-- 2. Maintenance, Complaints and DWPAS master names are unique by norm_name (case and repeated spaces ignored).

ALTER TABLE mt_work_order_photos ADD COLUMN uploaded_by_name text NOT NULL DEFAULT '';

DROP INDEX mt_areas_name_uq;
CREATE UNIQUE INDEX mt_areas_name_uq ON mt_areas (norm_name(name)) WHERE deleted_at IS NULL;
DROP INDEX mt_assignees_name_uq;
CREATE UNIQUE INDEX mt_assignees_name_uq ON mt_assignees (norm_name(name::text)) WHERE deleted_at IS NULL;
DROP INDEX cp_recipients_name_uq;
CREATE UNIQUE INDEX cp_recipients_name_uq ON cp_recipients (norm_name(name)) WHERE deleted_at IS NULL;
DROP INDEX dw_departments_name_uq;
CREATE UNIQUE INDEX dw_departments_name_uq ON dw_departments (norm_name(name)) WHERE deleted_at IS NULL;
DROP INDEX dw_employees_name_uq;
CREATE UNIQUE INDEX dw_employees_name_uq ON dw_employees (norm_name(name)) WHERE deleted_at IS NULL;
