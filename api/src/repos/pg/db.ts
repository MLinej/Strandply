// Shared pieces of the PostgreSQL repos: the current connection or transaction, unique-violation mapping,
// list queries with the same search / filter / sort / paging rules as memory/list.ts, and the soft-delete table.
import { AsyncLocalStorage } from 'node:async_hooks';
import type postgres from 'postgres';
import { HttpError } from '../../lib/errors';
import { normalizePaging, UniqueViolationError, type ListQuery, type ListResult } from '../types';
import type { Sql } from './client';

export type Fragment = postgres.PendingQuery<postgres.Row[]>;

/** The open transaction of the current unit of work, if any (Node and Workers both have AsyncLocalStorage). */
export const currentTx = new AsyncLocalStorage<Sql>();

/** Repos run every query through this: inside uow.run it is the transaction, otherwise the pool. */
export type Db = () => Sql;

/** Runs `fn` in the open transaction, or in a new one when there is none (for repo methods that write several rows). */
export function atomic<T>(db: Db, fn: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = db();
  if (currentTx.getStore()) return fn(sql);
  return sql.begin((tx) => currentTx.run(tx as unknown as Sql, () => fn(tx as unknown as Sql))) as Promise<T>;
}

/**
 * A date bound for SQL. Services ask for "everything" as 0000-01-01 … 9999-12-31, which compares fine as text
 * (memory) but PostgreSQL has no year 0: anything before 0001-01-01 means "from the start".
 */
export const dateBound = (d: string) => (d < '0001-01-01' ? '0001-01-01' : d);

/** Maps a unique-index violation to UniqueViolationError(entity, field) by constraint name; other errors pass through. */
export function mapUnique(err: unknown, constraints: Record<string, [entity: string, field: string]>): unknown {
  const e = err as { code?: string; constraint_name?: string; table_name?: string };
  if (e?.code !== '23505') return err;
  const hit = e.constraint_name ? constraints[e.constraint_name] : undefined;
  return hit ? new UniqueViolationError(hit[0], hit[1]) : new UniqueViolationError(e.table_name ?? 'unknown', e.constraint_name ?? 'unknown');
}

export const and = (sql: Sql, parts: Fragment[]) => (parts.length ? parts.reduce((a, b) => sql`${a} AND ${b}`) : sql`TRUE`);
const or = (sql: Sql, parts: Fragment[]) => sql`(${parts.reduce((a, b) => sql`${a} OR ${b}`)})`;
/** Case-insensitive substring match, like the memory backend's search. */
export const contains = (sql: Sql, col: string, q: string) => sql`strpos(lower(${sql(col)}::text), lower(${q})) > 0`;

/** The column is one of `ids`, sent as one array parameter (so thousands of ids are fine). */
export const anyOf = (sql: Sql, col: string, ids: string[]) => sql`${sql(col)} = ANY(${ids}::text[])`;

export interface ListSpec {
  /** A table name, or a FROM clause with joins. */
  from: string | ((sql: Sql) => Fragment);
  /** Column names, or a select list. */
  columns: string[] | ((sql: Sql) => Fragment);
  /** Conditions every row must meet (e.g. deleted_at IS NULL). */
  where?: (sql: Sql) => Fragment[];
  /** Columns searched by `q`. */
  search: string[];
  /** Further `q` matches, ORed with the columns (e.g. an EXISTS over child rows). */
  searchExtra?: (sql: Sql, q: string) => Fragment[];
  /** Sort keys (the API's field names) → column; `text` sorts with natural_ci. */
  sortable: Record<string, { col: string; text?: boolean }>;
  /** Same syntax as ListQuery.sort. */
  defaultSort: string;
  /** Filter keys → column (equal-to) or a condition builder. Keys not listed are ignored. */
  filters: Record<string, string | ((sql: Sql, value: unknown) => Fragment)>;
  /** The row's id column, for `only`. Default id. */
  idCol?: string;
  /** Tie-breakers after the sort column, in the sort's direction. Default created_at, id. */
  tiebreak?: string[];
}

/** The WHERE condition for q and the filters (no sorting or paging): shared by lists and their tab counts. */
export function listWhere(sql: Sql, query: Pick<ListQuery<object>, 'q' | 'filters' | 'only'>, spec: Pick<ListSpec, 'where' | 'search' | 'searchExtra' | 'filters' | 'idCol'>): Fragment {
  const conds = [...(spec.where?.(sql) ?? [])];
  if (query.only) conds.push(anyOf(sql, spec.idCol ?? 'id', query.only));
  const q = query.q?.trim();
  if (q) {
    const hits = [...spec.search.map((c) => contains(sql, c, q)), ...(spec.searchExtra?.(sql, q) ?? [])];
    if (hits.length) conds.push(or(sql, hits));
  }
  for (const [key, value] of Object.entries(query.filters ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    const f = spec.filters[key];
    if (!f) continue;
    // Several values: a row passes if it matches any of them. A filter named …Ids takes its whole list as one value.
    if (typeof f !== 'string' && key.endsWith('Ids')) {
      conds.push(f(sql, value));
      continue;
    }
    const values: unknown[] = Array.isArray(value) ? value : [value];
    if (!values.length) continue;
    const one = (v: unknown) => (typeof f === 'string' ? sql`${sql(f)} = ${v as string}` : f(sql, v));
    conds.push(values.length === 1 ? one(values[0]) : or(sql, values.map(one)));
  }
  return and(sql, conds);
}

const fromOf = (sql: Sql, spec: ListSpec) => (typeof spec.from === 'string' ? sql`${sql(spec.from)}` : spec.from(sql));

/** Search, filter, sort and paginate in SQL. Nulls sort last ascending and first descending, as in memory. */
export async function listPage<T>(sql: Sql, query: ListQuery<object>, spec: ListSpec): Promise<ListResult<T>> {
  const parse = (s: string) => (s.startsWith('-') ? { field: s.slice(1), desc: true } : { field: s, desc: false });
  let sort = parse(query.sort ?? spec.defaultSort);
  if (!spec.sortable[sort.field]) sort = parse(spec.defaultSort);
  const s = spec.sortable[sort.field]!;
  const dir = sort.desc ? sql`DESC` : sql`ASC`;
  const order = [s.text ? sql`${sql(s.col)}::text COLLATE natural_ci ${dir}` : sql`${sql(s.col)} ${dir}`, ...(spec.tiebreak ?? ['created_at', 'id']).map((c) => sql`${sql(c)} ${dir}`)].reduce((a, b) => sql`${a}, ${b}`);
  const { page, pageSize } = normalizePaging(query);
  const where = listWhere(sql, query, spec);
  const from = fromOf(sql, spec);
  const cols = typeof spec.columns === 'function' ? spec.columns(sql) : sql`${sql(spec.columns)}`;
  const rows = await sql`SELECT ${cols}, count(*) OVER () AS total_count FROM ${from} WHERE ${where} ORDER BY ${order} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`;
  const total = rows.length ? Number(rows[0]!.totalCount) : page > 1 ? Number((await sql`SELECT count(*) AS n FROM ${fromOf(sql, spec)} WHERE ${listWhere(sql, query, spec)}`)[0]!.n) : 0;
  return { total, rows: rows.map(({ totalCount: _t, ...r }) => r as T) };
}

type SoftRow = { id: string; deletedAt: string | null; updatedAt: string };

/** ISO-8601 UTC text for a timestamptz inside JSON (the API's timestamp format). */
export const isoJson = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const snake = (s: string) => s.replace(/([A-Z])/g, '_$1').toLowerCase();

/**
 * Rows of another table that belong to a parent row and travel with it as an array field (invoice lines, linked
 * ids, documents). Read as one JSON array; written by replacing them all whenever the field is in a create or patch.
 */
export interface ChildSpec {
  /** The parent's array field. */
  field: string;
  table: string;
  /** Column holding the parent id. */
  fk: string;
  /** For an array of plain values: the column holding each value. */
  scalar?: string;
  /** For an array of objects: JSON key → column or SQL expression (static code only). */
  map?: Record<string, string>;
  /** ORDER BY inside the array. */
  order: string;
  /** The child row to insert for item `i` of the array. */
  toRow: (parentId: string, item: never, i: number) => Record<string, unknown>;
  /**
   * Children with their own id (camelCase field) are updated in place, and only those no longer listed are
   * removed, so rows other tables point at (GRN lines → MRN lines) keep their identity. Without it they are
   * replaced wholesale.
   */
  key?: string;
  /** Extra condition on which child rows are read (static SQL), e.g. `removed_at IS NULL`. */
  where?: string;
  /** Writes the children instead of the default replace / upsert (for rows with history that must not be deleted). */
  write?: (sql: Sql, parentId: string, items: never[]) => Promise<void>;
}

/**
 * get / listAll / create / update / soft delete for a table keyed by `id` with deleted_at — the PostgreSQL twin of
 * memory/crud.ts SoftTable. Field names map to columns by camelCase ↔ snake_case; `children` fields live in their
 * own tables.
 */
export class PgSoftTable<T extends SoftRow> {
  protected readonly unique: Record<string, [string, string]>;
  private readonly childFields: Set<string>;

  constructor(
    protected readonly db: Db,
    protected readonly table: string,
    /** The parent table's columns returned (snake_case). */
    protected readonly cols: string[],
    protected readonly entity: string,
    /** Unique index name → field reported in UniqueViolationError. */
    unique: Record<string, string> = {},
    /** Fields stored as jsonb. */
    protected readonly jsonFields: string[] = [],
    protected readonly children: ChildSpec[] = [],
  ) {
    this.unique = { [`${table}_pkey`]: [entity, 'id'], ...Object.fromEntries(Object.entries(unique).map(([k, f]) => [k, [entity, f] as [string, string]])) };
    this.childFields = new Set(children.map((c) => c.field));
  }

  /** The select list: parent columns plus one JSON array per child field. */
  selectList(sql: Sql): Fragment {
    const extra = this.children
      .map((c) => {
        const value = c.scalar ?? `json_build_object(${Object.entries(c.map ?? {}).map(([k, v]) => `'${k}', ${v}`).join(', ')})`;
        return `, coalesce((SELECT json_agg(${value} ORDER BY ${c.order}) FROM ${c.table} WHERE ${c.fk} = ${this.table}.id${c.where ? ` AND ${c.where}` : ''}), '[]'::json) AS ${snake(c.field)}`;
      })
      .join('');
    return extra ? sql`${sql(this.cols)}${sql.unsafe(extra)}` : sql`${sql(this.cols)}`;
  }

  /** Wraps jsonb fields so they are sent as JSON, and leaves out child fields. */
  protected encode(sql: Sql, row: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) if (!this.childFields.has(k)) out[k] = this.jsonFields.includes(k) && v !== undefined ? sql.json(v as never) : v;
    return out;
  }

  /** Replaces the child rows of `id` for every child field present in `row`. */
  private async writeChildren(sql: Sql, id: string, row: Record<string, unknown>) {
    for (const c of this.children) {
      const items = row[c.field] as unknown[] | undefined;
      if (items === undefined) continue;
      if (c.write) {
        await c.write(sql, id, items as never[]);
        continue;
      }
      const rows = items.map((it, i) => c.toRow(id, it as never, i));
      if (!c.key) {
        await sql`DELETE FROM ${sql(c.table)} WHERE ${sql(c.fk)} = ${id}`;
        if (rows.length) await sql`INSERT INTO ${sql(c.table)} ${sql(rows as Record<string, never>[])}`;
        continue;
      }
      const keyCol = snake(c.key);
      const keep = rows.map((r) => String(r[c.key!]));
      await sql`DELETE FROM ${sql(c.table)} WHERE ${sql(c.fk)} = ${id} ${keep.length ? sql`AND ${sql(keyCol)} NOT IN ${sql(keep)}` : sql``}`;
      if (!rows.length) continue;
      const set = Object.keys(rows[0]!).map(snake).filter((col) => col !== keyCol).map((col) => `${col} = EXCLUDED.${col}`).join(', ');
      await sql`INSERT INTO ${sql(c.table)} ${sql(rows as Record<string, never>[])} ON CONFLICT (${sql(keyCol)}) DO UPDATE SET ${sql.unsafe(set)}`;
    }
  }

  async getById(id: string): Promise<T | null> {
    const sql = this.db();
    const [r] = await sql<T[]>`SELECT ${this.selectList(sql)} FROM ${sql(this.table)} WHERE id = ${id} AND deleted_at IS NULL`;
    return r ?? null;
  }

  /** Every live row, oldest first. */
  async listAll(): Promise<T[]> {
    const sql = this.db();
    return [...(await sql<T[]>`SELECT ${this.selectList(sql)} FROM ${sql(this.table)} WHERE deleted_at IS NULL ORDER BY created_at, id`)];
  }

  async create(row: Omit<T, 'deletedAt'>): Promise<T> {
    const r = row as Record<string, unknown>;
    try {
      if (!this.children.length) {
        const sql = this.db();
        const [out] = await sql<T[]>`INSERT INTO ${sql(this.table)} ${sql(this.encode(sql, r))} RETURNING ${sql(this.cols)}`;
        return out!;
      }
      return await atomic(this.db, async (sql) => {
        await sql`INSERT INTO ${sql(this.table)} ${sql(this.encode(sql, r))}`;
        await this.writeChildren(sql, String(r.id), r);
        return (await this.getById(String(r.id)))!;
      });
    } catch (err) {
      throw mapUnique(err, this.unique);
    }
  }

  async update(id: string, patch: Partial<T> & { updatedAt: string }): Promise<T | null> {
    const p = patch as Record<string, unknown>;
    try {
      return await atomic(this.db, async (sql) => {
        const enc = this.encode(sql, p);
        const keys = Object.keys(enc).filter((k) => enc[k] !== undefined);
        const hit = await sql`UPDATE ${sql(this.table)} SET ${sql(enc as Record<string, never>, ...keys)} WHERE id = ${id} AND deleted_at IS NULL RETURNING id`;
        if (!hit.length) return null;
        await this.writeChildren(sql, id, p);
        return this.getById(id);
      });
    } catch (err) {
      throw mapUnique(err, this.unique);
    }
  }

  async softDelete(id: string, at: string): Promise<boolean> {
    const sql = this.db();
    return (await sql`UPDATE ${sql(this.table)} SET deleted_at = ${at}, updated_at = ${at} WHERE id = ${id} AND deleted_at IS NULL`).count > 0;
  }
}

/** Stand-in for a repo not moved to PostgreSQL yet: any call fails with a clear message (shown on the page). */
export function notOnPostgresYet(name: string): unknown {
  return new Proxy(
    {},
    {
      get: (_t, prop) =>
        typeof prop === 'symbol' || prop === 'then'
          ? undefined
          : () => {
              throw new HttpError(503, 'not_on_database_yet', `This part of the ERP (${name}) is not connected to the database yet.`);
            },
    },
  );
}
