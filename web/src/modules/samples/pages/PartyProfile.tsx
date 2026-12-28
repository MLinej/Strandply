import { ArrowLeft, CalendarPlus, ExternalLink, GitMerge, Pencil, ShieldCheck, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PARTY_STATUSES, type PartyStatus, type PartyView } from '@contracts/sampletrack';
import { useSession } from '@/app/session';
import { Button, Card, Input, Modal, Paged, Pill, Select, Skeleton, Tabs, useToast } from '@/components/ui';
import type { Tone } from '@/lib/status';
import { useSaveRecord } from '../../crm/api';
import { RecordForm } from '../../crm/components/RecordForm';
import { FOLLOWUP_FIELDS } from '../../crm/fields';
import { d, inr } from '../../crm/ui';
import { useMergeParty, usePartyProfile, useSetPartyStatus } from '../api';
import { PartyForm } from '../components/PartyForm';
import { DetailList } from '../ui/DetailList';
import { errorMessage } from '../ui/errors';
import { PageHeader } from '../ui/PageHeader';
import { PartyPicker, type PickedParty } from '../ui/PartyPicker';

const STATUS_TONE: Record<PartyStatus, Tone> = { Active: 'green', Inactive: 'neutral', 'Under Review': 'amber', Merged: 'purple' };
export const PartyStatusPill = ({ s }: { s: PartyStatus }) => <Pill tone={STATUS_TONE[s]}>{s}</Pill>;

type Tab = 'overview' | 'samples' | 'followups' | 'deals' | 'timeline';

function Table({ head, rows, empty }: { head: string[]; rows: React.ReactNode[][]; empty: string }) {
  if (!rows.length) return <p className="py-4 text-sm text-muted">{empty}</p>;
  return (
    <Paged rows={rows} name={head.join('|')}>
      {(page) => (
        <div className="overflow-x-auto rounded border border-border bg-card">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="bg-page text-label font-semibold uppercase tracking-label text-muted">
              <tr>
                {head.map((h) => (
                  <th key={h} className="px-3 py-1.5 text-left">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {page.map((r, i) => (
                <tr key={i} className="border-t border-divider align-top">
                  {r.map((c, j) => (
                    <td key={j} className="px-3 py-1.5">
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Paged>
  );
}

/** Status change and merge, for Party Master admins. */
function MasterDialogs({ party, mode, onClose, onMerged }: { party: PartyView; mode: 'status' | 'merge' | null; onClose: () => void; onMerged: (intoId: string) => void }) {
  const toast = useToast();
  const setStatus = useSetPartyStatus();
  const merge = useMergeParty();
  const [status, setS] = useState<string>(party.status);
  const [reason, setReason] = useState('');
  const [into, setInto] = useState<PickedParty | null>(null);
  const close = () => {
    setReason('');
    setInto(null);
    onClose();
  };
  return (
    <>
      <Modal
        open={mode === 'status'}
        onClose={close}
        size="md"
        title={`Status of ${party.code} ${party.name}`}
        description="Inactive parties keep their history but can't get new sample requests, dispatches or a CRM profile."
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button
              variant="primary"
              loading={setStatus.isPending}
              onClick={() =>
                void setStatus
                  .mutateAsync({ id: party.id, status: status as Exclude<PartyStatus, 'Merged'>, reason: reason.trim() || undefined })
                  .then(() => (toast({ tone: 'success', title: `${party.name} is ${status}` }), close()))
                  .catch((err) => toast({ tone: 'error', title: 'Couldn’t change the status', description: errorMessage(err) }))
              }
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3">
          <Select label="Status" options={PARTY_STATUSES.filter((s) => s !== 'Merged').map((s) => ({ value: s, label: s }))} value={status} onChange={(e) => setS(e.target.value)} />
          <Input label="Reason (logged)" value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </Modal>
      <Modal
        open={mode === 'merge'}
        onClose={close}
        size="md"
        title={`Merge ${party.code} ${party.name} into…`}
        description="Its sample requests, dispatches and CRM records move to the party you keep. This party stays as a Merged record pointing there. This can't be undone from the app."
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button
              variant="primary"
              icon={GitMerge}
              disabled={!into || reason.trim().length < 3}
              loading={merge.isPending}
              onClick={() =>
                void merge
                  .mutateAsync({ id: party.id, intoId: into!.id, reason: reason.trim() })
                  .then((p) => (toast({ tone: 'success', title: `Merged into ${p.code} ${p.name}` }), close(), onMerged(p.id)))
                  .catch((err) => toast({ tone: 'error', title: 'Couldn’t merge', description: errorMessage(err) }))
              }
            >
              Merge
            </Button>
          </>
        }
      >
        <div className="grid gap-3">
          <PartyPicker label="Party to keep" required value={into} onChange={setInto} />
          <Input label="Reason (logged)" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. same firm entered twice" />
        </div>
      </Modal>
    </>
  );
}

/** Party 360° (Common Party Master §6): one profile with the party's samples and CRM history, from Samples or CRM. */
export function PartyProfile({ id, onBack, onOpen }: { id: string; onBack: () => void; onOpen: (id: string) => void }) {
  const { canDo, can } = useSession();
  const q = usePartyProfile(id);
  const [tab, setTab] = useState<Tab>('overview');
  const [form, setForm] = useState<'edit' | 'fu' | 'crm' | null>(null);
  const [admin, setAdmin] = useState<'status' | 'merge' | null>(null);
  const saveCustomer = useSaveRecord('customers');
  if (q.isError) return <p className="p-6 text-base text-muted">{errorMessage(q.error)}</p>;
  const v = q.data;
  if (!v) return <Skeleton className="m-6 h-96" />;
  const p = v.party;
  const crm = v.crm;
  const canCrm = can('crm.customers') && canDo('edit');
  const master = canDo('party_master');
  const open = p.status !== 'Inactive' && p.status !== 'Merged';
  const sent = v.samples.filter((s) => s.kind === 'dispatch');
  const tabs: { value: Tab; label: string }[] = [
    { value: 'overview', label: 'Overview' },
    { value: 'samples', label: `Samples (${v.samples.length})` },
    ...(crm
      ? [
          { value: 'followups' as const, label: `Follow-ups (${crm.followups.length})` },
          { value: 'deals' as const, label: `Quotations & orders (${crm.quotations.length + crm.orders.length})` },
        ]
      : []),
    { value: 'timeline', label: 'Timeline' },
  ];

  return (
    <div className="flex flex-col gap-3.5 p-6">
      <PageHeader
        title={p.name}
        description={[p.code, p.category, [p.city, p.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
        actions={
          <>
            <Button icon={ArrowLeft} onClick={onBack}>
              All parties
            </Button>
            {canDo('edit') && p.status !== 'Merged' && (
              <Button icon={Pencil} onClick={() => setForm('edit')}>
                Edit
              </Button>
            )}
            {master && p.status !== 'Merged' && (
              <>
                <Button icon={ShieldCheck} onClick={() => setAdmin('status')}>
                  Status
                </Button>
                <Button icon={GitMerge} onClick={() => setAdmin('merge')}>
                  Merge into…
                </Button>
              </>
            )}
            {crm?.customerId && can('crm.customers') && (
              <Link to={`/crm/customers?open=${crm.customerId}`} className="inline-flex h-8 items-center gap-1.5 rounded border border-border bg-card px-3 text-base font-medium hover:bg-page">
                <ExternalLink size={14} aria-hidden /> Open in CRM
              </Link>
            )}
            {crm && !crm.customerId && canCrm && open && (
              <Button icon={UserPlus} onClick={() => setForm('crm')}>
                Add to CRM
              </Button>
            )}
            {crm?.customerId && canCrm && (
              <Button variant="primary" icon={CalendarPlus} onClick={() => setForm('fu')}>
                Log follow-up
              </Button>
            )}
          </>
        }
      />
      {v.mergedInto && (
        <p className="rounded border border-purple/30 bg-purple-light px-3 py-2 text-base">
          Merged into{' '}
          <button type="button" className="font-semibold underline" onClick={() => onOpen(v.mergedInto!.id)}>
            {v.mergedInto.code} {v.mergedInto.name}
          </button>
          . Its samples and CRM records are there now.
        </p>
      )}
      <div className="grid gap-3.5 lg:grid-cols-[1fr_300px]">
        <div className="flex min-w-0 flex-col gap-3">
          <Tabs<Tab> aria-label="Party views" items={tabs} value={tab} onChange={setTab} />
          {tab === 'overview' && (
            <Card>
              <DetailList
                items={[
                  { label: 'Party code', value: p.code },
                  { label: 'Party type', value: p.category },
                  { label: 'Status', value: <PartyStatusPill s={p.status} /> },
                  { label: 'GSTIN', value: p.gst },
                  { label: 'Contact', value: p.contact },
                  { label: 'Mobile', value: [p.mobile, p.mobile2].filter(Boolean).join(' · ') || null },
                  { label: 'Email', value: p.email },
                  { label: 'Relationship', value: p.type },
                  { label: 'Address', value: [p.address, p.city, p.state].filter(Boolean).join(', ') + (p.pin ? ` — ${p.pin}` : '') || '—', wide: true },
                  { label: 'Assigned to', value: p.assignedUserName },
                  { label: 'Salesperson (CRM)', value: crm?.salesperson ?? null },
                  { label: 'Created', value: d(p.createdAt.slice(0, 10)) },
                  ...(v.mergedFrom.length ? [{ label: 'Merged in', value: v.mergedFrom.map((m) => `${m.code} ${m.name}`).join(', '), wide: true }] : []),
                  { label: 'Remarks', value: p.remarks, wide: true },
                ]}
              />
            </Card>
          )}
          {tab === 'samples' && (
            <Table
              head={['No.', 'Date', 'Status', 'Products', 'Courier / requested by', 'Delivered']}
              rows={v.samples.map((s) => [
                <Link to={s.kind === 'request' ? `/samples/requests?open=${s.id}` : `/samples/dispatch?open=${s.id}`} className="font-medium hover:underline">
                  {s.no}
                </Link>,
                d(s.date),
                s.status,
                <span>
                  {s.products || '—'}
                  {s.linkedNo && <span className="block text-caption text-faint">for {s.linkedNo}</span>}
                </span>,
                s.detail ?? '—',
                d(s.deliveredDate),
              ])}
              empty="No samples requested or sent yet."
            />
          )}
          {tab === 'followups' && crm && (
            <Table
              head={['Date', 'Type', 'Discussion', 'Next action', 'Next date', 'Status', 'By']}
              rows={crm.followups.map((f) => [d(f.date), f.type, f.discussion ?? '—', f.nextAction ?? '—', d(f.nextFollowUpDate), f.status, f.salesperson ?? '—'])}
              empty={crm.customerId ? 'No follow-ups logged yet.' : 'Not in CRM yet: add it to CRM to log follow-ups.'}
            />
          )}
          {tab === 'deals' && crm && (
            <>
              <Table head={['Quote', 'Date', 'Product', 'Final value', 'Status']} rows={crm.quotations.map((x) => [x.quoteNo, d(x.date), x.product, inr(x.finalPaise), x.status])} empty="No quotations." />
              <Table head={['Date', 'Won / lost', 'Product', 'Value', 'Order no. / reason']} rows={crm.orders.map((x) => [d(x.date), x.kind, x.product, inr(x.valuePaise), x.note ?? '—'])} empty="No orders won or lost yet." />
            </>
          )}
          {tab === 'timeline' && (
            <ol className="flex flex-col gap-2" aria-label="Timeline">
              {v.timeline.length ? (
                v.timeline.map((e, i) => (
                  <li key={i} className="grid grid-cols-[96px_80px_150px_1fr] gap-2 border-b border-divider pb-2 text-sm">
                    <span className="tabular-nums text-muted">{d(e.date)}</span>
                    <span className="text-faint">{e.module}</span>
                    <span className="font-medium">{e.kind}</span>
                    <span>
                      {e.text}
                      {e.by && <span className="text-faint"> · {e.by}</span>}
                    </span>
                  </li>
                ))
              ) : (
                <p className="text-sm text-muted">Nothing recorded yet.</p>
              )}
            </ol>
          )}
        </div>
        <div className="flex flex-col gap-3">
          <Card title="Samples">
            <p className="text-sm">
              <strong className="tabular-nums">{v.samples.filter((s) => s.kind === 'request').length}</strong> requested · <strong className="tabular-nums">{sent.length}</strong> dispatched ·{' '}
              <strong className="tabular-nums">{sent.filter((s) => s.deliveredDate).length}</strong> delivered
            </p>
            {sent[0] && (
              <p className="mt-1 text-sm text-muted">
                Last sent {d(sent[0].date)} ({sent[0].no})
              </p>
            )}
          </Card>
          {crm && (
            <Card title="CRM" description={crm.customerId ? undefined : 'No CRM profile yet.'}>
              {crm.customerId && (
                <DetailList
                  items={[
                    { label: 'Salesperson', value: crm.salesperson },
                    { label: 'Priority', value: crm.priority },
                    { label: 'Last contact', value: d(crm.lastContactDate) },
                    { label: 'Next follow-up', value: d(crm.nextFollowUp) },
                  ]}
                />
              )}
            </Card>
          )}
        </div>
      </div>

      <PartyForm open={form === 'edit'} party={p} onClose={() => setForm(null)} onSaved={() => setForm(null)} />
      {crm?.customerId && (
        <RecordForm
          kind="followups"
          open={form === 'fu'}
          record={null}
          title={`Follow-up · ${p.name}`}
          fields={FOLLOWUP_FIELDS}
          initial={{ customerId: crm.customerId, type: sent.length ? 'Sample Discussion' : 'Call', status: 'Pending' }}
          onClose={() => (setForm(null), void q.refetch())}
        />
      )}
      <RecordForm
        kind="customers"
        open={form === 'crm'}
        record={null}
        title={`Add ${p.name} to CRM`}
        submitLabel="Add to CRM"
        fields={[
          { key: 'mobile', label: 'Mobile', required: true },
          { key: 'contactPerson', label: 'Contact person' },
          { key: 'salesperson', label: 'Salesperson', type: 'select', options: 'salespersons' },
          { key: 'leadSource', label: 'Lead source', type: 'select', options: 'sources' },
          { key: 'priority', label: 'Priority', type: 'select', options: ['Hot', 'Warm', 'Cold'], required: true },
        ]}
        initial={{ mobile: p.mobile ?? '', contactPerson: p.contact, priority: 'Warm' }}
        submit={(input) => saveCustomer.mutateAsync({ input: { ...input, partyId: p.id, email: p.email, address: p.address, pincode: p.pin, status: 'Active' } }).then(() => void q.refetch())}
        onClose={() => setForm(null)}
      />
      <MasterDialogs party={p} mode={admin} onClose={() => (setAdmin(null), void q.refetch())} onMerged={onOpen} />
    </div>
  );
}
