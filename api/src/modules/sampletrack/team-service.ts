import type { TeamInput, TeamsView, TeamView, UserPermissionsView } from '../../contracts/admin';
import { FULL_PERMISSIONS, NO_PERMISSIONS, normalizePermissionSet, samePermissions, type PermissionSet } from '../../domain/access';
import { isoNow, type Clock } from '../../lib/clock';
import { newId } from '../../lib/crypto';
import { conflict, forbidden, notFound, validationFailed } from '../../lib/errors';
import { UniqueViolationError, type DataLayer, type Repos, type Team, type User } from '../../repos';
import { newViewScope, type ViewScope } from '../../repos/scoped';
import type { ActivityService } from './activity-service';
import { actorOf } from './actor';
import { describeDiff, type PermissionService } from './permission-service';
import { toPublicUser } from './user-service';

/** The signed-in user with what they may do. */
export interface SignedIn {
  user: User;
  permissions: PermissionSet;
}

const mayManageUsers = (by: SignedIn) => by.permissions.pages.includes('users');

/**
 * Teams, whose records each user sees, and permissions per user.
 * Admins (the Users page) manage teams and anyone's permissions; a team's manager sets the permissions of its members.
 * Both only give or take away what they have themselves.
 */
export class TeamService {
  constructor(
    private readonly data: DataLayer,
    private readonly activity: ActivityService,
    private readonly permissions: PermissionService,
    private readonly clock: Clock,
  ) {}

  private async managed(userId: string, repos: Repos = this.data.repos): Promise<Team[]> {
    return (await repos.teams.listAll()).filter((t) => t.managerId === userId);
  }

  async managesTeam(userId: string) {
    return (await this.managed(userId)).length > 0;
  }

  /** The limit on what `user` sees; null = the whole organisation. */
  async scopeOf(user: User): Promise<ViewScope | null> {
    if (user.role === 'superadmin' || user.viewLevel === 'organisation') return null;
    if (user.viewLevel === 'user') return newViewScope('user', [user]);
    const teams = (await this.data.repos.teams.listAll()).filter((t) => t.managerId === user.id || t.id === user.teamId);
    const members = await this.data.repos.users.listByTeams(teams.map((t) => t.id), { everyone: true });
    return newViewScope('team', [user, ...members]);
  }

  // ── Teams ─────────────────────────────────────────────────────────

  private async views(teams: Team[], repos: Repos = this.data.repos): Promise<TeamView[]> {
    const [members, managers] = await Promise.all([repos.users.listByTeams(teams.map((t) => t.id)), repos.users.getByIds(teams.map((t) => t.managerId).filter((x): x is string => !!x))]);
    const byId = new Map(managers.map((u) => [u.id, toPublicUser(u)]));
    return teams.map((t) => ({
      id: t.id,
      name: t.name,
      managerId: t.managerId,
      managerName: byId.get(t.managerId ?? '')?.name ?? null,
      manager: byId.get(t.managerId ?? '') ?? null,
      members: members.filter((u) => u.teamId === t.id).map(toPublicUser),
      updatedAt: t.updatedAt,
    }));
  }

  /** Every team for those who manage users; a manager's own otherwise. */
  async list(by: SignedIn): Promise<TeamsView> {
    const all = mayManageUsers(by);
    const teams = all ? await this.data.repos.teams.listAll() : await this.managed(by.user.id);
    if (!all && !teams.length) throw forbidden('page_forbidden', 'You don’t manage a team');
    return { rows: await this.views(teams), canManage: all };
  }

  private async unique<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof UniqueViolationError) throw validationFailed('Invalid input', [{ path: 'name', message: 'Another team already has that name' }]);
      throw err;
    }
  }

  /** Puts exactly `ids` in the team. */
  private async setMembers(tx: Repos, team: Team, ids: string[], at: string) {
    const want = new Set(ids);
    const found = await tx.users.getByIds([...want]);
    if (found.length !== want.size) throw validationFailed('Invalid input', [{ path: 'memberIds', message: 'One of the members no longer exists' }]);
    const before = await tx.users.listByTeams([team.id]);
    for (const u of before) if (!want.has(u.id)) await tx.users.update(u.id, { teamId: null, updatedAt: at });
    for (const u of found) if (u.teamId !== team.id) await tx.users.update(u.id, { teamId: team.id, updatedAt: at });
    const names = (us: User[]) => us.map((u) => u.name).join(', ');
    const added = found.filter((u) => u.teamId !== team.id);
    const removed = before.filter((u) => !want.has(u.id));
    return [added.length && `added ${names(added)}`, removed.length && `removed ${names(removed)}`].filter(Boolean).join('; ');
  }

  private async managerOf(tx: Repos, id: string | null | undefined): Promise<User | null> {
    if (!id) return null;
    const u = await tx.users.getById(id);
    if (!u || u.status !== 'Active') throw validationFailed('Invalid input', [{ path: 'managerId', message: 'Pick an active user' }]);
    return u;
  }

  async create(by: SignedIn, input: TeamInput): Promise<TeamView> {
    return this.unique(() =>
      this.data.uow.run(async (tx) => {
        const at = isoNow(this.clock);
        const manager = await this.managerOf(tx, input.managerId);
        const team = await tx.teams.create({ id: newId(), name: input.name, managerId: manager?.id ?? null, createdBy: by.user.id, createdAt: at, updatedAt: at });
        const members = await this.setMembers(tx, team, input.memberIds, at);
        await this.activity.record(tx, actorOf(by.user), { action: 'Create', entityType: 'team', entityId: team.id, details: `Added team ${team.name}${manager ? `, managed by ${manager.name}` : ''}${members ? `: ${members}` : ''}` });
        return (await this.views([team], tx))[0]!;
      }),
    );
  }

  async update(by: SignedIn, id: string, input: Partial<TeamInput>): Promise<TeamView> {
    return this.unique(() =>
      this.data.uow.run(async (tx) => {
        const before = await tx.teams.getById(id);
        if (!before) throw notFound('Team');
        const at = isoNow(this.clock);
        const newManager = input.managerId !== undefined && (input.managerId || null) !== before.managerId;
        const manager = newManager ? await this.managerOf(tx, input.managerId) : null;
        const team = (await tx.teams.update(id, { ...(input.name !== undefined ? { name: input.name } : {}), ...(newManager ? { managerId: manager?.id ?? null } : {}), updatedAt: at }))!;
        const notes = [
          team.name !== before.name && `renamed from ${before.name}`,
          newManager && (manager ? `managed by ${manager.name}` : 'no manager'),
          input.memberIds !== undefined && (await this.setMembers(tx, team, input.memberIds, at)),
        ].filter(Boolean);
        if (notes.length) await this.activity.record(tx, actorOf(by.user), { action: 'Edit', entityType: 'team', entityId: id, details: `Team ${team.name}: ${notes.join('; ')}` });
        return (await this.views([team], tx))[0]!;
      }),
    );
  }

  /** The members stay, without a team: those on "their team's records" then see only their own. */
  async remove(by: SignedIn, id: string): Promise<void> {
    await this.data.uow.run(async (tx) => {
      const team = await tx.teams.getById(id);
      if (!team) throw notFound('Team');
      const at = isoNow(this.clock);
      const members = await tx.users.listByTeams([id]);
      for (const u of members) await tx.users.update(u.id, { teamId: null, updatedAt: at });
      await tx.teams.softDelete(id, at);
      await this.activity.record(tx, actorOf(by.user), { action: 'Delete', entityType: 'team', entityId: id, details: `Deleted team ${team.name} (${members.length} member${members.length === 1 ? '' : 's'})` });
    });
  }

  // ── Permissions per user ──────────────────────────────────────────

  /** The user, if `by` manages users or manages their team. Otherwise it doesn't exist for them. */
  private async target(tx: Repos, by: SignedIn, id: string): Promise<User> {
    const u = await tx.users.getById(id);
    if (!u) throw notFound('User');
    if (mayManageUsers(by)) return u;
    if (!u.teamId || !(await this.managed(by.user.id, tx)).some((t) => t.id === u.teamId)) throw forbidden('not_your_team', 'You can only set permissions for members of a team you manage');
    return u;
  }

  private async lockedWhy(by: SignedIn, u: User): Promise<string | null> {
    if (u.role === 'superadmin') return 'Super Admin always has every permission';
    if (u.id === by.user.id) return 'You can’t change your own permissions';
    if (!mayManageUsers(by) && (await this.permissions.effectiveFor(u)).pages.includes('users')) return 'An admin sets the permissions of someone who manages users';
    if (mayManageUsers(by) && !by.permissions.actions.includes('edit') && by.user.role !== 'superadmin') return 'You can see users but not edit them';
    return null;
  }

  /** What the role gives this user (Users only with the whole-organisation view). */
  private roleSet(u: User) {
    return this.permissions.effectiveFor({ role: u.role, viewLevel: u.viewLevel, permissions: null });
  }

  /** Keys `by` may give or take away for `u`. Managing users needs the whole-organisation view. */
  private grantable(by: SignedIn, u: User): PermissionSet {
    const set = normalizePermissionSet(by.user.role === 'superadmin' ? FULL_PERMISSIONS : by.permissions);
    return u.viewLevel === 'organisation' ? set : { ...set, pages: set.pages.filter((p) => p !== 'users') };
  }

  private async permissionsView(by: SignedIn, u: User): Promise<UserPermissionsView> {
    const locked = await this.lockedWhy(by, u);
    const [permissions, role] = await Promise.all([this.permissions.effectiveFor(u), this.roleSet(u)]);
    return { user: toPublicUser(u), permissions, role, own: u.permissions !== null, grantable: locked ? NO_PERMISSIONS : this.grantable(by, u), locked };
  }

  async getPermissions(by: SignedIn, id: string): Promise<UserPermissionsView> {
    return this.permissionsView(by, await this.target(this.data.repos, by, id));
  }

  /**
   * Gives a user their own permissions; null = back to the role's. Keys the signed-in user doesn't have themselves stay
   * as they were, whatever was sent. A set equal to the role's is stored as "same as the role", so it follows it again.
   */
  async setPermissions(by: SignedIn, id: string, requested: PermissionSet | null): Promise<UserPermissionsView> {
    const updated = await this.data.uow.run(async (tx) => {
      const u = await this.target(tx, by, id);
      const locked = await this.lockedWhy(by, u);
      if (locked) throw conflict('permissions_locked', locked);
      const [before, role] = await Promise.all([this.permissions.effectiveFor(u), this.roleSet(u)]);
      const may = this.grantable(by, u);
      const want = requested ?? role;
      const merge = <K extends string>(b: K[], w: K[], m: K[]) => [...b.filter((k) => !m.includes(k) || w.includes(k)), ...w.filter((k) => m.includes(k) && !b.includes(k))];
      const next = normalizePermissionSet({ pages: merge(before.pages, want.pages, may.pages), actions: merge(before.actions, want.actions, may.actions), widgets: merge(before.widgets, want.widgets, may.widgets) });
      const own = samePermissions(next, role) ? null : next;
      if (samePermissions(next, before) && (own === null) === (u.permissions === null)) return u;
      const row = (await tx.users.update(id, { permissions: own, updatedAt: isoNow(this.clock) }))!;
      await this.activity.record(tx, actorOf(by.user), { action: 'PermissionChange', entityType: 'user', entityId: id, details: `${own ? 'Own permissions' : 'Permissions back to the role'} for ${u.username}: ${describeDiff(before, next)}` });
      return row;
    });
    return this.permissionsView(by, updated);
  }
}
