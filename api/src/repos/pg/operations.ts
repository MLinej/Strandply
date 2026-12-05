// Maintenance, Electricity, Complaints and DWPAS on PostgreSQL (all in the shared record-table shape).
import type { Complaint, CpEvent, CpFile, CpRecipient } from '../../contracts/complaints';
import type { DwDepartment, DwEmployee, DwPlan, PlanLine } from '../../contracts/dwpas';
import { BILL_CHARGES, type ElBill, type ElRate, type ElReading } from '../../contracts/electricity';
import type { MtArea, MtAssignee, TimelineEntry, WoPhoto, WorkOrder } from '../../contracts/maintenance';
import type { Sql } from './client';
import { isoJson, type ChildSpec, type Db } from './db';
import { PgRecordTable } from './records';

const text = (col: string) => ({ col, text: true });
const dateRange = (col: string) => ({
  from: (sql: Sql, v: unknown) => sql`${sql(col)} >= ${String(v)}::date`,
  to: (sql: Sql, v: unknown) => sql`${sql(col)} <= ${String(v)}::date`,
});
const child = <I>(spec: Omit<ChildSpec, 'toRow'> & { toRow: (parentId: string, item: I, i: number) => Record<string, unknown> }) => spec as ChildSpec;

// ── Maintenance ──────────────────────────────────────────────────────

export function maintenanceRepos(db: Db) {
  return {
    mtAreas: new PgRecordTable<MtArea>(db, { table: 'mt_areas', cols: ['id', 'name', 'active'], entity: 'maintenance_areas', unique: { mt_areas_name_uq: 'name' }, search: ['name'], sortable: { name: text('name') }, defaultSort: 'name' }),
    mtAssignees: new PgRecordTable<MtAssignee>(db, { table: 'mt_assignees', cols: ['id', 'name', 'active'], entity: 'maintenance_assignees', unique: { mt_assignees_name_uq: 'name' }, search: ['name'], sortable: { name: text('name') }, defaultSort: 'name' }),
    mtWorkOrders: new PgRecordTable<WorkOrder>(db, {
      table: 'mt_work_orders',
      cols: ['id', 'wo_no', 'title', 'category', 'area', 'priority', 'status', 'assignee', 'description', 'notes', 'due_date', 'completed_on', 'equipment', 'station'],
      entity: 'work_orders',
      unique: { mt_work_orders_no_uq: 'woNo' },
      children: [
        child<TimelineEntry>({
          field: 'timeline',
          table: 'mt_timeline',
          fk: 'work_order_id',
          map: { id: 'id', type: 'type', text: 'text', by: 'by_user', byName: 'by_name', at: 'at' },
          order: 'at, id',
          toRow: (workOrderId, { by, ...e }) => ({ ...e, byUser: by, workOrderId }),
        }),
        child<WoPhoto>({
          field: 'photos',
          table: 'mt_work_order_photos',
          fk: 'work_order_id',
          map: { id: 'id', name: 'name', mime: 'mime', sizeBytes: 'size_bytes', uploadedAt: isoJson('uploaded_at'), uploadedBy: 'uploaded_by', uploadedByName: 'uploaded_by_name' },
          order: 'uploaded_at, id',
          toRow: (workOrderId, p) => ({ ...p, workOrderId }),
        }),
      ],
      search: ['wo_no', 'title', 'assignee'],
      sortable: { dueDate: { col: 'due_date' }, woNo: text('wo_no'), priority: text('priority'), status: text('status') },
      defaultSort: '-createdAt',
      filters: {
        overdueAsOf: (sql, v) => sql`status <> 'Completed' AND due_date < ${String(v)}::date`,
        // The raised date is created_at's (UTC) date, as the memory backend compares createdAt's date part.
        from: (sql, v) => sql`(created_at AT TIME ZONE 'UTC')::date >= ${String(v)}::date`,
        to: (sql, v) => sql`(created_at AT TIME ZONE 'UTC')::date <= ${String(v)}::date`,
      },
    }),
  };
}

// ── Electricity ──────────────────────────────────────────────────────

/** charges.demand ↔ demand_paise …; invoice ↔ invoice_name / mime / size_bytes / blob_key. */
const chargeField = (k: string) => `${k}Paise`;
const billFlat = ({ charges, invoice, ...r }: Partial<ElBill>) => ({
  ...r,
  ...(charges ? Object.fromEntries(BILL_CHARGES.map((k) => [chargeField(k), charges[k]])) : {}),
  ...(invoice !== undefined ? { invoiceName: invoice?.name ?? null, invoiceMime: invoice?.mime ?? null, invoiceSizeBytes: invoice?.sizeBytes ?? null, invoiceBlobKey: invoice?.blobKey ?? null } : {}),
});
const billNest = (r: Record<string, unknown>) => {
  const out: Record<string, unknown> = { ...r };
  const charges: Record<string, unknown> = {};
  for (const k of BILL_CHARGES) {
    charges[k] = r[chargeField(k)];
    delete out[chargeField(k)];
  }
  for (const k of ['invoiceName', 'invoiceMime', 'invoiceSizeBytes', 'invoiceBlobKey']) delete out[k];
  const invoice = r.invoiceName ? { name: r.invoiceName, mime: r.invoiceMime, sizeBytes: r.invoiceSizeBytes, blobKey: r.invoiceBlobKey } : null;
  return { ...out, charges, invoice } as unknown as ElBill;
};

export function electricityRepos(db: Db) {
  return {
    elRates: new PgRecordTable<ElRate, { kind: string }>(db, {
      table: 'el_rates', cols: ['id', 'kind', 'value', 'effective_from'], entity: 'electricity_rates', unique: { el_rates_kind_date_uq: 'effectiveFrom' }, search: [],
      sortable: { effectiveFrom: { col: 'effective_from' } }, defaultSort: 'effectiveFrom',
    }),
    elReadings: new PgRecordTable<ElReading, { shift: string; from: string; to: string }>(db, {
      table: 'el_readings', cols: ['id', 'date', 'shift', 'time', 'at', 'kwh', 'pf', 'night_kwh', 'remarks'], entity: 'meter_readings', unique: { el_readings_at_uq: 'at' }, search: ['remarks'],
      sortable: { at: { col: 'at' }, kwh: { col: 'kwh' } }, defaultSort: '-at', filters: dateRange('date'),
    }),
    elBills: new PgRecordTable<ElBill, { from: string; to: string }>(db, {
      table: 'el_bills',
      cols: [
        'id', 'bill_date', 'due_date', 'paid_date', 'advance_payment_paise', 'kwh_reading', 'kvarh_reading', 'pf', 'night_units', ...BILL_CHARGES.map((k) => chargeField(k).replace(/([A-Z])/g, '_$1').toLowerCase()),
        'net_payable_paise', 'total_payable_paise', 'remarks', 'invoice_name', 'invoice_mime', 'invoice_size_bytes', 'invoice_blob_key',
      ],
      entity: 'electricity_bills',
      unique: { el_bills_date_uq: 'billDate' },
      search: ['remarks'],
      sortable: { billDate: { col: 'bill_date' } },
      defaultSort: '-billDate',
      filters: dateRange('bill_date'),
      flat: billFlat,
      nest: billNest,
    }),
  };
}

// ── Complaints ───────────────────────────────────────────────────────

const FILE_JSON = (alias: string) => `json_build_object('id', ${alias}.id, 'kind', ${alias}.kind, 'name', ${alias}.name, 'mime', ${alias}.mime, 'sizeBytes', ${alias}.size_bytes, 'blobKey', ${alias}.blob_key)`;

/** Complaint photos: a photo taken off is marked removed (its bytes stay for a retention job), never deleted. */
async function writePhotos(sql: Sql, complaintId: string, photos: CpFile[]) {
  const keep = photos.map((p) => p.id);
  await sql`UPDATE cp_files SET removed_at = now() WHERE complaint_id = ${complaintId} AND event_id IS NULL AND removed_at IS NULL ${keep.length ? sql`AND id NOT IN ${sql(keep)}` : sql``}`;
  if (!photos.length) return;
  await sql`INSERT INTO cp_files ${sql(photos.map((p, i) => ({ ...p, complaintId, eventId: null, lineNo: i + 1 })))}
    ON CONFLICT (id) DO UPDATE SET line_no = EXCLUDED.line_no, removed_at = NULL`;
}

/** The timeline is append-mostly: events (and the files attached to them) are added or updated, not dropped. */
async function writeTimeline(sql: Sql, complaintId: string, events: CpEvent[]) {
  if (!events.length) return;
  await sql`INSERT INTO cp_events ${sql(events.map(({ files: _f, by, ...e }) => ({ ...e, byUser: by, complaintId })))}
    ON CONFLICT (id) DO UPDATE SET type = EXCLUDED.type, text = EXCLUDED.text, by_user = EXCLUDED.by_user, by_name = EXCLUDED.by_name, at = EXCLUDED.at`;
  const files = events.flatMap((e) => e.files.map((f, i) => ({ ...f, complaintId, eventId: e.id, lineNo: i + 1 })));
  if (files.length) await sql`INSERT INTO cp_files ${sql(files)} ON CONFLICT (id) DO NOTHING`;
}

export function complaintsRepos(db: Db) {
  return {
    complaints: new PgRecordTable<Complaint>(db, {
      table: 'complaints',
      cols: [
        'id', 'complaint_no', 'date', 'salesman', 'customer_id', 'customer_name', 'customer_phone', 'customer_location', 'invoice_id', 'invoice_no', 'material', 'category', 'priority',
        'description', 'recipient_name', 'recipient_email', 'status', 'resolved_on',
      ],
      entity: 'complaints',
      unique: { complaints_no_uq: 'complaintNo' },
      children: [
        child<CpFile>({ field: 'photos', table: 'cp_files', fk: 'complaint_id', map: Object.fromEntries(['id', 'kind', 'name', 'mime', 'sizeBytes', 'blobKey'].map((k) => [k, k.replace(/([A-Z])/g, '_$1').toLowerCase()])), where: 'event_id IS NULL AND removed_at IS NULL', order: 'line_no', toRow: () => ({}), write: writePhotos as ChildSpec['write'] }),
        child<CpEvent>({
          field: 'timeline',
          table: 'cp_events',
          fk: 'complaint_id',
          map: {
            id: 'id', type: 'type', text: 'text', by: 'by_user', byName: 'by_name', at: 'at',
            files: `coalesce((SELECT json_agg(${FILE_JSON('f')} ORDER BY f.line_no) FROM cp_files f WHERE f.event_id = cp_events.id), '[]'::json)`,
          },
          order: 'at, id',
          toRow: () => ({}),
          write: writeTimeline as ChildSpec['write'],
        }),
      ],
      search: ['complaint_no', 'customer_name', 'salesman', 'description', 'invoice_no'],
      sortable: { date: { col: 'date' }, complaintNo: text('complaint_no'), priority: text('priority') },
      defaultSort: '-date',
      filters: { ...dateRange('date'), open: (sql, v) => (v === true || v === 'true' ? sql`status IN ('Open', 'In Progress')` : sql`status NOT IN ('Open', 'In Progress')`) },
    }),
    cpRecipients: new PgRecordTable<CpRecipient>(db, {
      table: 'cp_recipients', cols: ['id', 'name', 'role', 'email', 'active'], entity: 'complaint_recipients', unique: { cp_recipients_name_uq: 'name' }, search: ['name', 'email'],
      sortable: { name: text('name') }, defaultSort: 'name',
    }),
  };
}

// ── DWPAS ────────────────────────────────────────────────────────────

const PLAN_LINE = ['department', 'head', 'work', 'qty', 'unit', 'skilled', 'unskilled', 'machine', 'priority', 'operator', 'actualQty', 'actualSkilled', 'actualUnskilled', 'reason', 'headRemarks'];

export function dwpasRepos(db: Db) {
  return {
    dwDepartments: new PgRecordTable<DwDepartment>(db, {
      table: 'dw_departments', cols: ['id', 'name', 'code', 'head', 'description', 'active'], entity: 'dwpas_departments', unique: { dw_departments_name_uq: 'name' }, search: ['name', 'code', 'head'],
      sortable: { name: text('name') }, defaultSort: 'name',
    }),
    dwEmployees: new PgRecordTable<DwEmployee>(db, {
      table: 'dw_employees', cols: ['id', 'code', 'name', 'department', 'designation', 'type', 'active'], entity: 'dwpas_employees', unique: { dw_employees_name_uq: 'name', dw_employees_code_uq: 'code' },
      search: ['name', 'code', 'department', 'designation'], sortable: { name: text('name'), code: text('code') }, defaultSort: 'name',
    }),
    dwPlans: new PgRecordTable<DwPlan, { status: string; from: string; to: string }>(db, {
      table: 'dw_plans',
      cols: ['id', 'date', 'type', 'prepared_by', 'remarks', 'status', 'trail'],
      entity: 'work_plans',
      unique: { dw_plans_date_uq: 'date' },
      json: ['trail'],
      children: [
        child<PlanLine>({
          field: 'lines', table: 'dw_plan_lines', fk: 'plan_id', map: Object.fromEntries(PLAN_LINE.map((k) => [k, k.replace(/([A-Z])/g, '_$1').toLowerCase()])), order: 'line_no',
          toRow: (planId, l, i) => ({ ...l, planId, lineNo: i + 1 }),
        }),
      ],
      search: ['prepared_by', 'type', 'remarks', 'date'],
      sortable: { date: { col: 'date' } },
      defaultSort: '-date',
      filters: dateRange('date'),
    }),
  };
}
