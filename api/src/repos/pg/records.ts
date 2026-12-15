// The shared record-table shape (CRM, Transport, Maintenance…) on PostgreSQL, and the CRM and Transport repos.
import type { Campaign, CrmCustomer, CrmProduct, CrmTask, Followup, Lead, Opportunity, OrderLost, OrderWon, Quotation, Salesperson } from '../../contracts/crm';
import type { FreightOrder, Inquiry, Place, Quote, RateComparison, Transporter, VehicleType } from '../../contracts/transport';
import type { NewRow } from '../masters';
import type { RecordPatch, RecordTable } from '../record-table';
import type { ListQuery } from '../types';
import type { Sql } from './client';
import { listPage, PgSoftTable, type ChildSpec, type Db, type Fragment, type ListSpec } from './db';

const AUDIT = ['created_by', 'created_at', 'updated_at', 'deleted_at'];
const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
type Flat = Record<string, unknown> & { id: string; createdAt: string; updatedAt: string; deletedAt: string | null };

export interface RecordSpec<T> {
  table: string;
  /** The table's own columns (snake_case, without the audit columns). */
  cols: string[];
  entity: string;
  /** Unique index → field reported. */
  unique?: Record<string, string>;
  /** jsonb fields (as stored, i.e. after `flat`). */
  json?: string[];
  children?: ChildSpec[];
  search: string[];
  /** Sort keys → column; `text` sorts with natural_ci. */
  sortable: Record<string, { col: string; text?: boolean }>;
  defaultSort: string;
  /**
   * Filters beyond equal-to: as in memory, any other filter key that names one of the table's fields is an
   * equal-to match on its column.
   */
  filters?: Record<string, string | ((sql: Sql, value: unknown) => Fragment)>;
  /** API shape ↔ stored shape, for tables whose fields are not their columns one to one. */
  flat?: (row: Partial<T>) => Record<string, unknown>;
  nest?: (row: Flat) => T;
}

/** get / listAll / list / create / update / soft delete for one record table, like memory's MemoryRecordTable. */
export class PgRecordTable<T extends { id: string }, F extends object = Record<string, never>> implements RecordTable<T, F> {
  private readonly inner: PgSoftTable<Flat>;
  private readonly flat: (row: Partial<T>) => Record<string, unknown>;
  private readonly nest: (row: Flat) => T;
  private readonly listSpec: ListSpec;

  constructor(private readonly db: Db, spec: RecordSpec<T>) {
    this.inner = new PgSoftTable<Flat>(db, spec.table, [...spec.cols, ...AUDIT], spec.entity, spec.unique ?? {}, spec.json ?? [], spec.children ?? []);
    this.flat = spec.flat ?? ((r) => r as Record<string, unknown>);
    this.nest = spec.nest ?? ((r) => r as unknown as T);
    const equalTo = Object.fromEntries(spec.cols.map((c) => [camel(c), c]));
    this.listSpec = {
      from: spec.table,
      columns: (sql) => this.inner.selectList(sql),
      where: (sql) => [sql`deleted_at IS NULL`],
      search: spec.search,
      sortable: { ...spec.sortable, createdAt: spec.sortable.createdAt ?? { col: 'created_at' } },
      defaultSort: spec.defaultSort,
      filters: { ...equalTo, ...spec.filters },
    };
  }

  async getById(id: string) {
    const r = await this.inner.getById(id);
    return r ? this.nest(r) : null;
  }

  async listAll() {
    return (await this.inner.listAll()).map((r) => this.nest(r));
  }

  async list(query: ListQuery<F>) {
    const page = await listPage<Flat>(this.db(), query as ListQuery<object>, this.listSpec);
    return { total: page.total, rows: page.rows.map((r) => this.nest(r)) };
  }

  async create(row: NewRow<T>) {
    return this.nest(await this.inner.create(this.flat(row as unknown as Partial<T>) as never));
  }

  async update(id: string, patch: RecordPatch<T>) {
    const r = await this.inner.update(id, this.flat(patch as unknown as Partial<T>) as never);
    return r ? this.nest(r) : null;
  }

  softDelete(id: string, at: string) {
    return this.inner.softDelete(id, at);
  }
}

const dateRange = (col: string) => ({
  from: (sql: Sql, v: unknown) => sql`${sql(col)} >= ${String(v)}::date`,
  to: (sql: Sql, v: unknown) => sql`${sql(col)} <= ${String(v)}::date`,
});
const text = (col: string) => ({ col, text: true });

/** `nextFollowUpDate` is stored as next_follow_up. */
const followUpFlat = <T extends { nextFollowUpDate?: string | null }>({ nextFollowUpDate, ...r }: Partial<T>) => ({ ...r, ...(nextFollowUpDate !== undefined ? { nextFollowUp: nextFollowUpDate } : {}) });
const followUpNest = <T>({ nextFollowUp, ...r }: Flat) => ({ ...r, nextFollowUpDate: nextFollowUp }) as unknown as T;

// ── CRM ──────────────────────────────────────────────────────────────

export function crmRepos(db: Db) {
  return {
    crmLeads: new PgRecordTable<Lead>(db, {
      table: 'crm_leads',
      cols: ['id', 'date_added', 'company_name', 'contact_person', 'contact_person2', 'mobile', 'mobile2', 'alt_mobile', 'whatsapp', 'email', 'city', 'state', 'pincode', 'address', 'customer_type', 'product', 'source', 'campaign', 'salesperson', 'stage', 'next_action', 'next_follow_up', 'remarks', 'data_quality', 'customer_id'],
      entity: 'crm_leads',
      search: ['company_name', 'contact_person', 'mobile', 'city'],
      sortable: { dateAdded: { col: 'date_added' }, companyName: text('company_name'), nextFollowUpDate: { col: 'next_follow_up' } },
      defaultSort: '-dateAdded',
      filters: { converted: (sql, v) => (v ? sql`customer_id IS NOT NULL` : sql`customer_id IS NULL`) },
      flat: followUpFlat,
      nest: followUpNest,
    }),
    crmCustomers: new PgRecordTable<CrmCustomer>(db, {
      table: 'crm_customers',
      cols: [
        'id', 'company_name', 'contact_person', 'contact_person2', 'designation', 'mobile', 'mobile2', 'whatsapp', 'email', 'website', 'city', 'state', 'pincode', 'address', 'gstin', 'pan',
        'customer_type', 'est_monthly_req', 'products_used', 'current_supplier', 'approx_purchase_value', 'preferred_thickness', 'preferred_size', 'application', 'existing_brand',
        'competitor_brand', 'payment_preference', 'credit_requirement', 'territory', 'lead_source', 'salesperson', 'status', 'priority', 'first_contact_date', 'last_contact_date',
        'next_follow_up', 'remarks', 'lead_id', 'sales_customer_id', 'party_id',
      ],
      entity: 'crm_customers',
      search: ['company_name', 'contact_person', 'mobile', 'city', 'gstin'],
      sortable: { companyName: text('company_name'), nextFollowUp: { col: 'next_follow_up' }, lastContactDate: { col: 'last_contact_date' } },
      defaultSort: 'companyName',
    }),
    crmFollowups: new PgRecordTable<Followup, { customerIds: string[] }>(db, {
      table: 'crm_followups',
      cols: ['id', 'customer_id', 'date', 'time', 'type', 'contact_person', 'salesperson', 'discussion', 'customer_response', 'next_action', 'next_follow_up', 'status', 'priority'],
      entity: 'crm_followups',
      search: ['discussion', 'next_action', 'contact_person'],
      sortable: { date: { col: 'date' }, nextFollowUpDate: { col: 'next_follow_up' } },
      defaultSort: '-date',
      filters: { ...dateRange('date'), customerIds: (sql, v) => ((v as string[]).length ? sql`customer_id IN ${sql(v as string[])}` : sql`FALSE`) },
      flat: followUpFlat,
      nest: followUpNest,
    }),
    crmOpportunities: new PgRecordTable<Opportunity>(db, {
      table: 'crm_opportunities',
      cols: ['id', 'customer_id', 'product', 'thickness', 'size', 'quantity', 'est_value_paise', 'expected_closing_date', 'salesperson', 'stage', 'probability', 'competitor', 'current_supplier', 'notes', 'reactivated_from'],
      entity: 'crm_opportunities',
      search: ['product', 'competitor', 'notes'],
      sortable: { estValuePaise: { col: 'est_value_paise' }, expectedClosingDate: { col: 'expected_closing_date' } },
      defaultSort: '-createdAt',
    }),
    crmQuotations: new PgRecordTable<Quotation>(db, {
      table: 'crm_quotations',
      cols: ['id', 'quote_no', 'customer_id', 'opportunity_id', 'product', 'quantity', 'rate_paise', 'gst_pct', 'date', 'valid_until', 'salesperson', 'status', 'remarks'],
      entity: 'crm_quotations',
      unique: { crm_quotations_no_uq: 'quoteNo' },
      search: ['quote_no', 'product'],
      sortable: { date: { col: 'date' }, quoteNo: text('quote_no') },
      defaultSort: '-date',
    }),
    crmWon: new PgRecordTable<OrderWon>(db, {
      table: 'crm_orders_won',
      cols: ['id', 'order_no', 'opportunity_id', 'customer_id', 'order_date', 'product', 'quantity', 'rate_paise', 'order_value_paise', 'dispatch_date', 'reason', 'remarks', 'salesperson', 'source', 'lead_to_order_days'],
      entity: 'crm_orders_won',
      unique: { crm_orders_won_no_uq: 'orderNo' },
      search: ['order_no', 'product'],
      sortable: { orderDate: { col: 'order_date' }, orderValuePaise: { col: 'order_value_paise' } },
      defaultSort: '-orderDate',
    }),
    crmLost: new PgRecordTable<OrderLost>(db, {
      table: 'crm_orders_lost',
      cols: ['id', 'opportunity_id', 'customer_id', 'lost_date', 'product', 'quantity', 'est_value_paise', 'competitor', 'competitor_price_paise', 'our_price_paise', 'expected_price_paise', 'lost_reason', 'remarks', 'reactivation_date', 'salesperson', 'reactivated_opp_id'],
      entity: 'crm_orders_lost',
      search: ['product', 'competitor', 'lost_reason'],
      sortable: { lostDate: { col: 'lost_date' }, estValuePaise: { col: 'est_value_paise' } },
      defaultSort: '-lostDate',
    }),
    crmTasks: new PgRecordTable<CrmTask>(db, {
      table: 'crm_tasks',
      cols: ['id', 'type', 'customer_id', 'assigned_to', 'due_date', 'priority', 'status', 'remarks'],
      entity: 'crm_tasks',
      search: ['remarks', 'type'],
      sortable: { dueDate: { col: 'due_date' } },
      defaultSort: 'dueDate',
    }),
    crmCampaigns: new PgRecordTable<Campaign>(db, {
      table: 'crm_campaigns',
      cols: ['id', 'name', 'platform', 'start_date', 'end_date', 'budget_paise', 'target_audience', 'product'],
      entity: 'crm_campaigns',
      unique: { crm_campaigns_name_uq: 'name' },
      search: ['name', 'platform'],
      sortable: { name: text('name'), startDate: { col: 'start_date' } },
      defaultSort: '-startDate',
    }),
    crmProducts: new PgRecordTable<CrmProduct>(db, {
      table: 'crm_products',
      cols: ['id', 'name', 'thickness', 'size', 'grade', 'application', 'rate_paise', 'moq', 'active'],
      entity: 'crm_products',
      unique: { crm_products_name_uq: 'name' },
      search: ['name'],
      sortable: { name: text('name') },
      defaultSort: 'name',
    }),
    crmSalespersons: new PgRecordTable<Salesperson>(db, {
      table: 'crm_salespersons',
      cols: ['id', 'name', 'mobile', 'email', 'territory', 'designation', 'active'],
      entity: 'crm_salespersons',
      unique: { crm_salespersons_name_uq: 'name' },
      search: ['name', 'territory'],
      sortable: { name: text('name') },
      defaultSort: 'name',
    }),
  };
}

// ── Transport ────────────────────────────────────────────────────────

/** A Place is three columns with a prefix (from_city, from_state, from_pincode). */
const placeFlat = (prefix: string, p: Place | undefined) => (p ? { [`${prefix}City`]: p.city, [`${prefix}State`]: p.state, [`${prefix}Pincode`]: p.pincode } : {});
const placeNest = (r: Flat, prefix: string): Place => ({ city: r[`${prefix}City`] as string, state: r[`${prefix}State`] as string | null, pincode: r[`${prefix}Pincode`] as string | null });
const without = (r: Flat, keys: string[]) => Object.fromEntries(Object.entries(r).filter(([k]) => !keys.includes(k)));
const PLACE_KEYS = ['fromCity', 'fromState', 'fromPincode', 'toCity', 'toState', 'toPincode'];
const PLACE_COLS = ['from_city', 'from_state', 'from_pincode', 'to_city', 'to_state', 'to_pincode'];

/** The transporter snapshot on a freight order: field → stored field. */
const SNAPSHOT: Record<string, string> = {
  name: 'transporterName', contactPerson: 'transporterContact', phone: 'transporterPhone', gstin: 'transporterGstin', address: 'transporterAddress', city: 'transporterCity',
  state: 'transporterState', creditTerms: 'transporterCredit',
};

export function transportRepos(db: Db) {
  return {
    trVehicles: new PgRecordTable<VehicleType>(db, {
      table: 'tr_vehicle_types',
      cols: ['id', 'name', 'description', 'capacity', 'active'],
      entity: 'transport_vehicle_types',
      unique: { tr_vehicle_types_name_uq: 'name' },
      search: ['name', 'description'],
      sortable: { name: text('name') },
      defaultSort: 'createdAt',
    }),
    trTransporters: new PgRecordTable<Transporter>(db, {
      table: 'tr_transporters',
      cols: [
        'id', 'code', 'name', 'contact_person', 'phone', 'phone2', 'email', 'address', 'city', 'state', 'pincode', 'gstin', 'pan', 'tds', 'credit_terms', 'ifsc', 'bank_name', 'bank_branch',
        'account_name', 'account_no', 'vehicles', 'rating', 'active',
      ],
      entity: 'transporters',
      unique: { tr_transporters_code_uq: 'code', tr_transporters_name_uq: 'name' },
      json: ['vehicles'],
      children: [
        {
          field: 'operatingCities',
          table: 'tr_transporter_cities',
          fk: 'transporter_id',
          map: { city: 'city', state: 'state', pincode: 'pincode' },
          order: 'position',
          toRow: ((transporterId: string, p: Place, position: number) => ({ ...p, transporterId, position })) as ChildSpec['toRow'],
        },
      ],
      search: ['name', 'code', 'contact_person', 'phone', 'city', 'gstin'],
      sortable: { name: text('name'), code: text('code'), rating: { col: 'rating' } },
      defaultSort: 'name',
      filters: {
        vehicle: (sql, v) => sql`vehicles @> ${sql.json([String(v)])}`,
        operatesIn: (sql, v) => sql`(lower(city) = lower(${String(v)}) OR EXISTS (SELECT 1 FROM tr_transporter_cities c WHERE c.transporter_id = tr_transporters.id AND lower(c.city) = lower(${String(v)})))`,
      },
    }),
    trInquiries: new PgRecordTable<Inquiry, { status: string; vehicle: string; from: string; to: string }>(db, {
      table: 'tr_inquiries',
      cols: ['id', 'inq_no', 'date', ...PLACE_COLS, 'material', 'weight_mt', 'vehicle', 'pickup_date', 'delivery_type', 'freight_paid_by', 'budget_paise', 'remarks', 'status'],
      entity: 'transport_inquiries',
      unique: { tr_inquiries_no_uq: 'inqNo' },
      search: ['inq_no', 'material'],
      sortable: { date: { col: 'date' }, inqNo: text('inq_no') },
      defaultSort: '-date',
      filters: dateRange('date'),
      flat: ({ from, to, ...r }) => ({ ...r, ...placeFlat('from', from), ...placeFlat('to', to) }),
      nest: (r) => ({ ...without(r, PLACE_KEYS), from: placeNest(r, 'from'), to: placeNest(r, 'to') }) as unknown as Inquiry,
    }),
    trRateCmps: new PgRecordTable<RateComparison, { status: string; inquiryId: string }>(db, {
      table: 'tr_rate_comparisons',
      cols: ['id', 'rc_no', 'inquiry_id', 'selected', 'justification', 'status', 'approval_no', 'trail'],
      entity: 'transport_rate_comparisons',
      unique: { tr_rate_comparisons_no_uq: 'rcNo', tr_rate_comparisons_inquiry_uq: 'inquiryId' },
      json: ['trail'],
      children: [
        {
          field: 'quotes',
          table: 'tr_quotes',
          fk: 'rc_id',
          map: { transporterId: 'transporter_id', transporterName: 'transporter_name', ratePaise: 'rate_paise', transit: 'transit', mgWeightMt: 'mg_weight_mt', rating: 'rating', phone: 'phone' },
          order: 'line_no',
          toRow: ((rcId: string, q: Quote, i: number) => ({ ...q, rcId, lineNo: i + 1 })) as ChildSpec['toRow'],
        },
      ],
      search: ['rc_no', 'approval_no'],
      sortable: { rcNo: text('rc_no') },
      defaultSort: '-createdAt',
    }),
    trOrders: new PgRecordTable<FreightOrder, { status: string; transporterId: string; from: string; to: string }>(db, {
      table: 'tr_orders',
      cols: [
        'id', 'order_no', 'rc_id', 'inquiry_id', 'date', 'transporter_id', 'transporter_name', 'transporter_contact', 'transporter_phone', 'transporter_gstin', 'transporter_address',
        'transporter_city', 'transporter_state', 'transporter_credit', ...PLACE_COLS, 'vehicle', 'material', 'weight_mt', 'pickup_date', 'delivery_type', 'freight_paid_by', 'rate_paise',
        'transit', 'status', 'delivered_on', 'remarks',
      ],
      entity: 'transport_orders',
      unique: { tr_orders_no_uq: 'orderNo', tr_orders_live_uq: 'rcId' },
      search: ['order_no', 'material'],
      sortable: { date: { col: 'date' }, orderNo: text('order_no'), ratePaise: { col: 'rate_paise' } },
      defaultSort: '-date',
      filters: dateRange('date'),
      flat: ({ transporter, from, to, ...r }) => ({
        ...r,
        ...(transporter ? Object.fromEntries(Object.entries(SNAPSHOT).map(([k, stored]) => [stored, transporter[k as keyof typeof transporter]])) : {}),
        ...placeFlat('from', from),
        ...placeFlat('to', to),
      }),
      nest: (r) =>
        ({
          ...without(r, [...PLACE_KEYS, ...Object.values(SNAPSHOT)]),
          transporter: Object.fromEntries(Object.entries(SNAPSHOT).map(([k, stored]) => [k, r[stored]])),
          from: placeNest(r, 'from'),
          to: placeNest(r, 'to'),
        }) as unknown as FreightOrder,
    }),
  };
}
