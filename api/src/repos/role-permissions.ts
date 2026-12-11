import type { PermissionSet, Role } from '../domain/access';

/** Table `st_role_permissions` (db/sqlite-archive/0004_access_control.sql), one row per role. */
export interface RolePermissionsRow {
  role: Role;
  /** The name of a role a Super Admin added; null for the built-in roles (their names are fixed). */
  label: string | null;
  permissions: PermissionSet;
  locked: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
}

export interface RolePermissionRepo {
  /** Built-in roles in BUILTIN_ROLES order, then the added ones by name. */
  listAll(): Promise<RolePermissionsRow[]>;
  get(role: Role): Promise<RolePermissionsRow | null>;
  /** Insert or replace. A replace keeps the original createdAt. */
  upsert(row: RolePermissionsRow): Promise<RolePermissionsRow>;
  /** Removes an added role. False if there was none. */
  remove(role: Role, at: string): Promise<boolean>;
}
