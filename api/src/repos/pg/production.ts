// Production module on PostgreSQL: the seven workflow reports (one generic repo, each with its own lines), matt
// weight batches, WIP batches and adjustments.
import { fyEnd, fyStart } from '../../contracts/purchase';
import type { Chipping, Cutting, DocBase, DocFilters, HotPress, HpCharge, LotLine, MattBatch, MattWeight, Mdo, MdoItem, Plan, PlanProduct, ResinUse, Summary, WipAdjustment, WipBatch, WipUse } from '../../contracts/production';
import type { NewRow } from '../masters';
import type { DocPatch, DocRepo, MattBatchRepo, WipAdjustmentRepo, WipBatchRepo } from '../production';
import type { ListQuery } from '../types';
import type { Sql } from './client';
import { listPage, PgSoftTable, type ChildSpec, type Db } from './db';

const AUDIT = ['created_by', 'created_at', 'updated_at', 'deleted_at'];
const DOC = ['id', 'doc_no', 'date', 'wf_state', 'wf_trail', 'remarks'];
const dateFilters = {
  fy: (sql: Sql, v: unknown) => sql`date BETWEEN ${fyStart(String(v))}::date AND ${fyEnd(String(v))}::date`,
  from: (sql: Sql, v: unknown) => sql`date >= ${String(v)}::date`,
  to: (sql: Sql, v: unknown) => sql`date <= ${String(v)}::date`,
};

/** One repo for every workflow report kind; `search` lists the kind's own text columns besides doc_no and remarks. */
export class PgDocRepo<T extends DocBase> extends PgSoftTable<T> implements DocRepo<T> {
  constructor(db: Db, table: string, cols: string[], entity: string, private readonly search: string[], jsonFields: string[] = [], children: ChildSpec[] = []) {
    super(db, table, [...DOC, ...cols, ...AUDIT], entity, { [`${table}_no_uq`]: 'docNo' }, ['wfTrail', ...jsonFields], children);
  }

  list(query: ListQuery<DocFilters>) {
    return listPage<T>(this.db(), query, {
      from: this.table,
      columns: (sql) => this.selectList(sql),
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['doc_no', 'remarks', ...this.search],
      sortable: { date: { col: 'date' }, docNo: { col: 'doc_no', text: true }, createdAt: { col: 'created_at' } },
      defaultSort: '-date',
      filters: { ...dateFilters, wfState: 'wf_state' },
    });
  }

  /** Oldest first: date, then when entered. */
  override async listAll() {
    const sql = this.db();
    return [...(await sql<T[]>`SELECT ${this.selectList(sql)} FROM ${sql(this.table)} WHERE deleted_at IS NULL ORDER BY date, created_at, id`)];
  }
}

const lines = <I>(field: string, table: string, fk: string, map: Record<string, string>, toRow: (parentId: string, item: I, i: number) => Record<string, unknown>): ChildSpec => ({
  field, table, fk, map, order: 'line_no', toRow: toRow as ChildSpec['toRow'],
});

export const pgPlanRepo = (db: Db) =>
  new PgDocRepo<Plan>(db, 'pr_plans', ['shift', 'plan_op', 'matt_wt_kg', 'matts', 'resin_per_matt_kg', 'wet_wood_avail_kg', 'process', 'hotpress_id', 'matt_batch_id', 'cutting_id'], 'production_plans', ['plan_op'], ['process'], [
    lines<PlanProduct>('products', 'pr_plan_products', 'plan_id', { product: 'product', size: 'size', thickness: 'thickness', priority: 'priority', targetBoards: 'target_boards' }, (planId, p, i) => ({ ...p, planId, lineNo: i + 1 })),
  ]);

export const pgHotPressRepo = (db: Db) =>
  new PgDocRepo<HotPress>(db, 'pr_hotpress', ['shift', 'product', 'size', 'thickness', 'operator'], 'hotpress_reports', ['product', 'size', 'operator'], [], [
    lines<HpCharge>('charges', 'pr_hotpress_charges', 'hotpress_id', { label: 'label', pcs: 'pcs', load: 'load_time', unload: 'unload_time', remarks: 'remarks' }, (hotpressId, { load, unload, ...c }, i) => ({
      ...c, loadTime: load, unloadTime: unload, hotpressId, lineNo: i + 1,
    })),
  ]);

export const pgChippingRepo = (db: Db) =>
  new PgDocRepo<Chipping>(db, 'pr_chipping', ['shift', 'operator', 'machine'], 'chipping_reports', ['operator', 'machine'], [], [
    lines<LotLine>('lots', 'pr_chipping_lots', 'chipping_id', { purchaseEntryId: 'purchase_entry_id', lotNo: 'lot_no', qty: 'qty', ratePaise: 'rate_paise', amountPaise: 'amount_paise' }, (chippingId, l, i) => ({ ...l, chippingId, lineNo: i + 1 })),
  ]);

export const pgCuttingRepo = (db: Db) => new PgDocRepo<Cutting>(db, 'pr_cutting', ['shift', 'hotpress_id', 'operator', 'cut_pcs'], 'board_cutting', ['operator']);

export const pgSummaryRepo = (db: Db) =>
  new PgDocRepo<Summary>(
    db,
    'pr_summaries',
    ['product', 'size', 'thickness', 'batch', 'hotpress_id', 'matt_batch_id', 'cutting_id', 'plan_id', 'press_pcs', 'boards', 'board_rej', 'matt_pcs', 'matt_wt_kg', 'matt_rej', 'resin_kg', 'resin_paise', 'dry_wood_kg'],
    'production_summaries',
    ['product', 'size', 'batch'],
    [],
    [
      { field: 'resinIds', table: 'pr_summary_resin', fk: 'summary_id', scalar: 'resin_id', order: 'position', toRow: ((summaryId: string, resinId: string, position: number) => ({ summaryId, resinId, position })) as ChildSpec['toRow'] },
      { field: 'wip', table: 'pr_summary_wip', fk: 'summary_id', map: { wipId: 'wip_id', qty: 'qty' }, order: 'position', toRow: ((summaryId: string, w: WipUse, position: number) => ({ ...w, summaryId, position })) as ChildSpec['toRow'] },
    ],
  );

export const pgMdoRepo = (db: Db) =>
  new PgDocRepo<Mdo>(db, 'pr_mdo', ['shift', 'operator', 'press_start', 'press_end', 'paper_used', 'paper_wastage'], 'mdo_reports', ['operator'], [], [
    lines<MdoItem>('items', 'pr_mdo_items', 'mdo_id', { boardType: 'board_type', thickness: 'thickness', paper: 'paper', type: 'type', finish: 'finish', pcs: 'pcs', cycleTime: 'cycle_time' }, (mdoId, it, i) => ({ ...it, mdoId, lineNo: i + 1 })),
  ]);

/** Resin consumption: the API's `lot` object is five columns of pr_resin. */
type ResinFlat = Omit<ResinUse, 'lot'> & { purchaseEntryId: string; lotNo: string; qty: number; ratePaise: number; amountPaise: number };
const LOT_KEYS = ['purchaseEntryId', 'lotNo', 'qty', 'ratePaise', 'amountPaise'] as const;

export class PgResinRepo implements DocRepo<ResinUse> {
  private readonly inner: PgDocRepo<ResinFlat & DocBase>;

  constructor(db: Db) {
    this.inner = new PgDocRepo(db, 'pr_resin', ['shift', 'purchase_entry_id', 'lot_no', 'qty', 'rate_paise', 'amount_paise', 'product', 'operator'], 'resin_consumption', ['product', 'operator']);
  }

  private static nest(r: ResinFlat | null): ResinUse | null {
    if (!r) return null;
    const { purchaseEntryId, lotNo, qty, ratePaise, amountPaise, ...rest } = r;
    return { ...rest, lot: { purchaseEntryId, lotNo, qty, ratePaise, amountPaise } };
  }

  private static flat<P extends { lot?: LotLine }>({ lot, ...rest }: P) {
    return lot ? { ...rest, ...Object.fromEntries(LOT_KEYS.map((k) => [k, lot[k]])) } : rest;
  }

  async getById(id: string) {
    return PgResinRepo.nest(await this.inner.getById(id));
  }

  async list(query: ListQuery<DocFilters>) {
    const page = await this.inner.list(query);
    return { total: page.total, rows: page.rows.map((r) => PgResinRepo.nest(r)!) };
  }

  async listAll() {
    return (await this.inner.listAll()).map((r) => PgResinRepo.nest(r)!);
  }

  async create(row: NewRow<ResinUse>) {
    return PgResinRepo.nest(await this.inner.create(PgResinRepo.flat(row) as never))!;
  }

  async update(id: string, patch: DocPatch<ResinUse>) {
    return PgResinRepo.nest(await this.inner.update(id, PgResinRepo.flat(patch) as never));
  }

  softDelete(id: string, at: string) {
    return this.inner.softDelete(id, at);
  }
}

export class PgMattBatchRepo extends PgSoftTable<MattBatch> implements MattBatchRepo {
  constructor(db: Db) {
    super(
      db,
      'pr_matt_batches',
      ['id', 'doc_no', 'date', 'shift', 'product', 'size', 'thickness', 'operator', 'setpoint', 'band', 'target_qty', 'status', 'closed_at', 'remarks', ...AUDIT],
      'matt_batches',
      { pr_matt_batches_no_uq: 'docNo' },
      [],
      // Weights keep their matt number when one is deleted.
      [{ field: 'weights', table: 'pr_matt_weights', fk: 'batch_id', map: { n: 'n', weight: 'weight', at: 'at' }, order: 'n', toRow: ((batchId: string, w: MattWeight) => ({ ...w, batchId })) as ChildSpec['toRow'] }],
    );
  }

  list(query: ListQuery<{ fy: string; from: string; to: string; status: 'open' | 'closed' }>) {
    return listPage<MattBatch>(this.db(), query, {
      from: this.table,
      columns: (sql) => this.selectList(sql),
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['doc_no', 'product', 'operator', 'remarks'],
      sortable: { date: { col: 'date' }, docNo: { col: 'doc_no', text: true }, createdAt: { col: 'created_at' } },
      defaultSort: '-date',
      filters: { ...dateFilters, status: 'status' },
    });
  }

  override async listAll() {
    const sql = this.db();
    return [...(await sql<MattBatch[]>`SELECT ${this.selectList(sql)} FROM pr_matt_batches WHERE deleted_at IS NULL ORDER BY date, created_at, id`)];
  }
}

export class PgWipBatchRepo extends PgSoftTable<WipBatch> implements WipBatchRepo {
  constructor(db: Db) {
    super(db, 'pr_wip_batches', ['id', 'doc_no', 'chipping_id', 'date', 'remarks', ...AUDIT], 'wip_batches', { pr_wip_batches_no_uq: 'docNo', pr_wip_batches_chipping_uq: 'chippingId' });
  }

  async getByChipping(chippingId: string) {
    const sql = this.db();
    const [b] = await sql<WipBatch[]>`SELECT ${sql(this.cols)} FROM pr_wip_batches WHERE deleted_at IS NULL AND chipping_id = ${chippingId}`;
    return b ?? null;
  }

  override async listAll() {
    const sql = this.db();
    return [...(await sql<WipBatch[]>`SELECT ${sql(this.cols)} FROM pr_wip_batches WHERE deleted_at IS NULL ORDER BY date, created_at, id`)];
  }
}

export class PgWipAdjustmentRepo extends PgSoftTable<WipAdjustment> implements WipAdjustmentRepo {
  constructor(db: Db) {
    super(db, 'pr_wip_adjustments', ['id', 'wip_id', 'date', 'qty', 'reason', ...AUDIT], 'wip_adjustments');
  }

  override async listAll() {
    const sql = this.db();
    return [...(await sql<WipAdjustment[]>`SELECT ${sql(this.cols)} FROM pr_wip_adjustments WHERE deleted_at IS NULL ORDER BY date, created_at, id`)];
  }
}
