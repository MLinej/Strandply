import { BUILTIN_ROLES, type Role } from '../../domain/access';
import type { RolePermissionRepo, RolePermissionsRow } from '../role-permissions';
import type { MemoryStore } from './store';

export class MemoryRolePermissionRepo implements RolePermissionRepo {
  constructor(private readonly store: MemoryStore) {}

  private get rows() {
    return this.store.tables.rolePermissions;
  }

  async listAll() {
    const order = (r: RolePermissionsRow) => {
      const i = (BUILTIN_ROLES as readonly string[]).indexOf(r.role);
      return i === -1 ? BUILTIN_ROLES.length : i;
    };
    // Snapshots saved before roles could be added have no label.
    const rows = [...this.rows.values()].map((r) => ({ ...r, label: r.label ?? null }));
    rows.sort((a, b) => order(a) - order(b) || (a.label ?? a.role).localeCompare(b.label ?? b.role, 'en', { sensitivity: 'base' }));
    return structuredClone(rows);
  }

  async get(role: Role) {
    const row = this.rows.get(role);
    return row ? structuredClone({ ...row, label: row.label ?? null }) : null;
  }

  async remove(role: Role) {
    const had = this.rows.delete(role);
    if (had) this.store.changed();
    return had;
  }

  async upsert(row: RolePermissionsRow) {
    const existing = this.rows.get(row.role);
    const next = structuredClone({ ...row, createdAt: existing?.createdAt ?? row.createdAt });
    this.rows.set(row.role, next);
    this.store.changed();
    return structuredClone(next);
  }
}
