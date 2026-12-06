// Purchase module on PostgreSQL: types, inward entries (with invoice lines), purchase orders (with lines),
// returns, opening stock per FY, consumption and documents.
import { fyEnd, fyStart, type DocumentFilters, type EntryFilters, type EntryLine, type OpeningItem, type OpeningStock, type PoLine, type PurchaseDocument, type PurchaseEntry, type PurchaseOrder, type PurchaseReturn, type PurchaseType, type TypeKind } from '../../contracts/purchase';
import type { ConsumptionRepo, OpeningStockRepo, PurchaseDocumentRepo, PurchaseEntryRepo, PurchaseOrderRepo, PurchaseReturnRepo, PurchaseTypeRepo } from '../purchase';
import type { ListQuery } from '../types';
import type { Sql } from './client';
import { atomic, dateBound, listPage, PgSoftTable, type Db } from './db';

const AUDIT = ['created_by', 'created_at', 'updated_at', 'deleted_at'];
const fyFilter = (col: string) => (sql: Sql, v: unknown) => sql`${sql(col)} BETWEEN ${fyStart(String(v))}::date AND ${fyEnd(String(v))}::date`;

export class PgPurchaseTypeRepo extends PgSoftTable<PurchaseType> implements PurchaseTypeRepo {
  constructor(db: Db) {
    super(db, 'pu_types', ['id', 'kind', 'name', 'sort_order', ...AUDIT], 'purchase_types', { pu_types_kind_name_uq: 'name' });
  }

  override async listAll(kind?: TypeKind) {
    const sql = this.db();
    return [...(await sql<PurchaseType[]>`SELECT ${sql(this.cols)} FROM pu_types WHERE deleted_at IS NULL ${kind ? sql`AND kind = ${kind}` : sql``} ORDER BY sort_order, name::text COLLATE natural_ci, created_at, id`)];
  }
}

const ENTRY_COLS = [
  'id', 'material', 'date', 'lot_no', 'po_id', 'vendor_id', 'vendor_name', 'vendor_code', 'gstin', 'pan', 'city', 'state', 'mobile', 'invoice_no',
  'invoice_date', 'tax_type', 'gst_pct', 'vehicle_no', 'driver', 'transporter', 'rst_no', 'mrn_no', 'grn_no', 'remarks', 'item_id', 'item_name', 'hsn',
  'species', 'veneer_type', 'alt_qty_pcs', 'raise_notes', 'inv_qty', 'spl_qty', 'rate_paise', 'rate_diff_paise', 'other_charges_paise', 'status',
  'approved_by', 'approved_at', 'qty_note_status', 'rate_note_status', ...AUDIT,
];

export class PgPurchaseEntryRepo extends PgSoftTable<PurchaseEntry> implements PurchaseEntryRepo {
  constructor(db: Db) {
    super(db, 'pu_entries', ENTRY_COLS, 'purchase_entries', {}, [], [
      {
        field: 'lines',
        table: 'pu_entry_lines',
        fk: 'entry_id',
        map: { itemId: 'item_id', itemName: 'item_name', hsn: 'hsn', invQty: 'inv_qty', splQty: 'spl_qty', ratePaise: 'rate_paise' },
        order: 'position',
        toRow: (entryId, l: EntryLine, position) => ({ ...l, entryId, position }),
      },
    ]);
  }

  list(query: ListQuery<EntryFilters>) {
    return listPage<PurchaseEntry>(this.db(), query, {
      from: this.table,
      columns: (sql) => this.selectList(sql),
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['vendor_name', 'invoice_no', 'lot_no', 'vehicle_no', 'rst_no', 'mrn_no', 'grn_no', 'species', 'veneer_type'],
      sortable: {
        date: { col: 'date' },
        lotNo: { col: 'lot_no', text: true },
        invoiceNo: { col: 'invoice_no', text: true },
        vendorName: { col: 'vendor_name', text: true },
        splQty: { col: 'spl_qty' },
        createdAt: { col: 'created_at' },
      },
      defaultSort: '-date',
      filters: {
        material: 'material',
        status: 'status',
        poId: 'po_id',
        vendorId: 'vendor_id',
        fy: fyFilter('date'),
        month: (sql, v) => sql`to_char(date, 'YYYY-MM') = ${String(v)}`,
        posted: (sql, v) => (v ? sql`status <> 'draft'` : sql`status = 'draft'`),
      },
    });
  }

  async listBetween(from: string, to: string) {
    const sql = this.db();
    return [...(await sql<PurchaseEntry[]>`SELECT ${this.selectList(sql)} FROM pu_entries WHERE deleted_at IS NULL AND date BETWEEN ${dateBound(from)}::date AND ${dateBound(to)}::date ORDER BY date, created_at, id`)];
  }

  async listByPo(poId: string) {
    const sql = this.db();
    return [...(await sql<PurchaseEntry[]>`SELECT ${this.selectList(sql)} FROM pu_entries WHERE deleted_at IS NULL AND po_id = ${poId} ORDER BY created_at, id`)];
  }

  /** Same vendor ignoring case and spacing, same invoice no. ignoring case and every space. */
  async findByInvoice(vendorName: string, invoiceNo: string) {
    const sql = this.db();
    return [
      ...(await sql<PurchaseEntry[]>`
        SELECT ${this.selectList(sql)} FROM pu_entries WHERE deleted_at IS NULL AND norm_name(vendor_name) = norm_name(${vendorName})
        AND lower(regexp_replace(invoice_no, '\\s+', '', 'g')) = lower(regexp_replace(${invoiceNo}, '\\s+', '', 'g')) ORDER BY created_at, id`),
    ];
  }

  async lotNos(material: string, from: string, to: string) {
    const sql = this.db();
    return (await sql<{ lotNo: string }[]>`SELECT lot_no FROM pu_entries WHERE deleted_at IS NULL AND material = ${material} AND date BETWEEN ${dateBound(from)}::date AND ${dateBound(to)}::date ORDER BY created_at, id`).map((r) => r.lotNo);
  }
}

const PO_COLS = [
  'id', 'po_no', 'date', 'material', 'vendor_id', 'vendor_name', 'qty', 'rate_paise', 'tax_type', 'gst_pct', 'freight_paise', 'payment_terms',
  'delivery_terms', 'delivery_date', 'quotation_ref', 'remarks', 'tnc_ids', 'status', 'reviewed_by', 'reviewed_at', 'approved_by', 'approved_at', ...AUDIT,
];

export class PgPurchaseOrderRepo extends PgSoftTable<PurchaseOrder> implements PurchaseOrderRepo {
  constructor(db: Db) {
    super(db, 'pu_orders', PO_COLS, 'purchase_orders', { pu_orders_po_no_uq: 'poNo' }, ['tncIds'], [
      {
        field: 'lines',
        table: 'pu_order_lines',
        fk: 'order_id',
        map: { itemId: 'item_id', itemName: 'item_name', hsn: 'hsn', qty: 'qty', ratePaise: 'rate_paise', amountPaise: 'amount_paise' },
        order: 'position',
        toRow: (orderId, l: PoLine, position) => ({ ...l, orderId, position }),
      },
    ]);
  }

  async getByPoNo(poNo: string) {
    const sql = this.db();
    const [p] = await sql<PurchaseOrder[]>`SELECT ${this.selectList(sql)} FROM pu_orders WHERE deleted_at IS NULL AND norm_name(po_no) = norm_name(${poNo})`;
    return p ?? null;
  }

  /** Newest first. */
  override async listAll(filters: { material?: string } = {}) {
    const sql = this.db();
    return [...(await sql<PurchaseOrder[]>`SELECT ${this.selectList(sql)} FROM pu_orders WHERE deleted_at IS NULL ${filters.material ? sql`AND material = ${filters.material}` : sql``} ORDER BY date DESC, created_at DESC, id DESC`)];
  }
}

export class PgPurchaseReturnRepo extends PgSoftTable<PurchaseReturn> implements PurchaseReturnRepo {
  constructor(db: Db) {
    super(
      db,
      'pu_returns',
      ['id', 'return_no', 'date', 'material', 'species', 'entry_id', 'vendor_name', 'original_invoice_no', 'qty', 'rate_paise', 'tax_type', 'gst_pct', 'reason', 'status', 'approved_by', 'approved_at', ...AUDIT],
      'purchase_returns',
      { pu_returns_no_uq: 'returnNo' },
    );
  }

  list(query: ListQuery<{ material: string; status: string; fy: string }>) {
    return listPage<PurchaseReturn>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['return_no', 'vendor_name', 'original_invoice_no', 'reason'],
      sortable: { date: { col: 'date' }, returnNo: { col: 'return_no', text: true }, createdAt: { col: 'created_at' } },
      defaultSort: '-date',
      filters: { material: 'material', status: 'status', fy: fyFilter('date') },
    });
  }

  async listBetween(from: string, to: string) {
    const sql = this.db();
    return [...(await sql<PurchaseReturn[]>`SELECT ${sql(this.cols)} FROM pu_returns WHERE deleted_at IS NULL AND date BETWEEN ${dateBound(from)}::date AND ${dateBound(to)}::date ORDER BY date, created_at, id`)];
  }
}

/** One record per FY with its item lines (species '' in SQL means none). */
export class PgOpeningStockRepo implements OpeningStockRepo {
  constructor(private readonly db: Db) {}

  async get(fy: string) {
    const sql = this.db();
    const [r] = await sql<Omit<OpeningStock, 'items'>[]>`SELECT fy, as_on_date, status, approved_by, approved_at, ${sql(AUDIT)} FROM pu_opening_stock WHERE fy = ${fy} AND deleted_at IS NULL`;
    if (!r) return null;
    const items = await sql<(OpeningItem & { species: string })[]>`SELECT material, species, qty, rate_paise, remarks FROM pu_opening_stock_items WHERE fy = ${fy} ORDER BY material, species`;
    return { ...r, items: items.map((i) => ({ ...i, species: i.species === '' ? null : i.species })) };
  }

  /** Insert or replace (createdAt / createdBy kept on replace). */
  async put(row: Omit<OpeningStock, 'deletedAt'>) {
    await atomic(this.db, async (sql) => {
      await sql`
        INSERT INTO pu_opening_stock (fy, as_on_date, status, approved_by, approved_at, created_by, created_at, updated_at)
        VALUES (${row.fy}, ${row.asOnDate}, ${row.status}, ${row.approvedBy}, ${row.approvedAt}, ${row.createdBy}, ${row.createdAt}, ${row.updatedAt})
        ON CONFLICT (fy) DO UPDATE SET as_on_date = EXCLUDED.as_on_date, status = EXCLUDED.status, approved_by = EXCLUDED.approved_by,
          approved_at = EXCLUDED.approved_at, updated_at = EXCLUDED.updated_at, deleted_at = NULL`;
      await sql`DELETE FROM pu_opening_stock_items WHERE fy = ${row.fy}`;
      if (row.items.length) await sql`INSERT INTO pu_opening_stock_items ${sql(row.items.map((i) => ({ ...i, fy: row.fy, species: i.species ?? '' })))}`;
    });
    return (await this.get(row.fy))!;
  }
}

export class PgConsumptionRepo implements ConsumptionRepo {
  constructor(private readonly db: Db) {}

  async forFy(fy: string) {
    const sql = this.db();
    return Object.fromEntries((await sql<{ key: string; qty: number }[]>`SELECT key, qty FROM pu_consumption WHERE fy = ${fy} AND deleted_at IS NULL`).map((r) => [r.key, r.qty]));
  }

  async set(fy: string, key: string, qty: number, by: string | null, at: string) {
    const sql = this.db();
    await sql`
      INSERT INTO pu_consumption (fy, key, qty, created_by, created_at, updated_at) VALUES (${fy}, ${key}, ${qty}, ${by}, ${at}, ${at})
      ON CONFLICT (fy, key) DO UPDATE SET qty = EXCLUDED.qty, updated_at = EXCLUDED.updated_at, deleted_at = NULL`;
  }
}

export class PgPurchaseDocumentRepo extends PgSoftTable<PurchaseDocument> implements PurchaseDocumentRepo {
  constructor(db: Db) {
    super(db, 'pu_documents', ['id', 'name', 'type', 'mime', 'size_bytes', 'blob_key', 'entry_id', ...AUDIT], 'purchase_documents');
  }

  list(query: ListQuery<DocumentFilters>) {
    return listPage<PurchaseDocument>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['name'],
      sortable: { createdAt: { col: 'created_at' }, name: { col: 'name', text: true }, type: { col: 'type', text: true } },
      defaultSort: '-createdAt',
      filters: { type: 'type', entryId: 'entry_id' },
    });
  }

  async countByEntry(entryIds: string[]) {
    if (!entryIds.length) return new Map<string, number>();
    const sql = this.db();
    const rows = await sql<{ entryId: string; n: number }[]>`SELECT entry_id, count(*) AS n FROM pu_documents WHERE deleted_at IS NULL AND entry_id IN ${sql(entryIds)} GROUP BY entry_id`;
    return new Map(rows.map((r) => [r.entryId, r.n]));
  }

  async countByType() {
    const sql = this.db();
    return Object.fromEntries((await sql<{ type: string; n: number }[]>`SELECT type, count(*) AS n FROM pu_documents WHERE deleted_at IS NULL GROUP BY type`).map((r) => [r.type, r.n]));
  }
}
