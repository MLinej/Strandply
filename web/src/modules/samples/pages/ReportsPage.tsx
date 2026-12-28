import { clsx } from 'clsx';
import { BarChart3, ChevronDown, ChevronsUpDown, ChevronUp, Download, FileText, Printer } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  DISPATCH_MODES,
  DISPATCH_STATUSES,
  PENDING_DISPATCH_STATUSES,
  REPORT_KEYS,
  REPORT_ROW_TYPES,
  REQUEST_REPORTS,
  REQUEST_STATUSES,
  type DispatchMode,
  type ReportCell,
  type ReportColumn,
  type ReportFilters,
  type ReportKey,
  type ReportRowType,
  type ReportTable,
} from '@contracts/sampletrack';
import { useSession } from '@/app/session';
import { Button, Card, EmptyState, Input, KpiTile, MultiSelect, Paged, Select, Skeleton, useToast } from '@/components/ui';
import { formatAmount, formatDate } from '@/lib/format';
import { exportReport, useCouriers, useReport } from '../api';
import { printReport } from '../print/documents';
import { errorMessage } from '../ui/errors';
import { PartyFilter } from '../ui/PartyFilter';
import { listParam, multiParam, useUrlState } from '../ui/list-state';
import { PageHeader } from '../ui/PageHeader';

const ABOUT: Record<ReportKey, { title: string; note: string }> = {
  'dispatch-register': { title: 'Dispatch register', note: 'Every dispatch with all columns, records and total freight' },
  pending: { title: 'Pending samples', note: 'Open dispatches and pending requests, oldest first' },
  'party-wise': { title: 'Party-wise', note: 'Dispatches grouped by party, with freight' },
  'courier-performance': { title: 'Courier performance', note: 'Delivery rate and freight per courier' },
  'cost-tracking': { title: 'Cost tracking', note: 'Freight totals, average, and share by mode' },
  'product-analysis': { title: 'Product analysis', note: 'How often each product is requested' },
  'marketing-performance': { title: 'Marketing performance', note: 'Requests and success rate per person' },
};
/** Reports built from requests have no courier, mode or overdue. */
const NO_COURIER: ReportKey[] = REQUEST_REPORTS;

/** Statuses offered for a report (the server accepts the same lists). */
function statusOptions(key: ReportKey, type: string): string[] {
  if (NO_COURIER.includes(key)) return [...REQUEST_STATUSES];
  if (key !== 'pending') return [...DISPATCH_STATUSES];
  if (type === 'Request') return ['Pending'];
  return [...PENDING_DISPATCH_STATUSES];
}

type SortState = { key: string; dir: 'asc' | 'desc' } | null;
const nextSort = (s: SortState, key: string): SortState => (s?.key !== key ? { key, dir: 'asc' } : s.dir === 'asc' ? { key, dir: 'desc' } : null);

/** Blanks always go last; numbers by value; text A–Z with numbers inside it in order (REQ-9 before REQ-10). */
function compareCells(a: ReportCell, b: ReportCell, dir: 'asc' | 'desc') {
  const blankA = a === null || a === '';
  const blankB = b === null || b === '';
  if (blankA || blankB) return blankA === blankB ? 0 : blankA ? 1 : -1;
  const order = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), 'en', { sensitivity: 'base', numeric: true });
  return dir === 'asc' ? order : -order;
}

function show(v: ReportCell, type: ReportColumn['type']) {
  if (v === null || v === '') return '—';
  if (type === 'money' && typeof v === 'number') return formatAmount(v / 100, { symbol: true });
  if (type === 'percent') return `${v}%`;
  if (type === 'date' && typeof v === 'string') return formatDate(v);
  if (type === 'number' && typeof v === 'number') return formatAmount(v, { decimals: 0 });
  return String(v);
}
const right = (t: ReportColumn['type']) => t === 'number' || t === 'money' || t === 'percent';

function TableView({ t, multiple }: { t: ReportTable; multiple: boolean }) {
  const [sort, setSort] = useState<SortState>(null);
  const rows = useMemo(() => (sort ? [...t.rows].sort((a, b) => compareCells(a[sort.key] ?? null, b[sort.key] ?? null, sort.dir)) : t.rows), [t.rows, sort]);
  return (
    <Card flush title={multiple ? t.title : undefined}>
      {t.rows.length === 0 ? (
        <EmptyState icon={FileText} title="Nothing in this range" description="Widen the dates or clear the filters." />
      ) : (
        <Paged rows={rows} name={t.title}>
          {(page) => (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-base">
                <thead>
                  <tr className="h-row-head border-y border-divider bg-page text-label font-semibold uppercase tracking-label text-muted">
                    {t.columns.map((c) => {
                      const active = sort?.key === c.key ? sort.dir : null;
                      return (
                        <th
                          key={c.key}
                          scope="col"
                          aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : undefined}
                          className={clsx('whitespace-nowrap px-3 font-semibold', right(c.type) ? 'text-right' : 'text-left')}
                        >
                          <button
                            type="button"
                            onClick={() => setSort(nextSort(sort, c.key))}
                            className={clsx('inline-flex items-center gap-1 uppercase tracking-label hover:text-ink', right(c.type) && 'flex-row-reverse', active && 'text-ink')}
                          >
                            {c.label}
                            {active === 'asc' ? (
                              <ChevronUp size={12} strokeWidth={2} aria-hidden />
                            ) : active === 'desc' ? (
                              <ChevronDown size={12} strokeWidth={2} aria-hidden />
                            ) : (
                              <ChevronsUpDown size={12} strokeWidth={2} className="text-faint" aria-hidden />
                            )}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {page.map((r, i) => (
                    <tr key={i} className="h-row border-b border-divider">
                      {t.columns.map((c, j) => (
                        <td key={c.key} className={clsx('whitespace-nowrap px-3 py-1.5', right(c.type) && 'text-right tabular-nums', j === 0 && 'font-medium')}>
                          {show(r[c.key] ?? null, c.type)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
                {t.totals && (
                  <tfoot>
                    <tr className="h-row bg-page font-semibold">
                      {t.columns.map((c) => (
                        <td key={c.key} className={clsx('px-3', right(c.type) && 'text-right tabular-nums')}>
                          {t.totals![c.key] === undefined ? '' : show(t.totals![c.key] ?? null, c.type)}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        </Paged>
      )}
    </Card>
  );
}

/** Reports & analytics (legacy genReport / exportRptExcel / exportRptCSV), all computed on the server. */
export function ReportsPage() {
  const toast = useToast();
  const { can, canDo } = useSession();
  const url = useUrlState(['report', 'dateFrom', 'dateTo', 'partyId', 'courierId', 'type', 'status', 'mode', 'overdue'] as const);
  const key = (REPORT_KEYS as readonly string[]).includes(url.values.report) ? (url.values.report as ReportKey) : 'dispatch-register';
  const fromRequests = NO_COURIER.includes(key);
  const type = key === 'pending' && (REPORT_ROW_TYPES as readonly string[]).includes(url.values.type) ? (url.values.type as ReportRowType) : undefined;
  const statuses = statusOptions(key, type ?? '');
  const pickedStatuses = listParam(url.values.status).filter((s) => statuses.includes(s));
  const pickedModes = listParam(url.values.mode).filter((m): m is DispatchMode => (DISPATCH_MODES as readonly string[]).includes(m));
  const filters: ReportFilters = {
    dateFrom: url.values.dateFrom || undefined,
    dateTo: url.values.dateTo || undefined,
    partyId: url.values.partyId || undefined,
    courierId: fromRequests || type === 'Request' || !url.values.courierId ? undefined : listParam(url.values.courierId),
    type,
    // Several statuses as a comma list in the URL (?status=Pending,Delayed); any that don't fit this report are dropped.
    status: pickedStatuses.length ? (pickedStatuses as ReportFilters['status']) : undefined,
    mode: fromRequests || type === 'Request' || !pickedModes.length ? undefined : pickedModes,
    overdue: fromRequests || type === 'Request' ? undefined : url.values.overdue === '1' || undefined,
  };
  // Courier, mode and overdue only apply to dispatches.
  const dispatchFilters = !fromRequests && type !== 'Request';
  const anyFilter = Object.entries(filters).some(([, v]) => v !== undefined);
  const report = useReport(key, filters);
  // The party and courier filters need those lists; roles without the pages just don't get the filter.
  const couriers = useCouriers({ pageSize: 100, sort: 'name' }, { enabled: can('samples.couriers') });
  const [csvTable, setCsvTable] = useState('');
  const r = report.data;

  async function guard(title: string, fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (err) {
      toast({ tone: 'error', title, description: errorMessage(err) });
    }
  }

  return (
    <div className="flex flex-col gap-3.5 p-6">
      <PageHeader
        title="Sample reports"
        description="Figures are worked out on the server from live data, for the dates and filters you choose."
        actions={
          r && (
            <>
              {canDo('export') && (
                <>
                  {r.tables.length > 1 && (
                    <Select aria-label="Table for CSV" options={r.tables.map((t) => ({ value: t.name, label: `CSV: ${t.title}` }))} value={csvTable || r.tables[0]!.name} onChange={(e) => setCsvTable(e.target.value)} containerClassName="w-[200px]" />
                  )}
                  <Button icon={Download} onClick={() => guard('Export failed', () => exportReport(key, filters, 'csv', csvTable || undefined))}>
                    CSV
                  </Button>
                  <Button icon={Download} onClick={() => guard('Export failed', () => exportReport(key, filters, 'xlsx'))}>
                    Excel
                  </Button>
                </>
              )}
              {canDo('print') && (
                <Button icon={Printer} onClick={() => guard('Couldn’t print', () => printReport(key, filters))}>
                  Print
                </Button>
              )}
            </>
          )
        }
      />

      <div role="tablist" aria-label="Report" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        {REPORT_KEYS.map((k) => (
          <button
            key={k}
            role="tab"
            type="button"
            aria-selected={k === key}
            // Dates, party and courier carry over; the report-specific filters start again.
            onClick={() => url.set({ report: k, courierId: NO_COURIER.includes(k) ? null : url.values.courierId || null, type: null, status: null, mode: null, overdue: null })}
            className={clsx('flex flex-col gap-0.5 rounded border p-3 text-left transition-colors', k === key ? 'border-primary-border bg-primary-tint' : 'border-border bg-card hover:bg-page')}
          >
            <span className={clsx('text-base font-semibold', k === key ? 'text-primary' : 'text-ink')}>{ABOUT[k].title}</span>
            <span className="text-caption text-muted">{ABOUT[k].note}</span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-2.5">
        <Input label="From" type="date" value={url.values.dateFrom} max={url.values.dateTo || undefined} onChange={(e) => url.set({ dateFrom: e.target.value })} containerClassName="w-[170px]" />
        <Input label="To" type="date" value={url.values.dateTo} min={url.values.dateFrom || undefined} onChange={(e) => url.set({ dateTo: e.target.value })} containerClassName="w-[170px]" />
        {can('samples.parties') && (
          <PartyFilter label="Party" partyId={url.values.partyId} onChange={(partyId) => url.set({ partyId })} className="w-[220px]" />
        )}
        {key === 'pending' && (
          <Select
            label="Type"
            placeholder="Requests and dispatches"
            options={REPORT_ROW_TYPES.map((t) => ({ value: t, label: t === 'Request' ? 'Requests only' : 'Dispatches only' }))}
            value={type ?? ''}
            // Requests are only ever Pending here, so a dispatch status doesn't carry over.
            onChange={(e) => url.set({ type: e.target.value || null, status: null })}
            containerClassName="w-[200px]"
          />
        )}
        <MultiSelect
          label="Status"
          placeholder="All statuses"
          options={statuses.map((s) => ({ value: s, label: s }))}
          value={pickedStatuses}
          // Kept in the order the list shows them.
          onChange={(next) => url.set({ status: statuses.filter((s) => next.includes(s)).join(',') || null })}
          containerClassName="w-[170px]"
        />
        {can('samples.couriers') && dispatchFilters && (
          <MultiSelect label="Courier" placeholder="All couriers" options={(couriers.data?.rows ?? []).map((c) => ({ value: c.id, label: c.name }))} {...multiParam(url, 'courierId')} containerClassName="w-[200px]" />
        )}
        {dispatchFilters && (
          <MultiSelect label="Mode" placeholder="All modes" options={DISPATCH_MODES.map((m) => ({ value: m, label: m }))} value={pickedModes} onChange={(v) => url.set({ mode: v.join(',') || null })} containerClassName="w-[170px]" />
        )}
        {dispatchFilters && (
          <Select
            label="Overdue"
            placeholder="Any"
            options={[{ value: '1', label: 'Overdue only' }]}
            value={filters.overdue ? '1' : ''}
            onChange={(e) => url.set({ overdue: e.target.value || null })}
            containerClassName="w-[150px]"
          />
        )}
        {anyFilter && (
          <Button variant="ghost" onClick={() => url.set({ dateFrom: null, dateTo: null, partyId: null, courierId: null, type: null, status: null, mode: null, overdue: null })}>
            Clear
          </Button>
        )}
      </div>

      {report.isError ? (
        <Card>
          <EmptyState icon={BarChart3} title="Couldn’t build this report" description={errorMessage(report.error)} />
        </Card>
      ) : !r ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className={clsx('flex flex-col gap-3.5 transition-opacity', report.isFetching && 'opacity-60')}>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {r.summary.map((s) => (
              <KpiTile key={s.label} variant="compact" label={s.label} value={show(s.value, s.type)} />
            ))}
          </div>
          {r.tables.map((t) => (
            // Keyed by report too, so a column sort doesn't carry over to another report.
            <TableView key={`${key}-${t.name}`} t={t} multiple={r.tables.length > 1} />
          ))}
        </div>
      )}
    </div>
  );
}
