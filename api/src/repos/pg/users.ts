import type { Role } from '../../domain/access';
import type { ListQuery } from '../types';
import type { NewUser, User, UserFilters, UserPatch, UserRepo, UserRoleStatusCount } from '../users';
import type { Sql } from './client';
import { listPage, mapUnique, type Db } from './db';

const COLS = ['id', 'username', 'name', 'email', 'phone', 'department', 'role', 'status', 'view_level', 'team_id', 'permissions', 'password_hash', 'created_by', 'created_at', 'updated_at', 'deleted_at'];
const UNIQUE = { users_username_uq: ['users', 'username'], users_pkey: ['users', 'id'] } as Record<string, [string, string]>;

/** `permissions` is jsonb. */
const encode = (sql: Sql, row: Partial<User>) => (row.permissions ? { ...row, permissions: sql.json(row.permissions as never) } : row) as Record<string, never>;

export class PgUserRepo implements UserRepo {
  constructor(private readonly db: Db) {}

  async getById(id: string) {
    const sql = this.db();
    const [u] = await sql<User[]>`SELECT ${sql(COLS)} FROM users WHERE id = ${id} AND deleted_at IS NULL`;
    return u ?? null;
  }

  async getByIds(ids: string[]) {
    if (!ids.length) return [];
    const sql = this.db();
    return [...(await sql<User[]>`SELECT ${sql(COLS)} FROM users WHERE id IN ${sql(ids)} AND deleted_at IS NULL`)];
  }

  async listActiveByRoles(roles: Role[]) {
    if (!roles.length) return [];
    const sql = this.db();
    return [...(await sql<User[]>`SELECT ${sql(COLS)} FROM users WHERE status = 'Active' AND role IN ${sql(roles)} AND deleted_at IS NULL ORDER BY name COLLATE natural_ci, created_at, id`)];
  }

  async listActive() {
    const sql = this.db();
    return [...(await sql<User[]>`SELECT ${sql(COLS)} FROM users WHERE status = 'Active' AND deleted_at IS NULL ORDER BY name COLLATE natural_ci, created_at, id`)];
  }

  async listByTeams(teamIds: string[], { everyone = false }: { everyone?: boolean } = {}) {
    if (!teamIds.length) return [];
    const sql = this.db();
    return [...(await sql<User[]>`SELECT ${sql(COLS)} FROM users WHERE team_id IN ${sql(teamIds)} ${everyone ? sql`` : sql`AND deleted_at IS NULL`} ORDER BY name COLLATE natural_ci, created_at, id`)];
  }

  async getByUsername(username: string) {
    const sql = this.db();
    const [u] = await sql<User[]>`SELECT ${sql(COLS)} FROM users WHERE username = ${username} AND deleted_at IS NULL`;
    return u ?? null;
  }

  list(query: ListQuery<UserFilters>) {
    return listPage<User>(this.db(), query, {
      from: 'users',
      columns: COLS,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['username', 'name', 'email', 'phone', 'department'],
      sortable: { username: { col: 'username', text: true }, name: { col: 'name', text: true }, role: { col: 'role', text: true }, status: { col: 'status', text: true }, createdAt: { col: 'created_at' } },
      defaultSort: 'name',
      filters: { role: 'role', status: 'status', viewLevel: 'view_level', teamId: 'team_id' },
    });
  }

  async create(user: NewUser) {
    const sql = this.db();
    try {
      const [u] = await sql<User[]>`INSERT INTO users ${sql(encode(sql, user))} RETURNING ${sql(COLS)}`;
      return u!;
    } catch (err) {
      throw mapUnique(err, UNIQUE);
    }
  }

  async update(id: string, patch: UserPatch) {
    const sql = this.db();
    const keys = Object.keys(patch).filter((k) => patch[k as keyof UserPatch] !== undefined) as (keyof UserPatch)[];
    try {
      const [u] = await sql<User[]>`UPDATE users SET ${sql(encode(sql, patch), ...keys)} WHERE id = ${id} AND deleted_at IS NULL RETURNING ${sql(COLS)}`;
      return u ?? null;
    } catch (err) {
      throw mapUnique(err, UNIQUE);
    }
  }

  async softDelete(id: string, at: string) {
    const sql = this.db();
    return (await sql`UPDATE users SET deleted_at = ${at}, updated_at = ${at} WHERE id = ${id} AND deleted_at IS NULL`).count > 0;
  }

  async countByRoleAndStatus() {
    const sql = this.db();
    return [...(await sql<UserRoleStatusCount[]>`SELECT role, status, count(*) AS count FROM users WHERE deleted_at IS NULL GROUP BY role, status`)];
  }
}
