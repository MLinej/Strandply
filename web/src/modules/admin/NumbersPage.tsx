import { ListOrdered, RotateCcw } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { NumberSeriesView, RenumberPlan } from '@contracts/admin';
import { useSession } from '@/app/session';
import { Button, Card, DataTable, Input, Modal, useToast, type Column } from '@/components/ui';
import { errorMessage, fieldErrors } from '../samples/ui/errors';
import { useDebounced } from '../samples/ui/list-state';
import { PageHeader } from '../samples/ui/PageHeader';
import { formatDate } from '@/lib/format';
import { useNumberPreview, useNumberSeries, useRenumber, useRenumberPlan, useResetNumber } from './api';

const restartText = (s: NumberSeriesView) => (s.restarts === 'fy' ? 'Every April' : s.restarts === 'calendar' ? 'Every January' : 'Only on reset');

function ResetDialog({ series, onClose }: { series: NumberSeriesView | null; onClose: () => void }) {
  const toast = useToast();
  const reset = useResetNumber();
  const [text, setText] = useState('1');
  const [error, setError] = useState<string>();
  useEffect(() => {
    setText('1');
    setError(undefined);
  }, [series]);
  const n = /^\d{1,6}$/.test(text.trim()) ? Number(text) : 0;
  const settled = useDebounced(n, 250);
  const preview = useNumberPreview(series?.key ?? null, settled);
  const p = settled === n ? preview.data : undefined;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!series) return;
    if (!n) return setError('Enter a number from 1 to 999999');
    try {
      const saved = await reset.mutateAsync({ key: series.key, next: n });
      toast({ tone: 'success', title: `${series.label}: the next number is ${saved.nextNo}` });
      onClose();
    } catch (err) {
      setError(fieldErrors(err).next);
      toast({ tone: 'error', title: 'Couldn’t reset the number', description: errorMessage(err) });
    }
  }

  return (
    <Modal
      open={!!series}
      onClose={onClose}
      title={series ? `Reset ${series.label} number` : ''}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="number-form" loading={reset.isPending}>
            Reset number
          </Button>
        </>
      }
    >
      {series && (
        <form id="number-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-3">
          <p className="text-base text-muted">
            The next one was going to be <span className="font-semibold text-ink">{series.nextNo}</span>. Records already saved keep their numbers.
          </p>
          <Input
            required
            label="Start again from"
            inputMode="numeric"
            maxLength={6}
            value={text}
            onChange={(e) => {
              setText(e.target.value.replace(/\D/g, ''));
              setError(undefined);
            }}
            error={error}
          />
          {n > 0 && p && (
            <p role="status" className="text-base text-ink">
              {p.nextNo === p.askedNo ? (
                <>
                  The next one will be <b>{p.nextNo}</b>.
                </>
              ) : (
                <>
                  {p.askedNo} is already in use, so the next one will be <b>{p.nextNo}</b>. Numbers in use are always skipped.
                  {series.keepsDeleted ? ' Numbers of deleted records can’t be used again.' : ' To use it again, delete the old record first.'}
                </>
              )}
            </p>
          )}
        </form>
      )}
    </Modal>
  );
}

const planColumns: Column<RenumberPlan['changes'][number]>[] = [
  { id: 'date', header: 'Date', width: '34%', className: 'text-muted', cell: (c) => formatDate(c.date) },
  { id: 'old', header: 'Number now', width: '33%', className: 'tabular-nums', cell: (c) => c.oldNo },
  { id: 'new', header: 'New number', width: '33%', className: 'font-semibold tabular-nums', cell: (c) => c.newNo },
];

/** Shows every number that would change before changing any. */
function RenumberDialog({ series, onClose }: { series: NumberSeriesView | null; onClose: () => void }) {
  const toast = useToast();
  const renumber = useRenumber();
  const query = useRenumberPlan(series?.key ?? null);
  const plan = query.data;
  const count = plan?.changes.length ?? 0;

  async function run() {
    if (!series || !plan) return;
    try {
      const done = await renumber.mutateAsync({ key: series.key, changes: count });
      toast({ tone: 'success', title: `${done.changes.length} numbers changed`, description: `The next ${series.label} is ${done.nextNo}` });
      onClose();
    } catch (err) {
      toast({ tone: 'error', title: 'Couldn’t renumber', description: errorMessage(err) });
    }
  }

  return (
    <Modal
      open={!!series}
      onClose={onClose}
      title={series ? `Renumber ${series.label} by date` : ''}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={() => void run()} loading={renumber.isPending} disabled={!count || query.isFetching}>
            {count ? `Change ${count} numbers` : 'Change numbers'}
          </Button>
        </>
      }
    >
      {query.isError ? (
        <p className="text-base text-primary">{errorMessage(query.error)}</p>
      ) : !plan ? (
        <p className="text-base text-muted">Loading…</p>
      ) : !count ? (
        <p className="text-base text-muted">Nothing to change: all {plan.total} are already numbered in date order with no gaps.</p>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-base text-muted">
            All {plan.total} saved records will be numbered from 1, oldest first, with no gaps, approved ones too. {count} of them get a different number. The next new one will be{' '}
            <b className="text-ink">{plan.nextNo}</b>.
          </p>
          <p className="text-base text-ink">Copies already printed will still show the old number. The old numbers are kept in the activity log.</p>
          <DataTable label="Numbers that change" columns={planColumns} rows={plan.changes} getRowId={(c) => c.id} />
        </div>
      )}
    </Modal>
  );
}

/** Every running document number, and setting the next one (back to 1, or anything else). */
export function NumbersPage() {
  const { canDo } = useSession();
  const list = useNumberSeries();
  const [renumbering, setRenumbering] = useState<NumberSeriesView | null>(null);
  const [resetting, setResetting] = useState<NumberSeriesView | null>(null);

  const columns: Column<NumberSeriesView>[] = [
    { id: 'module', header: 'Module', width: '100px', className: 'text-muted', cell: (s) => s.module, sortValue: (s) => s.module },
    { id: 'label', header: 'Document', className: 'font-medium', cell: (s) => s.label, sortValue: (s) => s.label },
    { id: 'next', header: 'Next number', width: '130px', className: 'font-semibold tabular-nums', cell: (s) => s.nextNo },
    { id: 'restarts', header: 'Starts again', width: '115px', className: 'text-sm text-muted', cell: restartText },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      width: '222px',
      align: 'right',
      cell: (s) =>
        canDo('edit') && (
          <span className="inline-flex gap-2">
            {s.canRenumber && (
              <Button size="sm" icon={ListOrdered} aria-label={`Renumber ${s.label} by date`} onClick={() => setRenumbering(s)}>
                Renumber
              </Button>
            )}
            <Button size="sm" icon={RotateCcw} aria-label={`Reset ${s.label} number`} onClick={() => setResetting(s)}>
              Reset
            </Button>
          </span>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-3.5 p-6">
      <PageHeader title="Number series" description="The number each new document gets. Reset one to start again from 1, or from any number you choose. Renumber gives saved Production records new numbers by date, without gaps." />
      {list.isError ? (
        <Card>
          <p className="text-base text-primary">{errorMessage(list.error)}</p>
        </Card>
      ) : (
        <DataTable label="Number series" columns={columns} rows={list.data ?? []} getRowId={(s) => s.key} loading={list.isLoading} minWidth={735} />
      )}
      <RenumberDialog series={renumbering} onClose={() => setRenumbering(null)} />
      <ResetDialog series={resetting} onClose={() => setResetting(null)} />
    </div>
  );
}
