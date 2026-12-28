import { Building2, Copy, Download, Eye, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { PARTY_CATEGORIES, PARTY_STATUSES, PARTY_TYPES, type PartyCategory, type PartyReviewPair, type PartyStatus, type PartyType, type PartyView } from '@contracts/sampletrack';
import { useSession } from '@/app/session';
import { Button, DataTable, EmptyState, Input, MenuItem, MenuSeparator, Modal, MultiSelect, Paged, Pagination, Select, type Column, useToast } from '@/components/ui';
import { usePageSize } from '@/lib/page-size';
import { exportParties, inUseOf, useDeleteParty, useParties, usePartyReview } from '../api';
import { PartyForm } from '../components/PartyForm';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { errorMessage } from '../ui/errors';
import { multiParam, useSearchParam, useUrlState } from '../ui/list-state';
import { PageHeader } from '../ui/PageHeader';
import { RowMenu, runAndClose } from '../ui/RowMenu';
import { sortMapping } from '../ui/table-sort';
import { PartyProfile, PartyStatusPill } from './PartyProfile';

const PAGE_SIZE = 10;
const SORT = sortMapping({ code: 'code', name: 'name', city: 'city', type: 'type', status: 'status' });

const typeTone = (t: PartyType) =>
  t === 'New Lead' ? <span className="rounded-full bg-purple-light px-2 text-label font-semibold text-purple">New lead</span> : <span className="rounded-full bg-green-light px-2 text-label font-semibold text-green">Customer</span>;

/** Look-alike parties for a Party Master admin to open and merge (Common Party Master §9). */
function ReviewDialog({ open, onClose, onOpen }: { open: boolean; onClose: () => void; onOpen: (id: string) => void }) {
  const q = usePartyReview(open);
  const pairs = q.data ?? [];
  const cell = (m: PartyReviewPair['a']) => (
    <button type="button" className="text-left hover:underline" onClick={() => onOpen(m.id)}>
      <span className="mr-1.5 font-mono text-sm text-muted">{m.code}</span>
      <strong>{m.name}</strong>
      <span className="block text-caption text-faint">
        {[m.city, m.state].filter(Boolean).join(', ') || 'no city'}
        {m.status !== 'Active' ? ` · ${m.status}` : ''}
      </span>
    </button>
  );
  return (
    <Modal open={open} onClose={onClose} size="xl" title="Possible duplicate parties" description="Same rules as the duplicate check. Open a party and use “Merge into…” to fold one into the other; nothing is merged automatically.">
      {q.isLoading ? (
        <p className="text-base text-muted">Checking…</p>
      ) : pairs.length === 0 ? (
        <p className="text-base text-muted">No look-alike parties found.</p>
      ) : (
        <Paged rows={pairs} name="Look-alikes">
          {(page) => (
            <table className="w-full text-sm">
              <thead className="text-label font-semibold uppercase tracking-label text-muted">
                <tr>
                  <th className="py-1 text-left">Party</th>
                  <th className="py-1 text-left">Looks like</th>
                  <th className="py-1 text-left">Why</th>
                </tr>
              </thead>
              <tbody>
                {page.map((x) => (
                  <tr key={`${x.a.id}|${x.b.id}`} className="border-t border-divider align-top">
                    <td className="py-1.5 pr-2">{cell(x.a)}</td>
                    <td className="py-1.5 pr-2">{cell(x.b)}</td>
                    <td className="py-1.5 text-muted">{x.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Paged>
      )}
    </Modal>
  );
}

/** Party database (legacy renderPartyTable / saveParty / delParty / exportParties). */
export function PartiesPage() {
  const toast = useToast();
  const { canDo } = useSession();
  const url = useUrlState(['type', 'category', 'status'] as const);
  const [pageSize, setPageSize] = usePageSize(PAGE_SIZE);
  const [search, setSearch] = useSearchParam(url);
  const query = {
    q: url.q || undefined,
    sort: url.sort || undefined,
    page: url.page,
    pageSize,
    filters: { type: (url.values.type || undefined) as PartyType | undefined, category: (url.values.category || undefined) as PartyCategory | undefined, status: (url.values.status || undefined) as PartyStatus | undefined },
  };
  const list = useParties(query, { enabled: !url.open });
  const [form, setForm] = useState<PartyView | 'new' | null>(null);
  const [toDelete, setToDelete] = useState<PartyView | null>(null);
  const [review, setReview] = useState(false);
  const remove = useDeleteParty();
  const canEdit = canDo('edit');
  const master = canDo('party_master');
  if (url.open) return <PartyProfile id={url.open} onBack={() => url.set({ open: null, page: url.page })} onOpen={(id) => url.set({ open: id })} />;

  async function onDelete() {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast({ tone: 'success', title: `${toDelete.name} deleted` });
      if (url.open === toDelete.id) url.set({ open: null });
    } catch (err) {
      const used = inUseOf(err);
      toast({ tone: 'error', title: 'Can’t delete this party', description: used ? `It is used by ${used.requests} request(s) and ${used.dispatches} dispatch(es).` : errorMessage(err) });
    }
    setToDelete(null);
  }

  const columns: Column<PartyView>[] = [
    { id: 'code', header: 'Code', width: '96px', sortValue: (p) => p.code, className: 'font-mono text-sm text-muted', cell: (p) => p.code },
    {
      id: 'name',
      header: 'Party',
      sortValue: (p) => p.name,
      cell: (p) => (
        <span className="flex flex-col leading-tight">
          <span className="font-semibold">{p.name}</span>
          <span className="text-caption text-faint">{[p.category ?? 'Type not set', p.crmCustomerId ? 'In CRM' : null].filter(Boolean).join(' · ')}</span>
        </span>
      ),
    },
    { id: 'contact', header: 'Contact', width: '150px', cell: (p) => p.contact ?? '—' },
    { id: 'mobile', header: 'Mobile', width: '118px', className: 'font-mono text-sm', cell: (p) => (p.mobile || p.mobile2 ? [p.mobile, p.mobile2].filter(Boolean).map((m) => <div key={m}>{m}</div>) : '—') },
    { id: 'city', header: 'City', width: '170px', sortValue: (p) => p.city, cell: (p) => [p.city, p.state].filter(Boolean).join(', ') || '—' },
    { id: 'type', header: 'Relationship', width: '110px', sortValue: (p) => p.type, cell: (p) => typeTone(p.type) },
    { id: 'status', header: 'Status', width: '110px', sortValue: (p) => p.status, cell: (p) => <PartyStatusPill s={p.status} /> },
    { id: 'assigned', header: 'Assigned to', width: '140px', className: 'text-muted', cell: (p) => p.assignedUserName ?? '—' },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      width: '48px',
      align: 'right',
      cell: (p) => (
        <RowMenu label={`Actions for ${p.name}`}>
          {(close) => (
            <>
              <MenuItem icon={Eye} onClick={runAndClose(close, () => url.set({ open: p.id, page: url.page }))}>
                View
              </MenuItem>
              {canEdit && (
                <MenuItem icon={Pencil} onClick={runAndClose(close, () => setForm(p))}>
                  Edit
                </MenuItem>
              )}
              {canDo('delete') && (
                <>
                  <MenuSeparator />
                  <MenuItem icon={Trash2} className="text-primary" onClick={runAndClose(close, () => setToDelete(p))}>
                    Delete
                  </MenuItem>
                </>
              )}
            </>
          )}
        </RowMenu>
      ),
    },
  ];

  const filtered = !!(url.q || url.values.type || url.values.category || url.values.status);

  return (
    <div className="flex flex-col gap-3.5 p-6">
      <PageHeader
        title="Party Master"
        description="One record per party, shared by Samples and CRM. Open a party for its samples, follow-ups and history."
        actions={
          <>
            {master && (
              <Button icon={Copy} onClick={() => setReview(true)}>
                Review duplicates
              </Button>
            )}
            {canDo('export') && (
              <Button icon={Download} onClick={() => exportParties({ q: query.q, sort: query.sort, filters: query.filters }).catch((err) => toast({ tone: 'error', title: 'Export failed', description: errorMessage(err) }))}>
                Export Excel
              </Button>
            )}
            {canEdit && (
              <Button variant="primary" icon={Plus} onClick={() => setForm('new')}>
                Add party
              </Button>
            )}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2.5">
        <Input aria-label="Search parties" icon={Search} placeholder="Code, name, contact, mobile, GST or city" value={search} onChange={(e) => setSearch(e.target.value)} containerClassName="w-[320px]" />
        <Select
          aria-label="Party type"
          placeholder="All party types"
          options={PARTY_CATEGORIES.map((t) => ({ value: t, label: t }))}
          value={url.values.category ?? ''}
          onChange={(e) => url.set({ category: e.target.value || null, page: 1 })}
          containerClassName="w-[190px]"
        />
        <Select
          aria-label="Status"
          placeholder="All but merged"
          options={PARTY_STATUSES.map((t) => ({ value: t, label: t }))}
          value={url.values.status ?? ''}
          onChange={(e) => url.set({ status: e.target.value || null, page: 1 })}
          containerClassName="w-[160px]"
        />
        <MultiSelect aria-label="Relationship" placeholder="Customers and leads" options={PARTY_TYPES.map((t) => ({ value: t, label: t }))} {...multiParam(url, 'type')} containerClassName="w-[200px]" />
      </div>
      <DataTable
        label="Parties"
        columns={columns}
        rows={list.data?.rows ?? []}
        getRowId={(r) => r.id}
        minWidth={1080}
        loading={list.isLoading}
        sort={SORT.fromApi(url.sort)}
        onSortChange={(s) => url.set({ sort: SORT.toApi(s) ?? null })}
        manualSort
        onRowClick={(r) => url.set({ open: r.id, page: url.page })}
        empty={
          <EmptyState
            icon={Building2}
            title={filtered ? 'No parties match' : 'No parties yet'}
            action={
              filtered && (
                <Button
                  onClick={() => {
                    setSearch('');
                    url.set({ q: null, type: null, category: null, status: null });
                  }}
                >
                  Clear filters
                </Button>
              )
            }
          />
        }
        footer={(list.data?.total ?? 0) > 0 && <Pagination page={url.page} pageSize={pageSize} onPageSizeChange={setPageSize} total={list.data!.total} onPageChange={(n) => url.set({ page: n })} />}
      />

      <PartyForm
        open={form !== null}
        party={form === 'new' ? null : form}
        onClose={() => setForm(null)}
        onSaved={(saved) => {
          setForm(null);
          url.set({ open: saved.id, page: url.page });
        }}
        onUseExisting={(m) => {
          setForm(null);
          url.set({ open: m.id, page: url.page });
        }}
      />
      <ReviewDialog
        open={review}
        onClose={() => setReview(false)}
        onOpen={(id) => {
          setReview(false);
          url.set({ open: id });
        }}
      />
      <ConfirmDialog open={!!toDelete} title={`Delete ${toDelete?.name ?? ''}?`} confirmLabel="Delete" danger busy={remove.isPending} onConfirm={onDelete} onClose={() => setToDelete(null)}>
        A party used by a request or dispatch, or with a CRM profile, can’t be deleted. Mark it Inactive instead.
      </ConfirmDialog>
    </div>
  );
}
