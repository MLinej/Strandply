import { RotateCcw } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { NumberSeriesView } from '@contracts/admin';
import { useSession } from '@/app/session';
import { Button, Card, DataTable, Input, Modal, useToast, type Column } from '@/components/ui';
import { errorMessage, fieldErrors } from '../samples/ui/errors';
import { useDebounced } from '../samples/ui/list-state';
import { PageHeader } from '../samples/ui/PageHeader';
import { useNumberPreview, useNumberSeries, useResetNumber } from './api';

const restartText = (s: NumberSeriesView) => (s.restarts === 'fy' ? `Every April (now ${s.period})` : s.restarts === 'calendar' ? `Every January (now ${s.period})` : 'Only when reset here');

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

/** Every running document number, and setting the next one (back to 1, or anything else). */
export function NumbersPage() {
  const { canDo } = useSession();
  const list = useNumberSeries();
  const [resetting, setResetting] = useState<NumberSeriesView | null>(null);

  const columns: Column<NumberSeriesView>[] = [
    { id: 'module', header: 'Module', width: '105px', className: 'text-muted', cell: (s) => s.module, sortValue: (s) => s.module },
    { id: 'label', header: 'Document', className: 'font-medium', cell: (s) => s.label, sortValue: (s) => s.label },
    { id: 'next', header: 'Next number', width: '145px', className: 'font-semibold tabular-nums', cell: (s) => s.nextNo },
    { id: 'restarts', header: 'Starts again', width: '195px', className: 'text-sm text-muted', cell: restartText },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      width: '112px',
      align: 'right',
      cell: (s) =>
        canDo('edit') && (
          <Button size="sm" icon={RotateCcw} aria-label={`Reset ${s.label} number`} onClick={() => setResetting(s)}>
            Reset
          </Button>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-3.5 p-6">
      <PageHeader title="Number series" description="The number each new document gets. Reset one to start again from 1, or from any number you choose." />
      {list.isError ? (
        <Card>
          <p className="text-base text-primary">{errorMessage(list.error)}</p>
        </Card>
      ) : (
        <DataTable label="Number series" columns={columns} rows={list.data ?? []} getRowId={(s) => s.key} loading={list.isLoading} minWidth={730} />
      )}
      <ResetDialog series={resetting} onClose={() => setResetting(null)} />
    </div>
  );
}
