// Sales module on PostgreSQL: parties, item master, price list, (legacy) weight chart, proformas / orders /
// invoices with their lines, FG stock and inter-company billing.
import { fyEnd, fyStart } from '../../contracts/purchase';
import type { Customer, CustomerFilters, DispatchInfo, DocListFilters, FgStock, Intercompany, InvoiceLine, OrderLine, PriceEntry, Proforma, SalesInvoice, SalesItem, SalesOrder, WeightEntry } from '../../contracts/sales';
import type { NewRow } from '../masters';
import type { CustomerRepo, IntercompanyRepo, RowPatch, SalesDocRepo, SalesItemRepo, SalesTable } from '../sales';
import type { ListQuery } from '../types';
import { listPage, PgSoftTable, type ChildSpec, type Db } from './db';

const AUDIT = ['created_by', 'created_at', 'updated_at', 'deleted_at'];
type Flat = Record<string, unknown> & { id: string; createdAt: string; updatedAt: string; deletedAt: string | null };

/** A Sales table whose API shape differs from its columns: `flat` / `nest` convert, the inner table stores. */
class PgMappedTable<T extends { id: string }> implements SalesTable<T> {
  constructor(
    protected readonly inner: PgSoftTable<Flat>,
    private readonly flat: (row: Partial<T>) => Record<string, unknown>,
    protected readonly nest: (row: Flat) => T,
  ) {}

  async getById(id: string) {
    const r = await this.inner.getById(id);
    return r ? this.nest(r) : null;
  }

  async listAll() {
    return (await this.inner.listAll()).map(this.nest);
  }

  async create(row: NewRow<T>) {
    return this.nest(await this.inner.create(this.flat(row as Partial<T>) as never));
  }

  async update(id: string, patch: RowPatch<T>) {
    const r = await this.inner.update(id, this.flat(patch as unknown as Partial<T>) as never);
    return r ? this.nest(r) : null;
  }

  softDelete(id: string, at: string) {
    return this.inner.softDelete(id, at);
  }
}

// ── Parties: `group` is account_group, taxTypes is one column per firm ─

const CUSTOMER_COLS = [
  'id', 'name', 'code', 'dealer_type', 'gstin', 'pan', 'account_group', 'address', 'city', 'state', 'country', 'pincode', 'contact_person', 'mobile1',
  'mobile2', 'email', 'credit_days', 'credit_limit_paise', 'transport_pref', 'payment_terms', 'tax_type_llp', 'tax_type_osb', 'active', 'party_id', ...AUDIT,
];

const customerFlat = ({ group, taxTypes, ...rest }: Partial<Customer>) => ({
  ...rest,
  ...(group !== undefined ? { accountGroup: group } : {}),
  ...(taxTypes !== undefined ? { taxTypeLlp: taxTypes.llp, taxTypeOsb: taxTypes.osb } : {}),
});
const customerNest = ({ accountGroup, taxTypeLlp, taxTypeOsb, ...rest }: Flat) => ({ ...rest, group: accountGroup, taxTypes: { llp: taxTypeLlp, osb: taxTypeOsb } }) as unknown as Customer;

export class PgCustomerRepo extends PgMappedTable<Customer> implements CustomerRepo {
  constructor(private readonly db: Db) {
    super(new PgSoftTable<Flat>(db, 'sl_customers', CUSTOMER_COLS, 'sales_customers', { sl_customers_name_uq: 'name' }), customerFlat, customerNest);
  }

  async getByName(name: string) {
    const sql = this.db();
    const [r] = await sql<Flat[]>`SELECT ${sql(CUSTOMER_COLS)} FROM sl_customers WHERE deleted_at IS NULL AND norm_name(name) = norm_name(${name})`;
    return r ? this.nest(r) : null;
  }

  async list(query: ListQuery<CustomerFilters>) {
    const page = await listPage<Flat>(this.db(), query, {
      from: 'sl_customers',
      columns: CUSTOMER_COLS,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['name', 'code', 'gstin', 'city', 'mobile1'],
      sortable: { name: { col: 'name', text: true }, city: { col: 'city', text: true }, state: { col: 'state', text: true }, createdAt: { col: 'created_at' } },
      defaultSort: 'name',
      filters: { state: 'state', city: 'city', group: 'account_group', dealerType: 'dealer_type', active: 'active' },
    });
    return { total: page.total, rows: page.rows.map(this.nest) };
  }
}

export class PgSalesItemRepo extends PgSoftTable<SalesItem> implements SalesItemRepo {
  constructor(db: Db) {
    super(db, 'sl_items', ['id', 'name', 'brand', 'grade', 'sub_type', 'thic', 'width', 'length', 'sqm_factor', 'default_rate_paise', 'weight_kg', 'hsn', 'active', ...AUDIT], 'sales_items', { sl_items_name_uq: 'name' });
  }

  list(query: ListQuery<{ brand: string; grade: string; active: boolean }>) {
    return listPage<SalesItem>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['name', 'sub_type', 'hsn'],
      sortable: { name: { col: 'name', text: true }, grade: { col: 'grade', text: true }, thic: { col: 'thic' } },
      defaultSort: 'name',
      filters: { brand: 'brand', grade: 'grade', active: 'active' },
    });
  }
}

export const pgPriceRepo = (db: Db) => new PgSoftTable<PriceEntry>(db, 'sl_price_list', ['id', 'item_id', 'effective_date', 'rate_paise', ...AUDIT], 'sales_price_list', { sl_price_list_item_date_uq: 'effectiveDate' });
export const pgWeightRepo = (db: Db) => new PgSoftTable<WeightEntry>(db, 'sl_weight_chart', ['id', 'item_id', 'effective_date', 'weight_kg', ...AUDIT], 'sales_weight_chart', { sl_weight_chart_item_date_uq: 'effectiveDate' });

// ── Proformas, orders, invoices ──────────────────────────────────────

const PARTY = ['bill_to_id', 'bill_to', 'ship_to_id', 'ship_to', 'state', 'city'];
const ITEM_MAP = { itemId: 'item_id', itemName: 'item_name', brand: 'brand', grade: 'grade', subType: 'sub_type', thic: 'thic', width: 'width', length: 'length', hsn: 'hsn', sqmFactor: 'sqm_factor' };
const orderLines = (table: string, fk: string, fkField: string): ChildSpec => ({
  field: 'lines',
  table,
  fk,
  map: { ...ITEM_MAP, pcs: 'pcs', qtySqm: 'qty_sqm', ratePaise: 'rate_paise', weightKg: 'weight_kg', amountPaise: 'amount_paise' },
  order: 'line_no',
  toRow: ((parentId: string, l: OrderLine, i: number) => ({ ...l, [fkField]: parentId, lineNo: i + 1 })) as ChildSpec['toRow'],
});

interface DocSpec {
  table: string;
  cols: string[];
  entity: string;
  /** The document number column. */
  no: string;
  /** Column behind the status filter ('open' = not completed or cancelled). */
  status: string;
  /** Further columns searched (PO / SO refs…). */
  refs: string[];
  children: ChildSpec[];
}

/** Proformas, orders and invoices: numbered, searched and filtered the same way. */
class PgSalesDocTable<T extends Flat> extends PgSoftTable<T> {
  constructor(db: Db, readonly spec: DocSpec) {
    super(db, spec.table, spec.cols, spec.entity, { [`${spec.table}_no_uq`]: spec.no.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase()) }, [], spec.children);
  }

  async getByNo(no: string) {
    const sql = this.db();
    const [r] = await sql<T[]>`SELECT ${this.selectList(sql)} FROM ${sql(this.table)} WHERE deleted_at IS NULL AND norm_name(${sql(this.spec.no)}) = norm_name(${no})`;
    return r ?? null;
  }

  list(query: ListQuery<DocListFilters>) {
    const { no, status, refs } = this.spec;
    const camelNo = no.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
    return listPage<T>(this.db(), query, {
      from: this.table,
      columns: (sql) => this.selectList(sql),
      where: (sql) => [sql`deleted_at IS NULL`],
      search: [no, 'bill_to', 'ship_to', ...refs],
      sortable: {
        date: { col: 'date' },
        [camelNo]: { col: no, text: true },
        billTo: { col: 'bill_to', text: true },
        totalPaise: { col: 'total_paise' },
        ...(this.cols.includes('edd') ? { edd: { col: 'edd' } } : {}),
        createdAt: { col: 'created_at' },
      },
      defaultSort: '-date',
      filters: {
        firm: 'firm',
        billTo: 'bill_to',
        shipTo: 'ship_to',
        state: 'state',
        city: 'city',
        status: (sql, v) => (v === 'open' ? sql`${sql(status)} NOT IN ('completed', 'cancelled')` : sql`${sql(status)} = ${String(v)}`),
        from: (sql, v) => sql`date >= ${String(v)}::date`,
        to: (sql, v) => sql`date <= ${String(v)}::date`,
        fy: (sql, v) => sql`date BETWEEN ${fyStart(String(v))}::date AND ${fyEnd(String(v))}::date`,
      },
    });
  }
}

class PgSalesDocRepo<T extends { id: string }> extends PgMappedTable<T> implements SalesDocRepo<T> {
  constructor(private readonly docs: PgSalesDocTable<Flat>, flat: (row: Partial<T>) => Record<string, unknown>, nest: (row: Flat) => T) {
    super(docs, flat, nest);
  }

  async getByNo(no: string) {
    const r = await this.docs.getByNo(no);
    return r ? this.nest(r) : null;
  }

  async list(query: ListQuery<DocListFilters>) {
    const page = await this.docs.list(query);
    return { total: page.total, rows: page.rows.map(this.nest) };
  }
}

const TERMS = ['sales_person', 'payment_terms', 'delivery_terms'];
const same = <T>(r: Partial<T>) => r as Record<string, unknown>;
const asIs = <T>(r: Flat) => r as unknown as T;

export const pgProformaRepo = (db: Db) =>
  new PgSalesDocRepo<Proforma>(
    new PgSalesDocTable(db, {
      table: 'sl_proformas',
      cols: ['id', 'firm', 'pi_no', 'date', 'valid_until', 'po_ref', ...PARTY, ...TERMS, 'tax_type', 'freight_paise', 'gst_pct', 'total_paise', 'status', 'so_id', 'so_no', 'remarks', ...AUDIT],
      entity: 'sales_proformas',
      no: 'pi_no',
      status: 'status',
      refs: ['po_ref', 'so_no'],
      children: [orderLines('sl_proforma_lines', 'proforma_id', 'proformaId')],
    }),
    same,
    asIs,
  );

/** An order's dispatch details are seven columns. */
const DISPATCH: Record<keyof DispatchInfo, string> = { date: 'dispatchDate', vehicleNo: 'vehicleNo', transporter: 'transporter', transporterGstin: 'transporterGstin', lrNo: 'lrNo', driverName: 'driverName', driverMobile: 'driverMobile' };
const orderFlat = ({ dispatch, ...rest }: Partial<SalesOrder>) => ({ ...rest, ...(dispatch ? Object.fromEntries(Object.entries(DISPATCH).map(([k, col]) => [col, dispatch[k as keyof DispatchInfo]])) : {}) });
const orderNest = (r: Flat) => {
  const out: Record<string, unknown> = { ...r };
  const dispatch: Record<string, unknown> = {};
  for (const [k, col] of Object.entries(DISPATCH)) {
    dispatch[k] = r[col];
    delete out[col];
  }
  return { ...out, dispatch } as unknown as SalesOrder;
};

export const pgSalesOrderRepo = (db: Db) =>
  new PgSalesDocRepo<SalesOrder>(
    new PgSalesDocTable(db, {
      table: 'sl_orders',
      cols: [
        'id', 'firm', 'so_no', 'date', 'po_no', 'po_date', 'edd', ...PARTY, ...TERMS, 'tax_type', 'freight_paise', 'gst_pct', 'total_paise', 'status', 'remarks', 'pi_id', 'pi_no',
        'dispatch_date', 'vehicle_no', 'transporter', 'transporter_gstin', 'lr_no', 'driver_name', 'driver_mobile', ...AUDIT,
      ],
      entity: 'sales_orders',
      no: 'so_no',
      status: 'status',
      refs: ['po_no', 'pi_no'],
      children: [orderLines('sl_order_lines', 'order_id', 'orderId')],
    }),
    orderFlat,
    orderNest,
  );

export const pgSalesInvoiceRepo = (db: Db) =>
  new PgSalesDocRepo<SalesInvoice>(
    new PgSalesDocTable(db, {
      table: 'sl_invoices',
      cols: [
        'id', 'firm', 'inv_no', 'date', 'so_id', 'so_no', 'po_no', ...PARTY, 'tax_type', 'freight_paise', 'gst_pct', 'total_paise', 'irn', 'eway_bill', 'weight_tons',
        'approval', 'approval_note', 'approved_by', 'approved_by_name', 'approved_at', 'remarks', ...AUDIT,
      ],
      entity: 'sales_invoices',
      no: 'inv_no',
      status: 'approval',
      refs: ['so_no', 'po_no', 'eway_bill'],
      children: [
        {
          field: 'lines',
          table: 'sl_invoice_lines',
          fk: 'invoice_id',
          map: { soLine: 'so_line', ...ITEM_MAP, soPcs: 'so_pcs', soQtySqm: 'so_qty_sqm', pcs: 'pcs', qtySqm: 'qty_sqm', ratePaise: 'rate_paise', amountPaise: 'amount_paise' },
          order: 'line_no',
          toRow: ((invoiceId: string, l: InvoiceLine, i: number) => ({ ...l, invoiceId, lineNo: i + 1 })) as ChildSpec['toRow'],
        },
      ],
    }),
    same,
    asIs,
  );

export const pgFgStockRepo = (db: Db) => new PgSoftTable<FgStock>(db, 'sl_fg_stock', ['id', 'firm', 'grade', 'thic', 'width', 'length', 'qty_on_hand_sqm', 'reorder_sqm', ...AUDIT], 'sales_fg_stock', { sl_fg_stock_spec_uq: 'grade' });

export class PgIntercompanyRepo extends PgSoftTable<Intercompany> implements IntercompanyRepo {
  constructor(db: Db) {
    super(
      db,
      'sl_intercompany',
      ['id', 'billing_doc', 'billing_date', 'material_desc', 'grade', 'thic', 'width', 'length', 'pcs', 'qty_sqm', 'rate_paise', 'material_paise', 'cgst_paise', 'sgst_paise', 'igst_paise', 'freight_paise', 'total_paise', 'vehicle_no', ...AUDIT],
      'sales_intercompany',
      { sl_intercompany_doc_uq: 'billingDoc' },
    );
  }

  list(query: ListQuery<{ from: string; to: string }>) {
    return listPage<Intercompany>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['billing_doc', 'material_desc', 'vehicle_no'],
      sortable: { billingDate: { col: 'billing_date' }, billingDoc: { col: 'billing_doc', text: true }, totalPaise: { col: 'total_paise' }, createdAt: { col: 'created_at' } },
      defaultSort: '-billingDate',
      filters: { from: (sql, v) => sql`billing_date >= ${String(v)}::date`, to: (sql, v) => sql`billing_date <= ${String(v)}::date` },
    });
  }
}
