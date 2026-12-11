import { BUILTIN_ROLES, clonePermissionSet, DEFAULT_ROLE_PERMISSIONS, LOCKED_ROLES } from '../domain/access';
import type { RolePermissionsRow } from '../repos';

/** The default matrix. Mirrors the st_role_permissions seed in db/sqlite-archive/0004_access_control.sql. */
export function defaultRolePermissionRows(at: string, updatedBy: string | null = null): RolePermissionsRow[] {
  return BUILTIN_ROLES.map((role) => ({
    role,
    label: null,
    permissions: clonePermissionSet(DEFAULT_ROLE_PERMISSIONS[role]),
    locked: LOCKED_ROLES.includes(role),
    createdAt: at,
    updatedAt: at,
    updatedBy,
  }));
}
