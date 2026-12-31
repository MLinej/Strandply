// Every running document number in the ERP: how it looks, which counter it uses and where the numbers already
// given are kept. nextNumber() is the only way a new record gets its number; it skips numbers in use, so an admin
// can restart any series (Admin → Number series) without two records ending up with the same one.
import { counterName, docNumber, type Firm } from '../contracts/sales';
import { DOC_KINDS, type DocKind } from '../contracts/production';
import { fyOf } from '../contracts/purchase';
import type { Repos } from '../repos';
import type { NumberedRecord } from '../repos/workflow';
import type { TableName } from '../repos/memory/store';

/** Where a series' numbers are stored. */
export interface NumberColumn {
  /** Memory table and field. */
  table: TableName;
  field: string;
  /** PostgreSQL table and column. */
  pg: [table: string, column: string];
  /** Deleted records keep their number for good (the unique index covers them too). */
  keepsDeleted?: boolean;
}

export interface NumberSeries {
  key: string;
  module: string;
  label: string;
  /** What the number's year part comes from: the financial or the calendar year of the document. */
  year: 'fy' | 'calendar' | null;
  /** A new year starts again at 1 by itself. */
  restarts: boolean;
  /** Saved records can be numbered again in date order. Only where nothing else keeps a copy of the number. */
  renumber?: boolean;
  /** `y` is "2026-27", "2026" or "" depending on `year`. */
  counter: (y: string) => string;
  format: (n: number, y: string) => string;
  column: NumberColumn;
}

const pad = (n: number, width: number) => String(n).padStart(width, '0');

const production = (kind: DocKind, table: TableName, pgTable: string) => prod(kind, DOC_KINDS[kind].label, DOC_KINDS[kind].prefix, table, pgTable);
const prod = (key: string, label: string, prefix: string, table: TableName, pgTable: string): NumberSeries => ({
  key, module: 'Production', label, year: null, restarts: false, renumber: true,
  counter: () => `PR-${prefix}`,
  format: (n) => `${prefix}-${pad(n, 4)}`,
  column: { table, field: 'docNo', pg: [pgTable, 'doc_no'] },
});

const sales = (kind: 'proforma' | 'order' | 'invoice', label: string, firm: Firm, column: NumberColumn): NumberSeries => ({
  key: `sales_${kind}_${firm}`, module: 'Sales', label: firm === 'llp' ? label : `${label} (OSB)`, year: 'fy', restarts: true,
  counter: (y) => counterName(kind, firm, y),
  format: (n, y) => docNumber(kind, firm, n, y),
  column,
});

/** PREFIX-26-001: year part, then the number. */
const dashed = (key: string, module: string, label: string, prefix: string, counter: string, year: 'fy' | 'calendar', column: NumberColumn, width = 3): NumberSeries => ({
  key, module, label, year, restarts: true,
  counter: (y) => (year === 'fy' ? `${counter}-${y}` : `${counter}-${y.slice(2)}`),
  format: (n, y) => `${prefix}-${y.slice(2, 4)}-${pad(n, width)}`,
  column,
});

/** PREFIX/26-27/0001. */
const slashed = (key: string, module: string, label: string, prefix: string, counter: string, column: NumberColumn): NumberSeries => ({
  key, module, label, year: 'fy', restarts: true,
  counter: (y) => `${counter}-${y}`,
  format: (n, y) => `${prefix}/${y.slice(2)}/${pad(n, 4)}`,
  column,
});

/** PREFIX-0001, never restarting. */
const plain = (key: string, label: string, prefix: string, column: NumberColumn): NumberSeries => ({
  key, module: 'Samples', label, year: null, restarts: false,
  counter: () => prefix,
  format: (n) => `${prefix}-${pad(n, 4)}`,
  column: { ...column, keepsDeleted: true },
});

const stock = (key: string, label: string, prefix: string, column: NumberColumn): NumberSeries => ({
  key, module: 'Stock', label, year: 'calendar', restarts: true,
  counter: (y) => `${prefix}-${y}`,
  format: (n, y) => `${prefix}/${y}/${pad(n, 3)}`,
  column: { ...column, keepsDeleted: true },
});

export const NUMBER_SERIES = [
  production('chipping', 'prChipping', 'pr_chipping'),
  production('plan', 'prPlans', 'pr_plans'),
  production('hotpress', 'prHotpress', 'pr_hotpress'),
  production('resin', 'prResin', 'pr_resin'),
  production('cutting', 'prCutting', 'pr_cutting'),
  production('summary', 'prSummary', 'pr_summaries'),
  production('mdo', 'prMdo', 'pr_mdo'),
  prod('matt', 'Matt weight batch', 'MWB', 'prMatt', 'pr_matt_batches'),
  prod('wip', 'WIP Nilgiri batch', 'WIP', 'prWip', 'pr_wip_batches'),
  sales('proforma', 'Proforma invoice', 'llp', { table: 'slProformas', field: 'piNo', pg: ['sl_proformas', 'pi_no'] }),
  sales('proforma', 'Proforma invoice', 'osb', { table: 'slProformas', field: 'piNo', pg: ['sl_proformas', 'pi_no'] }),
  sales('order', 'Sales order', 'llp', { table: 'slOrders', field: 'soNo', pg: ['sl_orders', 'so_no'] }),
  sales('order', 'Sales order', 'osb', { table: 'slOrders', field: 'soNo', pg: ['sl_orders', 'so_no'] }),
  sales('invoice', 'Sales invoice', 'llp', { table: 'slInvoices', field: 'invNo', pg: ['sl_invoices', 'inv_no'] }),
  sales('invoice', 'Sales invoice', 'osb', { table: 'slInvoices', field: 'invNo', pg: ['sl_invoices', 'inv_no'] }),
  plain('party', 'Party code', 'PTY', { table: 'parties', field: 'code', pg: ['st_parties', 'code'] }),
  plain('request', 'Sample request', 'REQ', { table: 'requests', field: 'reqNo', pg: ['st_requests', 'req_no'] }),
  plain('dispatch', 'Sample dispatch', 'DSP', { table: 'dispatches', field: 'dspNo', pg: ['st_dispatches', 'dsp_no'] }),
  slashed('quotation', 'CRM', 'Quotation', 'QT', 'CRM-QT', { table: 'crmQuotations', field: 'quoteNo', pg: ['crm_quotations', 'quote_no'] }),
  slashed('order_won', 'CRM', 'Order won', 'ORD', 'CRM-ORD', { table: 'crmWon', field: 'orderNo', pg: ['crm_orders_won', 'order_no'] }),
  dashed('po', 'Purchase', 'Purchase order', 'PO', 'PO', 'calendar', { table: 'puOrders', field: 'poNo', pg: ['pu_orders', 'po_no'] }),
  dashed('purchase_return', 'Purchase', 'Purchase return', 'RET', 'RET', 'calendar', { table: 'puReturns', field: 'returnNo', pg: ['pu_returns', 'return_no'] }),
  slashed('mrn', 'Stores', 'MRN', 'MRN', 'MRN', { table: 'stoMrns', field: 'mrnNo', pg: ['sto_mrns', 'mrn_no'] }),
  slashed('grn', 'Stores', 'GRN', 'GRN', 'GRN', { table: 'stoGrns', field: 'grnNo', pg: ['sto_grns', 'grn_no'] }),
  stock('issue_slip', 'Issue slip', 'ISS', { table: 'skSlips', field: 'slipNo', pg: ['sk_slips', 'slip_no'] }),
  stock('return_slip', 'Material return slip', 'MRS', { table: 'skSlips', field: 'slipNo', pg: ['sk_slips', 'slip_no'] }),
  stock('reclass', 'Stock reclassification', 'STR', { table: 'skReclass', field: 'strNo', pg: ['sk_reclass', 'str_no'] }),
  dashed('vendor', 'Vendors', 'Vendor code', 'SPL-VEN', 'VEN', 'calendar', { table: 'vendors', field: 'code', pg: ['vn_vendors', 'code'] }),
  dashed('vendor_product', 'Vendors', 'Vendor product code', 'SPL-P', 'VP', 'calendar', { table: 'vnProducts', field: 'code', pg: ['vn_products', 'code'] }),
  // One running number for all transporters; only the year part changes.
  { ...dashed('transporter', 'Transport', 'Transporter code', 'TRP', 'TR-TRP', 'fy', { table: 'trTransporters', field: 'code', pg: ['tr_transporters', 'code'] }), restarts: false, counter: () => 'TR-TRP' },
  dashed('freight_inquiry', 'Transport', 'Freight inquiry', 'INQ', 'TR-INQ', 'fy', { table: 'trInquiries', field: 'inqNo', pg: ['tr_inquiries', 'inq_no'] }),
  dashed('rate_comparison', 'Transport', 'Rate comparison', 'RC', 'TR-RC', 'fy', { table: 'trRateCmps', field: 'rcNo', pg: ['tr_rate_comparisons', 'rc_no'] }),
  dashed('freight_approval', 'Transport', 'Freight approval', 'FRA', 'TR-FRA', 'fy', { table: 'trRateCmps', field: 'approvalNo', pg: ['tr_rate_comparisons', 'approval_no'] }),
  dashed('freight_order', 'Transport', 'Freight order', 'SFO', 'TR-SFO', 'fy', { table: 'trOrders', field: 'orderNo', pg: ['tr_orders', 'order_no'] }),
  dashed('work_order', 'Maintenance', 'Work order', 'WO', 'MT-WO', 'fy', { table: 'mtWorkOrders', field: 'woNo', pg: ['mt_work_orders', 'wo_no'] }, 4),
  slashed('complaint', 'Complaints', 'Complaint', 'CMP', 'CP', { table: 'complaints', field: 'complaintNo', pg: ['complaints', 'complaint_no'] }),
] as const satisfies readonly NumberSeries[];

export const seriesByKey = (key: string): NumberSeries | undefined => NUMBER_SERIES.find((s) => s.key === key);

const mustFind = (key: string): NumberSeries => {
  const s = seriesByKey(key);
  if (!s) throw new Error(`No number series "${key}"`);
  return s;
};

/** The year a document dated `date` is numbered in ("" when the series has none). */
export const seriesYear = (s: NumberSeries, date: string) => (s.year === 'fy' ? fyOf(date) : s.year === 'calendar' ? date.slice(0, 4) : '');

const WINDOW = 200;

/** `from`, or the first number after it that no record has. */
export async function firstFree(repos: Repos, s: NumberSeries, from: number, y: string): Promise<number> {
  for (let n = from; ; n += WINDOW) {
    const nos = Array.from({ length: WINDOW }, (_, i) => s.format(n + i, y));
    const used = new Set(await repos.counters.used(s.column, nos));
    const i = nos.findIndex((no) => !used.has(no));
    if (i >= 0) return n + i;
  }
}

/**
 * The next number for a document dated `date` (YYYY-MM-DD). Must run in the unit of work that inserts the row: the
 * counter stays locked until then, and a failed insert gives the number back.
 */
export async function nextNumber(tx: Repos, key: string, date: string, at: string): Promise<string> {
  const s = mustFind(key);
  const y = seriesYear(s, date);
  const n = await tx.counters.next(s.counter(y), at);
  const free = await firstFree(tx, s, n, y);
  if (free !== n) await tx.counters.set(s.counter(y), free, at);
  return s.format(free, y);
}

/** Saved records numbered 1, 2, 3… by date; records of one day keep the order they have now. */
export function renumberByDate(s: NumberSeries, records: NumberedRecord[]) {
  const n = (no: string) => Number(/\d+$/.exec(no)?.[0] ?? Infinity);
  return [...records]
    .sort((a, b) => a.date.localeCompare(b.date) || n(a.no) - n(b.no) || a.id.localeCompare(b.id))
    .map((r, i) => ({ ...r, newNo: s.format(i + 1, '') }));
}

/** The number the next document would get, without using it up. */
export async function peekNumber(repos: Repos, key: string, date: string): Promise<string> {
  const s = mustFind(key);
  const y = seriesYear(s, date);
  return s.format(await firstFree(repos, s, (await repos.counters.current(s.counter(y))) + 1, y), y);
}
