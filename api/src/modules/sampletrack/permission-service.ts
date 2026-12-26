import {
  ACTION_KEYS,
  BUILTIN_ROLES,
  clonePermissionSet,
  DEFAULT_ROLE_PERMISSIONS,
  FULL_PERMISSIONS,
  isBuiltinRole,
  LOCKED_ROLES,
  NO_PERMISSIONS,
  normalizePermissionSet,
  PAGE_KEYS,
  ROLE_KEY_RE,
  roleLabel,
  setCustomRoleLabels,
  WIDGET_KEYS,
  type PermissionSet,
  type Role,
} from '../../domain/access';
import { conflict, forbidden, notFound, validationFailed } from '../../lib/errors';
import { isoNow, type Clock } from '../../lib/clock';
import type { DataLayer, RolePermissionsRow, User } from '../../repos';
import { defaultRolePermissionRows } from '../../seed/role-permissions';
import type { ActivityService } from './activity-service';
import type { Actor } from './actor';

export interface RolePermissionsView {
  role: Role;
  label: string;
  locked: boolean;
  /** Built-in roles can't be renamed or deleted. */
  builtIn: boolean;
  /** Users (active or not) with this role; a role in use can't be deleted. */
  userCount: number;
  permissions: PermissionSet;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface NewRoleInput {
  label: string;
  /** Start from this role's permissions (none when left out). */
  copyFrom?: Role | null;
}

/** "Accounts Team" → "accounts_team"; never one of the built-in keys. */
export function roleKeyFor(label: string): string {
  const base = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(\d)/, 'r_$1')
    .slice(0, 32);
  return base.length >= 2 ? base : `role_${base}`;
}

const sameName = (a: string, b: string) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The roles and what each may do. Effective permissions are cached for `cacheMs`.
 * Writes in this process clear the cache straight away, so a change applies on the
 * next request. Other instances pick it up within `cacheMs`.
 */
export class PermissionService {
  private cache: { loadedAt: number; byRole: Map<Role, RolePermissionsRow> } | null = null;

  constructor(
    private readonly data: DataLayer,
    private readonly activity: ActivityService,
    private readonly clock: Clock,
    private readonly cacheMs: number,
  ) {}

  invalidate(): void {
    this.cache = null;
  }

  private async rows(): Promise<Map<Role, RolePermissionsRow>> {
    const now = this.clock().getTime();
    if (!this.cache || now - this.cache.loadedAt >= this.cacheMs) {
      const all = await this.data.repos.rolePermissions.listAll();
      this.cache = { loadedAt: now, byRole: new Map(all.map((r) => [r.role, r])) };
      setCustomRoleLabels(new Map(all.filter((r) => !isBuiltinRole(r.role) && r.label).map((r) => [r.role, r.label!])));
    }
    return this.cache.byRole;
  }

  async effective(role: Role): Promise<PermissionSet> {
    if (LOCKED_ROLES.includes(role)) return clonePermissionSet(FULL_PERMISSIONS);
    const row = (await this.rows()).get(role);
    if (row) return clonePermissionSet(row.permissions);
    // A built-in role without a stored row has its defaults; a deleted or unknown role has no access.
    return clonePermissionSet(isBuiltinRole(role) ? DEFAULT_ROLE_PERMISSIONS[role] : NO_PERMISSIONS);
  }

  /**
   * What a user may do: their own permissions if they were given any, else their role's. Managing users, teams and
   * roles is for people who see the whole organisation.
   */
  async effectiveFor(user: Pick<User, 'role' | 'viewLevel' | 'permissions'>): Promise<PermissionSet> {
    const set = user.permissions && !LOCKED_ROLES.includes(user.role) ? await this.rows().then(() => normalizePermissionSet(user.permissions!)) : await this.effective(user.role);
    if (user.viewLevel !== 'organisation' && user.role !== 'superadmin') set.pages = set.pages.filter((p) => p !== 'users');
    return set;
  }

  /** True for a built-in role or one that was added and not deleted. */
  async exists(role: Role): Promise<boolean> {
    return isBuiltinRole(role) || (await this.rows()).has(role);
  }

  async listAll(): Promise<RolePermissionsView[]> {
    const rows = await this.rows();
    const counts = new Map<string, number>();
    for (const c of await this.data.repos.users.countByRoleAndStatus()) counts.set(c.role, (counts.get(c.role) ?? 0) + c.count);
    const added = [...rows.values()].filter((r) => !isBuiltinRole(r.role)).map((r) => r.role);
    return Promise.all(
      [...BUILTIN_ROLES, ...added].map(async (role) => {
        const row = rows.get(role);
        return {
          role,
          label: roleLabel(role),
          locked: LOCKED_ROLES.includes(role),
          builtIn: isBuiltinRole(role),
          userCount: counts.get(role) ?? 0,
          permissions: await this.effective(role),
          updatedAt: row?.updatedAt ?? null,
          updatedBy: row?.updatedBy ?? null,
        };
      }),
    );
  }

  private async view(role: Role): Promise<RolePermissionsView> {
    const v = (await this.listAll()).find((r) => r.role === role);
    if (!v) throw notFound('Role');
    return v;
  }

  /** Superadmin only. The superadmin row can't be changed. */
  async update(actor: Actor, role: Role, requested: PermissionSet): Promise<RolePermissionsView> {
    this.assertSuperadmin(actor);
    if (!(await this.exists(role))) throw notFound('Role');
    if (LOCKED_ROLES.includes(role)) throw forbidden('role_locked', `${roleLabel(role)} permissions are locked`);
    const next = normalizePermissionSet(requested);
    const before = await this.effective(role);
    const at = isoNow(this.clock);

    await this.data.uow.run(async (tx) => {
      const existing = await tx.rolePermissions.get(role);
      await tx.rolePermissions.upsert({
        role,
        label: existing?.label ?? null,
        permissions: next,
        locked: false,
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
        updatedBy: actor.id,
      });
      await this.activity.record(tx, actor, {
        action: 'PermissionChange',
        entityType: 'role_permissions',
        entityId: role,
        details: `Updated ${roleLabel(role)} permissions: ${describeDiff(before, next)}`,
      });
    });
    this.invalidate();
    return this.view(role);
  }

  /** Superadmin only. Adds a role with no access, or with a copy of another role's permissions. */
  async create(actor: Actor, input: NewRoleInput): Promise<RolePermissionsView> {
    this.assertSuperadmin(actor);
    const label = input.label.trim().replace(/\s+/g, ' ');
    await this.assertNameFree(label);
    if (input.copyFrom && !(await this.exists(input.copyFrom))) {
      throw validationFailed('Invalid input', [{ path: 'copyFrom', message: 'Unknown role' }]);
    }
    const rows = await this.rows();
    const base = roleKeyFor(label);
    let role = base;
    for (let n = 2; isBuiltinRole(role) || rows.has(role); n++) role = `${base}_${n}`;
    if (!ROLE_KEY_RE.test(role)) throw validationFailed('Invalid input', [{ path: 'label', message: 'Use letters or digits in the name' }]);
    const permissions = input.copyFrom ? normalizePermissionSet(await this.effective(input.copyFrom)) : clonePermissionSet(NO_PERMISSIONS);
    const at = isoNow(this.clock);
    await this.data.uow.run(async (tx) => {
      await tx.rolePermissions.upsert({ role, label, permissions, locked: false, createdAt: at, updatedAt: at, updatedBy: actor.id });
      await this.activity.record(tx, actor, {
        action: 'Create',
        entityType: 'role_permissions',
        entityId: role,
        details: `Added role ${label}${input.copyFrom ? ` (permissions copied from ${roleLabel(input.copyFrom)})` : ''}`,
      });
    });
    this.invalidate();
    return this.view(role);
  }

  /** Superadmin only. Built-in roles keep their names. The key (stored on users) stays the same. */
  async rename(actor: Actor, role: Role, newLabel: string): Promise<RolePermissionsView> {
    this.assertSuperadmin(actor);
    if (isBuiltinRole(role)) throw forbidden('role_builtin', `${roleLabel(role)} is a built-in role and keeps its name`);
    const existing = await this.data.repos.rolePermissions.get(role);
    if (!existing) throw notFound('Role');
    const label = newLabel.trim().replace(/\s+/g, ' ');
    if (existing.label && sameName(existing.label, label) && existing.label === label) return this.view(role);
    await this.assertNameFree(label, role);
    const at = isoNow(this.clock);
    await this.data.uow.run(async (tx) => {
      await tx.rolePermissions.upsert({ ...existing, label, updatedAt: at, updatedBy: actor.id });
      await this.activity.record(tx, actor, {
        action: 'Edit',
        entityType: 'role_permissions',
        entityId: role,
        details: `Renamed role ${existing.label ?? role} to ${label}`,
      });
    });
    this.invalidate();
    return this.view(role);
  }

  /** Superadmin only. Only an added role nobody has (move its users to another role first). */
  async remove(actor: Actor, role: Role): Promise<void> {
    this.assertSuperadmin(actor);
    if (isBuiltinRole(role)) throw forbidden('role_builtin', `${roleLabel(role)} is a built-in role and can't be deleted`);
    const existing = await this.data.repos.rolePermissions.get(role);
    if (!existing) throw notFound('Role');
    const inUse = (await this.data.repos.users.countByRoleAndStatus()).filter((c) => c.role === role).reduce((n, c) => n + c.count, 0);
    if (inUse) {
      throw conflict('role_in_use', `${inUse} user${inUse === 1 ? ' has' : 's have'} the ${existing.label ?? role} role. Give them another role first.`);
    }
    const at = isoNow(this.clock);
    await this.data.uow.run(async (tx) => {
      await tx.rolePermissions.remove(role, at);
      await this.activity.record(tx, actor, {
        action: 'Delete',
        entityType: 'role_permissions',
        entityId: role,
        details: `Deleted role ${existing.label ?? role}`,
      });
    });
    this.invalidate();
  }

  /** Superadmin only. Puts the built-in roles back to their defaults. Added roles keep their permissions. */
  async resetToDefaults(actor: Actor): Promise<RolePermissionsView[]> {
    this.assertSuperadmin(actor);
    const at = isoNow(this.clock);
    await this.data.uow.run(async (tx) => {
      for (const row of defaultRolePermissionRows(at, actor.id)) {
        const existing = await tx.rolePermissions.get(row.role);
        await tx.rolePermissions.upsert({ ...row, createdAt: existing?.createdAt ?? at });
      }
      await this.activity.record(tx, actor, {
        action: 'PermissionChange',
        entityType: 'role_permissions',
        details: 'Reset the built-in role permissions to defaults',
      });
    });
    this.invalidate();
    return this.listAll();
  }

  private async assertNameFree(label: string, except?: Role) {
    if (label.length < 2 || label.length > 40) throw validationFailed('Invalid input', [{ path: 'label', message: 'Use 2 to 40 characters' }]);
    const taken = (await this.listAll()).find((r) => r.role !== except && sameName(r.label, label));
    if (taken) throw validationFailed('Invalid input', [{ path: 'label', message: `There is already a role called ${taken.label}` }]);
  }

  private assertSuperadmin(actor: Actor) {
    if (actor.role !== 'superadmin') {
      throw forbidden('superadmin_only', 'Only a Super Admin can change roles and their permissions');
    }
  }
}

export function describeDiff(before: PermissionSet, after: PermissionSet): string {
  const parts: string[] = [];
  const section = <K extends string>(name: string, keys: readonly K[], a: K[], b: K[]) => {
    const added = keys.filter((k) => !a.includes(k) && b.includes(k));
    const removed = keys.filter((k) => a.includes(k) && !b.includes(k));
    if (added.length) parts.push(`+${name}: ${added.join(', ')}`);
    if (removed.length) parts.push(`-${name}: ${removed.join(', ')}`);
  };
  section('pages', PAGE_KEYS, before.pages, after.pages);
  section('actions', ACTION_KEYS, before.actions, after.actions);
  section('widgets', WIDGET_KEYS, before.widgets, after.widgets);
  return parts.length ? parts.join('; ') : 'no change';
}
