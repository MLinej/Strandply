// SampleTrack requests, dispatches and notifications on PostgreSQL.
import {
  DISPATCH_STATUSES,
  REQUEST_STATUSES,
  type Dispatch,
  type DispatchHistoryEntry,
  type DispatchHistoryView,
  type DispatchStatus,
  type Notification,
  type NotificationFeedFilters,
  type NotificationView,
  type RequestFilters,
  type RequestStatus,
  type RequestView,
  type SampleRequest,
  type SampleRequestItem,
} from '../../contracts/sampletrack';
import type { NewRow } from '../masters';
import type { ListQuery } from '../types';
import type { DispatchListFilters, DispatchPatch, DispatchRepo, DispatchRow, NotificationFilters, NotificationRepo, NotificationScope, RequestCountQuery, RequestPatch, RequestRepo } from '../workflow';
import type { Sql } from './client';
import { anyOf, atomic, contains, listPage, listWhere, mapUnique, PgSoftTable, type Db, type Fragment, type ListSpec } from './db';

const AUDIT = ['created_by', 'created_at', 'updated_at', 'deleted_at'];
const REQ_COLS = ['id', 'req_no', 'date', 'party_id', 'purpose', 'priority', 'required_dispatch_date', 'requested_by_user_id', 'remarks', 'status', 'approved_by', 'approved_at', ...AUDIT];
const ITEM_COLS = ['id', 'request_id', 'line_no', 'product_id', 'product_name', 'board', 'thickness', 'size', 'qty_value', 'qty_unit', 'qty_raw', ...AUDIT];
const DSP_COLS = ['id', 'dsp_no', 'date', 'party_id', 'mode', 'courier_id', 'courier_name_manual', 'tracking_no', 'vehicle_no', 'driver_details', 'expected_delivery_date', 'freight_paise', 'weight_kg', 'dimensions', 'product_description', 'linked_request_id', 'remarks', 'status', 'delivered_date', ...AUDIT];
const HIST_COLS = ['id', 'dispatch_id', 'status', 'changed_by', 'changed_at', 'note', ...AUDIT];
const NOTE_COLS = ['id', 'type', 'title', 'message', 'entity_type', 'entity_id', 'target_user_id', ...AUDIT];

const qualified = (alias: string, cols: string[]) => cols.map((c) => `${alias}.${c}`);
const zeroCounts = <S extends string>(statuses: readonly S[], rows: { status: S; n: number }[]) => {
  const out = Object.fromEntries(statuses.map((s) => [s, 0])) as Record<S, number>;
  for (const r of rows) out[r.status] = r.n;
  return out;
};

// ── Requests ─────────────────────────────────────────────────────────

type RequestBase = Omit<RequestView, 'items'>;

export class PgRequestRepo implements RequestRepo {
  private readonly table: PgSoftTable<SampleRequest>;

  constructor(private readonly db: Db) {
    this.table = new PgSoftTable(db, 'st_requests', REQ_COLS, 'requests', { st_requests_req_no_uq: 'reqNo' });
  }

  /** The request joined to its party and people; `q` also matches product names on live lines. */
  private spec(): ListSpec {
    return {
      from: (sql) => sql`st_requests r LEFT JOIN st_parties p ON p.id = r.party_id LEFT JOIN users ru ON ru.id = r.requested_by_user_id LEFT JOIN users au ON au.id = r.approved_by`,
      columns: (sql) => sql`${sql(qualified('r', REQ_COLS))}, coalesce(p.name::text, '') AS party_name, ru.name AS requested_by_name, au.name AS approved_by_name`,
      where: (sql) => [sql`r.deleted_at IS NULL`],
      search: ['r.req_no', 'p.name', 'ru.name'],
      searchExtra: (sql, q) => [sql`EXISTS (SELECT 1 FROM st_request_items i WHERE i.request_id = r.id AND i.deleted_at IS NULL AND ${contains(sql, 'i.product_name', q)})`],
      sortable: {
        createdAt: { col: 'r.created_at' },
        date: { col: 'r.date' },
        reqNo: { col: 'r.req_no', text: true },
        status: { col: 'r.status', text: true },
        requiredDispatchDate: { col: 'r.required_dispatch_date' },
        partyName: { col: 'p.name', text: true },
      },
      defaultSort: '-createdAt',
      filters: {
        status: 'r.status',
        partyId: 'r.party_id',
        requestedByUserId: 'r.requested_by_user_id',
        dateFrom: (sql, v) => sql`r.date >= ${String(v)}::date`,
        dateTo: (sql, v) => sql`r.date <= ${String(v)}::date`,
      },
      idCol: 'r.id',
      tiebreak: ['r.created_at', 'r.id'],
    };
  }

  /** Adds each request's live lines, in lineNo order. */
  private async withItems(sql: Sql, rows: RequestBase[]): Promise<RequestView[]> {
    if (!rows.length) return [];
    const items = await sql<SampleRequestItem[]>`SELECT ${sql(ITEM_COLS)} FROM st_request_items WHERE request_id IN ${sql(rows.map((r) => r.id))} AND deleted_at IS NULL ORDER BY line_no, created_at, id`;
    return rows.map((r) => ({ ...r, items: items.filter((i) => i.requestId === r.id) }));
  }

  getById(id: string) {
    return this.table.getById(id);
  }

  async getView(id: string) {
    const sql = this.db();
    const spec = this.spec();
    const rows = await sql<RequestBase[]>`SELECT ${(spec.columns as (s: Sql) => Fragment)(sql)} FROM ${(spec.from as (s: Sql) => Fragment)(sql)} WHERE r.id = ${id} AND r.deleted_at IS NULL`;
    return (await this.withItems(sql, [...rows]))[0] ?? null;
  }

  async list(query: ListQuery<RequestFilters>) {
    const sql = this.db();
    const page = await listPage<RequestBase>(sql, query, this.spec());
    return { total: page.total, rows: await this.withItems(sql, page.rows) };
  }

  async countByStatus({ q, filters, only }: RequestCountQuery) {
    const sql = this.db();
    const { status: _tab, ...rest } = filters ?? {};
    const spec = this.spec();
    const rows = await sql<{ status: RequestStatus; n: number }[]>`SELECT r.status, count(*) AS n FROM ${(spec.from as (s: Sql) => Fragment)(sql)} WHERE ${listWhere(sql, { q, filters: rest, only }, spec)} GROUP BY r.status`;
    return zeroCounts(REQUEST_STATUSES, [...rows]);
  }

  async create(request: NewRow<SampleRequest>, items: NewRow<SampleRequestItem>[]) {
    await atomic(this.db, async (sql) => {
      await this.table.create(request);
      if (items.length) await sql`INSERT INTO st_request_items ${sql(items)}`;
    });
    return (await this.getView(request.id))!;
  }

  update(id: string, patch: RequestPatch) {
    return this.table.update(id, patch);
  }

  async replaceItems(requestId: string, items: NewRow<SampleRequestItem>[], at: string) {
    await atomic(this.db, async (sql) => {
      await sql`UPDATE st_request_items SET deleted_at = ${at}, updated_at = ${at} WHERE request_id = ${requestId} AND deleted_at IS NULL`;
      if (items.length) await sql`INSERT INTO st_request_items ${sql(items)}`;
    });
  }

  async setStatus(id: string, from: RequestStatus[], to: RequestStatus, at: string) {
    if (!from.length) return false;
    const sql = this.db();
    return (await sql`UPDATE st_requests SET status = ${to}, updated_at = ${at} WHERE id = ${id} AND deleted_at IS NULL AND status IN ${sql(from)}`).count > 0;
  }

  async approve(id: string, by: string, at: string) {
    const sql = this.db();
    return (await sql`UPDATE st_requests SET status = 'Approved', approved_by = ${by}, approved_at = ${at}, updated_at = ${at} WHERE id = ${id} AND deleted_at IS NULL AND status = 'Pending'`).count > 0;
  }

  async softDelete(id: string, at: string) {
    return atomic(this.db, async (sql) => {
      if (!(await this.table.softDelete(id, at))) return false;
      await sql`UPDATE st_request_items SET deleted_at = ${at}, updated_at = ${at} WHERE request_id = ${id} AND deleted_at IS NULL`;
      return true;
    });
  }

  async owners() {
    const sql = this.db();
    return [...(await sql<Pick<SampleRequest, 'id' | 'partyId' | 'createdBy' | 'requestedByUserId'>[]>`SELECT id, party_id, created_by, requested_by_user_id FROM st_requests WHERE deleted_at IS NULL`)];
  }

  async usedSizesAndBoards() {
    const sql = this.db();
    const live = sql`FROM st_request_items i JOIN st_requests r ON r.id = i.request_id WHERE i.deleted_at IS NULL AND r.deleted_at IS NULL`;
    const sizes = await sql<{ v: string }[]>`SELECT DISTINCT i.size AS v ${live} AND btrim(coalesce(i.size, '')) <> ''`;
    const boards = await sql<{ v: string }[]>`SELECT DISTINCT i.board AS v ${live} AND btrim(coalesce(i.board, '')) <> ''`;
    return { sizes: sizes.map((r) => r.v), boardTypes: boards.map((r) => r.v) };
  }
}

// ── Notifications ────────────────────────────────────────────────────

export class PgNotificationRepo extends PgSoftTable<Notification> implements NotificationRepo {
  constructor(db: Db) {
    super(db, 'st_notifications', NOTE_COLS, 'notifications');
  }

  /** Addressed to `userId`, or broadcast and (for a limited user) not about a record they can't see. */
  private forUser(sql: Sql, userId: string, about: NotificationScope) {
    return about ? sql`(n.target_user_id = ${userId} OR (n.target_user_id IS NULL AND (n.entity_id IS NULL OR ${anyOf(sql, 'n.entity_id', about)})))` : sql`(n.target_user_id IS NULL OR n.target_user_id = ${userId})`;
  }

  /** Notifications `userId` can see (live, theirs to see, not cleared by them), with their read row. */
  private visible(sql: Sql, userId: string, about: NotificationScope) {
    return sql`st_notifications n LEFT JOIN st_notification_reads r ON r.notification_id = n.id AND r.user_id = ${userId}
      WHERE n.deleted_at IS NULL AND ${this.forUser(sql, userId, about)} AND r.dismissed_at IS NULL`;
  }

  list(query: ListQuery<NotificationFilters>) {
    return listPage<Notification>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['title', 'message'],
      sortable: { createdAt: { col: 'created_at' } },
      defaultSort: '-createdAt',
      filters: { type: 'type', entityType: 'entity_type', entityId: 'entity_id' },
    });
  }

  listForUser(userId: string, query: ListQuery<NotificationFeedFilters>, about: NotificationScope = null) {
    return listPage<NotificationView>(this.db(), query, {
      from: (sql) => sql`st_notifications n LEFT JOIN st_notification_reads r ON r.notification_id = n.id AND r.user_id = ${userId}`,
      columns: (sql) => sql`${sql(qualified('n', NOTE_COLS))}, (r.read_at IS NOT NULL) AS read, r.read_at`,
      where: (sql) => [sql`n.deleted_at IS NULL`, this.forUser(sql, userId, about), sql`r.dismissed_at IS NULL`],
      search: ['n.title', 'n.message'],
      sortable: { createdAt: { col: 'n.created_at' } },
      defaultSort: '-createdAt',
      filters: { unread: (sql, v) => (v ? sql`r.read_at IS NULL` : sql`TRUE`), type: 'n.type' },
      tiebreak: ['n.id'],
    });
  }

  async unreadCount(userId: string, about: NotificationScope = null) {
    const sql = this.db();
    const [r] = await sql<{ n: number }[]>`SELECT count(*) AS n FROM ${this.visible(sql, userId, about)} AND r.read_at IS NULL`;
    return r!.n;
  }

  /** Writes the per-user read row for every visible notification the condition picks. Returns how many. */
  private async upsertReads(userId: string, at: string, pick: Fragment, set: 'read' | 'dismiss', about: NotificationScope) {
    const sql = this.db();
    const res =
      set === 'read'
        ? await sql`INSERT INTO st_notification_reads (notification_id, user_id, read_at, created_by, created_at, updated_at)
            SELECT n.id, ${userId}, ${at}, ${userId}, ${at}, ${at} FROM ${this.visible(sql, userId, about)} AND ${pick}
            ON CONFLICT (notification_id, user_id) DO UPDATE SET read_at = EXCLUDED.read_at, updated_at = EXCLUDED.updated_at`
        : await sql`INSERT INTO st_notification_reads (notification_id, user_id, read_at, dismissed_at, created_by, created_at, updated_at)
            SELECT n.id, ${userId}, coalesce(r.read_at, ${at}::timestamptz), ${at}, ${userId}, ${at}, ${at} FROM ${this.visible(sql, userId, about)} AND ${pick}
            ON CONFLICT (notification_id, user_id) DO UPDATE SET read_at = EXCLUDED.read_at, dismissed_at = EXCLUDED.dismissed_at, updated_at = EXCLUDED.updated_at`;
    return res.count;
  }

  async markRead(userId: string, ids: string[], at: string, about: NotificationScope = null) {
    if (!ids.length) return 0;
    const sql = this.db();
    return this.upsertReads(userId, at, sql`n.id IN ${sql(ids)} AND r.read_at IS NULL`, 'read', about);
  }

  async markAllRead(userId: string, at: string, upTo?: string, about: NotificationScope = null) {
    const sql = this.db();
    return this.upsertReads(userId, at, upTo ? sql`r.read_at IS NULL AND n.created_at <= ${upTo}` : sql`r.read_at IS NULL`, 'read', about);
  }

  async dismiss(userId: string, at: string, { ids, upTo }: { ids?: string[]; upTo?: string }, about: NotificationScope = null) {
    const sql = this.db();
    if (ids && !ids.length) return 0;
    return this.upsertReads(userId, at, ids ? sql`n.id IN ${sql(ids)}` : upTo !== undefined ? sql`n.created_at <= ${upTo}` : sql`TRUE`, 'dismiss', about);
  }
}

// ── Dispatches ───────────────────────────────────────────────────────

export class PgDispatchRepo implements DispatchRepo {
  private readonly table: PgSoftTable<Dispatch>;

  constructor(private readonly db: Db) {
    this.table = new PgSoftTable(db, 'st_dispatches', DSP_COLS, 'dispatches', { st_dispatches_dsp_no_uq: 'dspNo' });
  }

  private spec(): ListSpec {
    return {
      from: (sql) => sql`st_dispatches d LEFT JOIN st_parties p ON p.id = d.party_id LEFT JOIN st_couriers c ON c.id = d.courier_id LEFT JOIN st_requests rq ON rq.id = d.linked_request_id`,
      columns: (sql) => sql`${sql(qualified('d', DSP_COLS))}, coalesce(p.name::text, '') AS party_name, p.city AS party_city, p.state AS party_state,
        coalesce(c.name::text, d.courier_name_manual) AS courier_name, c.tracking_url_template AS courier_template, rq.req_no AS linked_request_no`,
      where: (sql) => [sql`d.deleted_at IS NULL`],
      search: ['d.dsp_no', 'd.tracking_no', 'p.name'],
      sortable: {
        createdAt: { col: 'd.created_at' },
        date: { col: 'd.date' },
        dspNo: { col: 'd.dsp_no', text: true },
        expectedDeliveryDate: { col: 'd.expected_delivery_date' },
        status: { col: 'd.status', text: true },
        partyName: { col: 'p.name', text: true },
      },
      defaultSort: '-createdAt',
      filters: {
        mode: 'd.mode',
        status: 'd.status',
        partyId: 'd.party_id',
        courierId: 'd.courier_id',
        linkedRequestId: 'd.linked_request_id',
        dateFrom: (sql, v) => sql`d.date >= ${String(v)}::date`,
        dateTo: (sql, v) => sql`d.date <= ${String(v)}::date`,
        overdueBefore: (sql, v) => sql`d.expected_delivery_date < ${String(v)}::date AND d.status NOT IN ('Delivered', 'Returned')`,
      },
      idCol: 'd.id',
      tiebreak: ['d.created_at', 'd.id'],
    };
  }

  getById(id: string) {
    return this.table.getById(id);
  }

  async getRow(id: string) {
    const sql = this.db();
    const spec = this.spec();
    const [r] = await sql<DispatchRow[]>`SELECT ${(spec.columns as (s: Sql) => Fragment)(sql)} FROM ${(spec.from as (s: Sql) => Fragment)(sql)} WHERE d.id = ${id} AND d.deleted_at IS NULL`;
    return r ?? null;
  }

  list(query: ListQuery<DispatchListFilters>) {
    return listPage<DispatchRow>(this.db(), query, this.spec());
  }

  create(row: NewRow<Dispatch>) {
    return this.table.create(row);
  }

  update(id: string, patch: DispatchPatch) {
    return this.table.update(id, patch);
  }

  async setStatus(id: string, from: DispatchStatus, to: DispatchStatus, at: string, deliveredDate: string | null = null) {
    const sql = this.db();
    return (
      (await sql`UPDATE st_dispatches SET status = ${to}, delivered_date = ${deliveredDate}, updated_at = ${at} WHERE id = ${id} AND deleted_at IS NULL AND status = ${from}`)
        .count > 0
    );
  }

  softDelete(id: string, at: string) {
    return this.table.softDelete(id, at);
  }

  async appendHistory(entry: NewRow<DispatchHistoryEntry>) {
    const sql = this.db();
    try {
      const [h] = await sql<DispatchHistoryEntry[]>`INSERT INTO st_dispatch_history ${sql(entry)} RETURNING ${sql(HIST_COLS)}`;
      return h!;
    } catch (err) {
      throw mapUnique(err, { st_dispatch_history_pkey: ['dispatchHistory', 'id'] });
    }
  }

  async history(dispatchId: string) {
    const sql = this.db();
    return [
      ...(await sql<DispatchHistoryView[]>`
        SELECT ${sql(qualified('h', HIST_COLS))}, u.name AS changed_by_name FROM st_dispatch_history h LEFT JOIN users u ON u.id = h.changed_by
        WHERE h.dispatch_id = ${dispatchId} AND h.deleted_at IS NULL ORDER BY h.changed_at, h.created_at, h.id`),
    ];
  }

  async countByStatus(query: Pick<ListQuery<DispatchListFilters>, 'q' | 'filters' | 'only'>) {
    const sql = this.db();
    const { status: _tab, ...filters } = query.filters ?? {};
    const spec = this.spec();
    const rows = await sql<{ status: DispatchStatus; n: number }[]>`SELECT d.status, count(*) AS n FROM ${(spec.from as (s: Sql) => Fragment)(sql)} WHERE ${listWhere(sql, { q: query.q, filters, only: query.only }, spec)} GROUP BY d.status`;
    return zeroCounts(DISPATCH_STATUSES, [...rows]);
  }

  async owners() {
    const sql = this.db();
    return [...(await sql<Pick<Dispatch, 'id' | 'partyId' | 'createdBy' | 'linkedRequestId'>[]>`SELECT id, party_id, created_by, linked_request_id FROM st_dispatches WHERE deleted_at IS NULL`)];
  }

  async latestStatusAt(status: DispatchStatus, dispatchIds: string[]) {
    if (!dispatchIds.length) return {};
    const sql = this.db();
    const rows = await sql<{ dispatchId: string; at: string }[]>`
      SELECT dispatch_id, max(changed_at) AS at FROM st_dispatch_history
      WHERE deleted_at IS NULL AND status = ${status} AND dispatch_id IN ${sql(dispatchIds)} GROUP BY dispatch_id`;
    return Object.fromEntries(rows.map((r) => [r.dispatchId, r.at]));
  }
}
