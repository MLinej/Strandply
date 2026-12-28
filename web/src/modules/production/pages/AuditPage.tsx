import { History, Search } from 'lucide-react';
import type { ActivityEntryView } from '@contracts/admin';
import { DataTable, EmptyState, Input, Pagination, Pill, type Column } from '@/components/ui';
import { usePageSize } from '@/lib/page-size';
import { useSearchParam, useUrlState } from '../../samples/ui/list-state';
import { PageHeader } from '../../samples/ui/PageHeader';
import { useProductionAudit } from '../api';
const stamp = (iso: string) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

const PAGE_SIZE = 50;
const AREA: Record<string, string> = { production_plan: 'Plan', production_hotpress: 'Hot press', production_chipping: 'Chipping', production_resin: 'Resin', production_cutting: 'Cutting', production_summary: 'Summary', production_mdo: 'MDO', production_matt: 'Matt weight', production_wip: 'WIP', production_fy: 'Financial year', production_report: 'Report' };

/** Every Stock change, export and print, newest first. */
export function AuditPage() {
  const url = useUrlState([] as const);
  const [pageSize, setPageSize] = usePageSize(PAGE_SIZE);
  const [search, setSearch] = useSearchParam(url);
  const list = useProductionAudit({ q: url.q || undefined, page: url.page, pageSize });
  const columns: Column<ActivityEntryView>[] = [
    { id: 'when', header: 'When', width: '170px', className: 'text-muted tabular-nums', cell: (a) => stamp(a.createdAt) },
    {
      id: 'who',
      header: 'By',
      width: '170px',
      cell: (a) => (
        <span className="flex flex-col leading-tight">
          <span className="font-medium">{a.userName ?? 'System'}</span>
          {a.userRole && <span className="text-caption text-faint">{a.userRole}</span>}
        </span>
      ),
    },
    { id: 'area', header: 'Area', width: '120px', cell: (a) => <Pill>{AREA[a.entityType ?? ''] ?? a.entityType}</Pill> },
    { id: 'action', header: 'Action', width: '120px', cell: (a) => a.action },
    { id: 'details', header: 'Details', cell: (a) => a.details },
  ];
  return (
    <div className="flex flex-col gap-3.5 p-6">
      <PageHeader title="Production audit trail" description="Every production document, sign-off, matt correction, WIP adjustment, export and print, newest first." />
      <Input aria-label="Search audit trail" icon={Search} placeholder="User or details" value={search} onChange={(e) => setSearch(e.target.value)} containerClassName="w-[280px]" />
      <DataTable
        label="Production audit trail"
        columns={columns}
        rows={list.data?.rows ?? []}
        getRowId={(a) => a.id}
        minWidth={900}
        loading={list.isLoading}
        empty={<EmptyState icon={History} title="Nothing recorded yet" />}
        footer={(list.data?.total ?? 0) > 0 && <Pagination page={url.page} pageSize={pageSize} onPageSizeChange={setPageSize} total={list.data!.total} onPageChange={(n) => url.set({ page: n })} />}
      />
    </div>
  );
}
