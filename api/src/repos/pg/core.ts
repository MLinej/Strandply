// Sessions, role permissions, activity log, settings and document counters on PostgreSQL.
import { BUILTIN_ROLES, type Role } from '../../domain/access';
import type { Setting } from '../../contracts/sampletrack';
import type { ActivityEntry, ActivityFilters, ActivityRepo } from '../activity';
import type { RolePermissionRepo, RolePermissionsRow } from '../role-permissions';
import type { Session, SessionRepo } from '../sessions';
import type { SettingsRepo } from '../settings';
import type { ListQuery } from '../types';
import type { NumberColumn } from '../../domain/numbering';
import type { CounterRepo, NumberedRecord } from '../workflow';
import { anyOf, listPage, mapUnique, type Db } from './db';

export class PgSessionRepo implements SessionRepo {
  constructor(private readonly db: Db) {}

  async create(session: Session) {
    const sql = this.db();
    try {
      await sql`INSERT INTO sessions ${sql(session)}`;
      return { ...session };
    } catch (err) {
      throw mapUnique(err, { sessions_token_hash_uq: ['sessions', 'tokenHash'], sessions_pkey: ['sessions', 'id'] });
    }
  }

  async getByTokenHash(tokenHash: string) {
    const sql = this.db();
    const [s] = await sql<Session[]>`SELECT id, user_id, token_hash, created_at, last_seen_at, expires_at, ip, user_agent FROM sessions WHERE token_hash = ${tokenHash}`;
    return s ?? null;
  }

  async touch(id: string, lastSeenAt: string) {
    const sql = this.db();
    await sql`UPDATE sessions SET last_seen_at = ${lastSeenAt} WHERE id = ${id}`;
  }

  async delete(id: string) {
    const sql = this.db();
    await sql`DELETE FROM sessions WHERE id = ${id}`;
  }

  async deleteByUser(userId: string) {
    const sql = this.db();
    return (await sql`DELETE FROM sessions WHERE user_id = ${userId}`).count;
  }
}

const RP_COLS = ['role', 'label', 'permissions', 'locked', 'created_at', 'updated_at', 'updated_by'];

export class PgRolePermissionRepo implements RolePermissionRepo {
  constructor(private readonly db: Db) {}

  async listAll() {
    const sql = this.db();
    return [...(await sql<RolePermissionsRow[]>`SELECT ${sql(RP_COLS)} FROM st_role_permissions WHERE deleted_at IS NULL
      ORDER BY array_position(${BUILTIN_ROLES as unknown as string[]}::text[], role) NULLS LAST, lower(coalesce(label, role))`)];
  }

  async get(role: Role) {
    const sql = this.db();
    const [r] = await sql<RolePermissionsRow[]>`SELECT ${sql(RP_COLS)} FROM st_role_permissions WHERE role = ${role} AND deleted_at IS NULL`;
    return r ?? null;
  }

  /** A replace keeps the original createdAt. */
  async upsert(row: RolePermissionsRow) {
    const sql = this.db();
    const [r] = await sql<RolePermissionsRow[]>`
      INSERT INTO st_role_permissions (role, label, permissions, locked, created_at, updated_at, updated_by)
      VALUES (${row.role}, ${row.label}, ${sql.json(row.permissions as never)}, ${row.locked}, ${row.createdAt}, ${row.updatedAt}, ${row.updatedBy})
      ON CONFLICT (role) DO UPDATE SET label = EXCLUDED.label, permissions = EXCLUDED.permissions, locked = EXCLUDED.locked,
        updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by, deleted_at = NULL
      RETURNING ${sql(RP_COLS)}`;
    return r!;
  }

  async remove(role: Role, at: string) {
    const sql = this.db();
    return (await sql`UPDATE st_role_permissions SET deleted_at = ${at}, updated_at = ${at} WHERE role = ${role} AND deleted_at IS NULL`).count > 0;
  }
}

const ACT_COLS = ['id', 'user_id', 'user_name', 'user_role', 'action', 'entity_type', 'entity_id', 'details', 'created_at'];

export class PgActivityRepo implements ActivityRepo {
  constructor(private readonly db: Db) {}

  async append(entry: ActivityEntry) {
    const sql = this.db();
    await sql`INSERT INTO st_activity_log ${sql({ ...entry, updatedAt: entry.createdAt })}`;
    return { ...entry };
  }

  list(query: ListQuery<ActivityFilters>) {
    return listPage<ActivityEntry>(this.db(), query, {
      from: 'st_activity_log',
      columns: ACT_COLS,
      search: ['details', 'user_name'],
      sortable: { createdAt: { col: 'created_at' }, action: { col: 'action', text: true }, userName: { col: 'user_name', text: true } },
      defaultSort: '-createdAt',
      filters: {
        userId: 'user_id',
        action: 'action',
        entityType: 'entity_type',
        entityId: 'entity_id',
        // A bare YYYY-MM-DD means midnight UTC (every session runs in UTC).
        from: (sql, v) => sql`created_at >= ${String(v)}::timestamptz`,
        to: (sql, v) => sql`created_at < ${String(v)}::timestamptz`,
        visible: (sql, v) => {
          const { types, ids, userIds } = v as ActivityFilters['visible'];
          return sql`(entity_type IS NULL OR NOT ${anyOf(sql, 'entity_type', types)} OR ${anyOf(sql, 'user_id', userIds)} OR ${anyOf(sql, 'entity_id', ids)})`;
        },
        entityPrefix: (sql, v) => sql`starts_with(coalesce(entity_type, ''), ${String(v)})`,
      },
      tiebreak: ['id'],
    });
  }

  async purgeBefore(cutoffIso: string) {
    const sql = this.db();
    return (await sql`DELETE FROM st_activity_log WHERE created_at < ${cutoffIso}`).count;
  }
}

/** Values are stored as JSON text (st_settings.value). */
export class PgSettingsRepo implements SettingsRepo {
  constructor(private readonly db: Db) {}

  async getMany(keys: string[]) {
    if (!keys.length) return {};
    const sql = this.db();
    const rows = await sql<{ key: string; value: string }[]>`SELECT key, value FROM st_settings WHERE key IN ${sql(keys)} AND deleted_at IS NULL`;
    return Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value) as unknown]));
  }

  /** A replace keeps the original createdAt and createdBy. */
  async set(key: string, value: unknown, by: string | null, at: string): Promise<Setting> {
    const sql = this.db();
    const [r] = await sql<Omit<Setting, 'value'>[]>`
      INSERT INTO st_settings (key, value, created_by, created_at, updated_at) VALUES (${key}, ${JSON.stringify(value)}, ${by}, ${at}, ${at})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at, deleted_at = NULL
      RETURNING key, created_by, created_at, updated_at, deleted_at`;
    return { ...r!, value: structuredClone(value) };
  }
}

export class PgCounterRepo implements CounterRepo {
  constructor(private readonly db: Db) {}

  /** The row lock held until the transaction ends means two saves never get the same number, and a rollback gives it back. */
  async next(name: string, at: string) {
    const sql = this.db();
    const [r] = await sql<{ lastValue: number }[]>`
      INSERT INTO st_counters (name, last_value, created_at, updated_at) VALUES (${name}, 1, ${at}, ${at})
      ON CONFLICT (name) DO UPDATE SET last_value = st_counters.last_value + 1, updated_at = EXCLUDED.updated_at
      RETURNING last_value`;
    return r!.lastValue;
  }

  async current(name: string) {
    const sql = this.db();
    const [r] = await sql<{ lastValue: number }[]>`SELECT last_value FROM st_counters WHERE name = ${name}`;
    return r?.lastValue ?? 0;
  }

  async set(name: string, lastValue: number, at: string) {
    const sql = this.db();
    await sql`
      INSERT INTO st_counters (name, last_value, created_at, updated_at) VALUES (${name}, ${lastValue}, ${at}, ${at})
      ON CONFLICT (name) DO UPDATE SET last_value = EXCLUDED.last_value, updated_at = EXCLUDED.updated_at`;
  }

  async used({ pg: [table, column], keepsDeleted }: NumberColumn, nos: string[]) {
    if (!nos.length) return [];
    const sql = this.db();
    const rows = await sql<{ no: string }[]>`
      SELECT lower(${sql(column)}) AS no FROM ${sql(table)}
      WHERE lower(${sql(column)}) IN ${sql(nos.map((n) => n.toLowerCase()))} ${keepsDeleted ? sql`` : sql`AND deleted_at IS NULL`}`;
    const have = new Set(rows.map((r) => r.no));
    return nos.filter((no) => have.has(no.toLowerCase()));
  }

  async numbered({ pg: [table, column] }: NumberColumn) {
    const sql = this.db();
    return [...(await sql<NumberedRecord[]>`SELECT id, ${sql(column)} AS no, to_char(date, 'YYYY-MM-DD') AS date FROM ${sql(table)} WHERE deleted_at IS NULL`)];
  }

  /** In two steps: the unique index is checked row by row, so the old numbers must be out of the way first. */
  async renumber({ pg: [table, column] }: NumberColumn, changes: { id: string; no: string }[]) {
    if (!changes.length) return;
    const sql = this.db();
    const ids = changes.map((c) => c.id);
    await sql`UPDATE ${sql(table)} SET ${sql(column)} = '~' || id WHERE id = ANY(${ids}::text[])`;
    await sql`
      UPDATE ${sql(table)} AS t SET ${sql(column)} = v.no
      FROM unnest(${ids}::text[], ${changes.map((c) => c.no)}::text[]) AS v(id, no) WHERE t.id = v.id`;
  }
}
