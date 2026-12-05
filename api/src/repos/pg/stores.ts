// Stores module on PostgreSQL: gate entries (MRN) and goods receipts (GRN), each with its lines.
import { fyEnd, fyStart } from '../../contracts/purchase';
import type { Grn, GrnFilters, GrnItem, Mrn, MrnFilters, MrnItem } from '../../contracts/stores';
import type { GrnRepo, MrnRepo } from '../stores';
import type { ListQuery } from '../types';
import type { Sql } from './client';
import { listPage, PgSoftTable, type Db } from './db';

const AUDIT = ['created_by', 'created_at', 'updated_at', 'deleted_at'];
const fyFilter = (sql: Sql, v: unknown) => sql`date BETWEEN ${fyStart(String(v))}::date AND ${fyEnd(String(v))}::date`;

const MRN_COLS = [
  'id', 'mrn_no', 'fy', 'date', 'time', 'vehicle_no', 'security_name', 'driver_name', 'driver_phone', 'vendor_id', 'vendor_name', 'invoice_no',
  'challan_date', 'po_no', 'time_out', 'transporter', 'lr_no', 'eway_bill', 'remarks', 'status', 'grn_id', 'grn_no', ...AUDIT,
];

export class PgMrnRepo extends PgSoftTable<Mrn> implements MrnRepo {
  constructor(db: Db) {
    super(db, 'sto_mrns', MRN_COLS, 'store_mrns', { sto_mrns_mrn_no_uq: 'mrnNo' }, [], [
      {
        field: 'items',
        table: 'sto_mrn_items',
        fk: 'mrn_id',
        key: 'id',
        map: { id: 'id', itemId: 'item_id', itemName: 'item_name', material: 'material', approxQty: 'approx_qty', challanQty: 'challan_qty', unit: 'unit', packages: 'packages', condition: 'condition', remarks: 'remarks' },
        order: 'line_no',
        toRow: (mrnId, i: MrnItem, n) => ({ ...i, mrnId, lineNo: n + 1 }),
      },
    ]);
  }

  async getByMrnNo(mrnNo: string) {
    const sql = this.db();
    const [r] = await sql<Mrn[]>`SELECT ${this.selectList(sql)} FROM sto_mrns WHERE deleted_at IS NULL AND norm_name(mrn_no) = norm_name(${mrnNo})`;
    return r ?? null;
  }

  list(query: ListQuery<MrnFilters>) {
    return listPage<Mrn>(this.db(), query, {
      from: this.table,
      columns: (sql) => this.selectList(sql),
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['mrn_no', 'vendor_name', 'vehicle_no', 'invoice_no'],
      sortable: { createdAt: { col: 'created_at' }, date: { col: 'date' }, mrnNo: { col: 'mrn_no', text: true }, vendorName: { col: 'vendor_name', text: true } },
      defaultSort: '-createdAt',
      filters: {
        status: 'status',
        material: (sql, v) => sql`EXISTS (SELECT 1 FROM sto_mrn_items i WHERE i.mrn_id = sto_mrns.id AND i.material = ${String(v)})`,
        from: (sql, v) => sql`date >= ${String(v)}::date`,
        to: (sql, v) => sql`date <= ${String(v)}::date`,
        fy: fyFilter,
      },
    });
  }

  /** Waiting for a GRN, oldest gate date and time first. */
  async listPending() {
    const sql = this.db();
    return [...(await sql<Mrn[]>`SELECT ${this.selectList(sql)} FROM sto_mrns WHERE deleted_at IS NULL AND status = 'pending_grn' ORDER BY date, time, created_at, id`)];
  }

  async countByDate(date: string) {
    const sql = this.db();
    return (await sql<{ n: number }[]>`SELECT count(*) AS n FROM sto_mrns WHERE deleted_at IS NULL AND date = ${date}::date`)[0]!.n;
  }
}

const GRN_COLS = [
  'id', 'grn_no', 'fy', 'date', 'time', 'mrn_id', 'mrn_no', 'vehicle_no', 'vendor_name', 'invoice_no', 'purchase_entry_id', 'location', 'received_by_name',
  'remarks', 'status', 'reviewed_by', 'reviewed_at', 'approved_by', 'approved_at', 'accounted', 'voucher_no', 'accounted_by', 'accounted_at', ...AUDIT,
];

export class PgGrnRepo extends PgSoftTable<Grn> implements GrnRepo {
  constructor(db: Db) {
    super(db, 'sto_grns', GRN_COLS, 'store_grns', { sto_grns_grn_no_uq: 'grnNo', sto_grns_mrn_uq: 'mrnId' }, [], [
      {
        field: 'items',
        table: 'sto_grn_items',
        fk: 'grn_id',
        key: 'id',
        map: {
          id: 'id', mrnItemId: 'mrn_item_id', itemId: 'item_id', itemName: 'item_name', material: 'material', approxQty: 'approx_qty', actualQty: 'actual_qty',
          rejectedQty: 'rejected_qty', unit: 'unit', quality: 'quality', qualityRemarks: 'quality_remarks',
        },
        order: 'line_no',
        toRow: (grnId, i: GrnItem, n) => ({ ...i, grnId, lineNo: n + 1 }),
      },
    ]);
  }

  async getByGrnNo(grnNo: string) {
    const sql = this.db();
    const [r] = await sql<Grn[]>`SELECT ${this.selectList(sql)} FROM sto_grns WHERE deleted_at IS NULL AND norm_name(grn_no) = norm_name(${grnNo})`;
    return r ?? null;
  }

  async getByMrn(mrnId: string) {
    const sql = this.db();
    const [r] = await sql<Grn[]>`SELECT ${this.selectList(sql)} FROM sto_grns WHERE deleted_at IS NULL AND mrn_id = ${mrnId}`;
    return r ?? null;
  }

  list(query: ListQuery<GrnFilters>) {
    return listPage<Grn>(this.db(), query, {
      from: this.table,
      columns: (sql) => this.selectList(sql),
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['grn_no', 'mrn_no', 'vendor_name', 'invoice_no'],
      sortable: { createdAt: { col: 'created_at' }, date: { col: 'date' }, grnNo: { col: 'grn_no', text: true }, approvedAt: { col: 'approved_at' } },
      defaultSort: '-createdAt',
      filters: { status: 'status', fy: fyFilter, accounted: (sql, v) => sql`accounted = ${Boolean(v)}` },
    });
  }

  async countByDate(date: string) {
    const sql = this.db();
    return (await sql<{ n: number }[]>`SELECT count(*) AS n FROM sto_grns WHERE deleted_at IS NULL AND date = ${date}::date`)[0]!.n;
  }

  async countByStatus() {
    const sql = this.db();
    const out = { draft: 0, reviewed: 0, approved: 0, unaccounted: 0 };
    for (const r of await sql<{ status: Grn['status']; n: number; unaccounted: number }[]>`
      SELECT status, count(*) AS n, count(*) FILTER (WHERE status = 'approved' AND NOT accounted) AS unaccounted FROM sto_grns WHERE deleted_at IS NULL GROUP BY status`) {
      out[r.status] = r.n;
      out.unaccounted += r.unaccounted;
    }
    return out;
  }
}
