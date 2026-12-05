// Stock module on PostgreSQL: SKU groups, issue / receipt slips, opening entries and reclassifications.
// The API nests each SKU as { groupId, thick, sku }; the tables keep them flat (from_group_id, from_thick, from_sku…).
import type { OpeningEntry, Reclass, SkuGroup, SkuRef, SlipFilters, StockSlip } from '../../contracts/stock';
import type { NewRow } from '../masters';
import type { ReclassRepo, SkuGroupRepo, StockOpeningRepo, StockSlipRepo } from '../stock';
import type { ListQuery } from '../types';
import { listPage, mapUnique, PgSoftTable, type Db } from './db';

const AUDIT = ['created_by', 'created_at', 'updated_at', 'deleted_at'];

export class PgSkuGroupRepo extends PgSoftTable<SkuGroup> implements SkuGroupRepo {
  constructor(db: Db) {
    super(db, 'sk_groups', ['id', 'prefix', 'label', 'family', 'dept', 'size', 'grade', 'unit', 'thicknesses', 'sort_order', ...AUDIT], 'sku_groups', { sk_groups_prefix_uq: 'prefix' }, ['thicknesses']);
  }

  async getByPrefix(prefix: string) {
    const sql = this.db();
    const [g] = await sql<SkuGroup[]>`SELECT ${sql(this.cols)} FROM sk_groups WHERE deleted_at IS NULL AND norm_name(prefix) = norm_name(${prefix})`;
    return g ?? null;
  }

  override async listAll() {
    const sql = this.db();
    return [...(await sql<SkuGroup[]>`SELECT ${sql(this.cols)} FROM sk_groups WHERE deleted_at IS NULL ORDER BY sort_order, prefix::text COLLATE natural_ci, created_at, id`)];
  }
}

type Flat = Record<string, unknown>;
const flatRef = (side: 'from' | 'to' | 'item', r: SkuRef, prefix = side === 'item' ? '' : side) =>
  prefix ? { [`${prefix}GroupId`]: r.groupId, [`${prefix}Thick`]: r.thick, [`${prefix}Sku`]: r.sku } : { groupId: r.groupId, thick: r.thick, sku: r.sku };
const nestRef = (row: Flat, prefix: string): SkuRef =>
  prefix ? { groupId: row[`${prefix}GroupId`] as string, thick: row[`${prefix}Thick`] as string | null, sku: row[`${prefix}Sku`] as string } : { groupId: row.groupId as string, thick: row.thick as string | null, sku: row.sku as string };
const strip = (row: Flat, prefixes: string[]) => {
  const out = { ...row };
  for (const p of prefixes) for (const k of ['GroupId', 'Thick', 'Sku']) delete out[p ? `${p}${k}` : k[0]!.toLowerCase() + k.slice(1)];
  return out;
};

/** Shared get / listAll / create / soft delete for the three movement tables. */
abstract class PgMovementTable<T extends { id: string; date: string }> {
  protected abstract readonly table: string;
  protected abstract readonly cols: string[];
  protected abstract readonly entity: string;
  protected abstract readonly uniqueNo: Record<string, [string, string]>;
  protected abstract toRow(row: NewRow<T>): Flat;
  protected abstract fromRow(row: Flat): T;

  constructor(protected readonly db: Db) {}

  async getById(id: string) {
    const sql = this.db();
    const [r] = await sql<Flat[]>`SELECT ${sql(this.cols)} FROM ${sql(this.table)} WHERE id = ${id} AND deleted_at IS NULL`;
    return r ? this.fromRow(r) : null;
  }

  /** Oldest first: date, then when entered. */
  async listAll() {
    const sql = this.db();
    return (await sql<Flat[]>`SELECT ${sql(this.cols)} FROM ${sql(this.table)} WHERE deleted_at IS NULL ORDER BY date, created_at, id`).map((r) => this.fromRow(r));
  }

  async create(row: NewRow<T>) {
    const sql = this.db();
    try {
      const [r] = await sql<Flat[]>`INSERT INTO ${sql(this.table)} ${sql(this.toRow(row) as Record<string, never>)} RETURNING ${sql(this.cols)}`;
      return this.fromRow(r!);
    } catch (err) {
      throw mapUnique(err, { [`${this.table}_pkey`]: [this.entity, 'id'], ...this.uniqueNo });
    }
  }

  async softDelete(id: string, at: string) {
    const sql = this.db();
    return (await sql`UPDATE ${sql(this.table)} SET deleted_at = ${at}, updated_at = ${at} WHERE id = ${id} AND deleted_at IS NULL`).count > 0;
  }
}

const SIDES = ['from_group_id', 'from_thick', 'from_sku', 'to_group_id', 'to_thick', 'to_sku'];

export class PgStockSlipRepo extends PgMovementTable<StockSlip> implements StockSlipRepo {
  protected readonly table = 'sk_slips';
  protected readonly cols = ['id', 'type', 'slip_no', 'date', ...SIDES, 'qty', 'batch', 'ref_no', 'shift', 'remarks', ...AUDIT];
  protected readonly entity = 'stock_slips';
  protected readonly uniqueNo: Record<string, [string, string]> = { sk_slips_no_uq: ['stock_slips', 'slipNo'] };

  protected toRow({ from, to, ...rest }: NewRow<StockSlip>) {
    return { ...rest, ...flatRef('from', from), ...flatRef('to', to) };
  }

  protected fromRow(r: Flat) {
    return { ...strip(r, ['from', 'to']), from: nestRef(r, 'from'), to: nestRef(r, 'to') } as StockSlip;
  }

  /** `q` searches slip no., batch, ref no., remarks and both SKUs; `sku` matches either leg. */
  async list(query: ListQuery<SlipFilters>) {
    const page = await listPage<Flat>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['slip_no', 'batch', 'ref_no', 'remarks', 'from_sku', 'to_sku'],
      sortable: { createdAt: { col: 'created_at' }, date: { col: 'date' }, slipNo: { col: 'slip_no', text: true }, qty: { col: 'qty' } },
      defaultSort: '-createdAt',
      filters: {
        type: 'type',
        from: (sql, v) => sql`date >= ${String(v)}::date`,
        to: (sql, v) => sql`date <= ${String(v)}::date`,
        sku: (sql, v) => sql`(from_sku = ${String(v)} OR to_sku = ${String(v)})`,
      },
    });
    return { total: page.total, rows: page.rows.map((r) => this.fromRow(r)) };
  }
}

export class PgStockOpeningRepo extends PgMovementTable<OpeningEntry> implements StockOpeningRepo {
  protected readonly table = 'sk_opening';
  protected readonly cols = ['id', 'date', 'group_id', 'thick', 'sku', 'qty', 'note', ...AUDIT];
  protected readonly entity = 'stock_opening';
  protected readonly uniqueNo: Record<string, [string, string]> = {};

  protected toRow({ item, ...rest }: NewRow<OpeningEntry>) {
    return { ...rest, ...flatRef('item', item) };
  }

  protected fromRow(r: Flat) {
    return { ...strip(r, ['']), item: nestRef(r, '') } as OpeningEntry;
  }
}

export class PgReclassRepo extends PgMovementTable<Reclass> implements ReclassRepo {
  protected readonly table = 'sk_reclass';
  protected readonly cols = ['id', 'str_no', 'date', 'scenario', ...SIDES, 'qty', 'reason', 'ref', ...AUDIT];
  protected readonly entity = 'stock_reclass';
  protected readonly uniqueNo: Record<string, [string, string]> = { sk_reclass_no_uq: ['stock_reclass', 'strNo'] };

  protected toRow({ from, to, ...rest }: NewRow<Reclass>) {
    return { ...rest, ...flatRef('from', from), ...flatRef('to', to) };
  }

  protected fromRow(r: Flat) {
    return { ...strip(r, ['from', 'to']), from: nestRef(r, 'from'), to: nestRef(r, 'to') } as Reclass;
  }
}
