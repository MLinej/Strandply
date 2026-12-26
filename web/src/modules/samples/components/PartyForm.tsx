import { AlertTriangle, Ban, CheckCircle2 } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { CLOSED_PARTY_STATUSES, INDUSTRIES, PARTY_CATEGORIES, PARTY_TYPES, type DuplicatePartyDetails, type PartyInput, type PartyMatch, type PartyType, type PartyView } from '@contracts/sampletrack';
import { useSession } from '@/app/session';
import { Button, Input, Modal, Select, useToast } from '@/components/ui';
import { duplicateOf, stateForCity, useCityOptions, useCreateParty, usePartyAssignees, usePartyCheck, useStates, useUpdateParty } from '../api';
import { errorMessage, fieldErrors } from '../ui/errors';
import { useDebounced } from '../ui/list-state';

type Form = Required<{ [K in Exclude<keyof PartyInput, 'overrideReason'>]: string }>;
const EMPTY: Form = { name: '', contact: '', mobile: '', mobile2: '', email: '', gst: '', address: '', city: '', state: '', pin: '', industry: '', type: 'Existing Customer', category: '', assignedUserId: '', remarks: '' };
/** Core identity (Common Party Master §3.2): once set, only a Party Master admin changes these. */
const CORE = ['name', 'city', 'state', 'gst', 'category'] as const;

/** One matching party in the duplicate panel or dialog, with "Use this party" where the form allows it. */
function MatchRow({ m, onUse }: { m: PartyMatch; onUse?: (m: PartyMatch) => void }) {
  const closed = CLOSED_PARTY_STATUSES.includes(m.status);
  return (
    <li className="flex items-center gap-2 py-1">
      <span className="min-w-0 flex-1">
        <span className="mr-1.5 font-mono text-sm text-muted">{m.code}</span>
        <strong className="text-ink">{m.name}</strong>
        {!m.hidden && <span className="text-muted"> · {[m.city, m.state].filter(Boolean).join(', ') || 'no city'}</span>}
        {m.gst && <span className="text-faint"> · {m.gst}</span>}
        {m.status !== 'Active' && <span className="text-faint"> · {m.status}</span>}
        <span className="block text-caption text-faint">
          {m.reason}
          {m.hidden && ' · Ask your manager or an admin to assign it to you.'}
        </span>
      </span>
      {onUse && !closed && !m.hidden && (
        <Button size="sm" onClick={() => onUse(m)}>
          Use this party
        </Button>
      )}
    </li>
  );
}

/**
 * Add or edit a party in the one Party Master (shared by Samples and CRM). While a new party is typed in, parties
 * with the same Name + City + State (blocked) or a similar name, GSTIN or mobile (a warning) are listed, so the
 * existing one can be picked instead. On save the server checks again: an exact match can only be saved by a Party
 * Master admin with a reason. `onUseExisting` lets the caller take an existing party (a form's party picker).
 */
export function PartyForm({
  open,
  party,
  initial,
  onClose,
  onSaved,
  onUseExisting,
}: {
  open: boolean;
  party: PartyView | null;
  /** Prefill for a new party (e.g. the name typed into a picker). */
  initial?: Partial<Form>;
  onClose: () => void;
  onSaved: (p: PartyView) => void;
  onUseExisting?: (m: PartyMatch) => void;
}) {
  const toast = useToast();
  const { canDo } = useSession();
  const master = canDo('party_master');
  const create = useCreateParty();
  const update = useUpdateParty();
  const states = useStates().data ?? [];
  const cities = useCityOptions().data;
  const assignees = usePartyAssignees().data ?? [];
  const cityList = useId();
  const [f, setF] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [dup, setDup] = useState<(DuplicatePartyDetails & { kind: 'exact' | 'similar' }) | null>(null);
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setDup(null);
    setReason('');
    setF(party ? (Object.fromEntries(Object.keys(EMPTY).map((k) => [k, (party as unknown as Record<string, string | null>)[k] ?? ''])) as Form) : { ...EMPTY, ...initial });
    // Only on open.
  }, [open, party]);

  const set = (k: keyof Form) => (v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    setErrors((e) => ({ ...e, [k]: '' }));
  };
  // Legacy onCityChange: picking a known city fills its state.
  const onCity = (city: string) => setF((x) => ({ ...x, city, state: stateForCity(cities, city) ?? x.state }));
  const locked = (k: (typeof CORE)[number]) => !!party && !master && !!(party as unknown as Record<string, unknown>)[k];

  // Debounce a string: a new object every render would never settle.
  const watch = JSON.parse(useDebounced(JSON.stringify({ name: f.name, city: f.city, state: f.state, gst: f.gst, mobile: f.mobile }), 350)) as { name: string; city: string; state: string; gst: string; mobile: string };
  const changedIdentity = !party || CORE.some((k) => (party as unknown as Record<string, unknown>)[k] !== (f[k] || null)) || (party.mobile ?? '') !== f.mobile;
  const check = usePartyCheck({ ...watch, excludeId: party?.id }, open && changedIdentity).data;
  const liveExact = check?.exact ?? [];
  const liveSimilar = check?.similar ?? [];

  async function save(opts: { force?: boolean; overrideReason?: string } = {}) {
    const local: Record<string, string> = {};
    if (!f.name.trim()) local.name = 'Party name is required';
    if (!f.city.trim()) local.city = 'City is required';
    if (!f.state.trim()) local.state = 'State is required';
    if (!party && !f.category) local.category = 'Pick the party type';
    if (Object.keys(local).length) return setErrors(local);
    const all = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim() === '' ? null : v.trim()])) as unknown as PartyInput;
    all.type = f.type as PartyType;
    // An edit sends only what changed (core fields a user may not change stay out).
    const input = party ? (Object.fromEntries(Object.entries(all).filter(([k, v]) => ((party as unknown as Record<string, unknown>)[k] ?? null) !== v)) as Partial<PartyInput>) : all;
    if (opts.overrideReason) input.overrideReason = opts.overrideReason;
    try {
      const saved = party ? await update.mutateAsync({ id: party.id, input, force: opts.force }) : await create.mutateAsync({ input: input as PartyInput, force: opts.force });
      toast({ tone: 'success', title: party ? `${saved.name} updated` : `${saved.code} ${saved.name} added`, description: saved.status === 'Under Review' ? 'Saved past a duplicate warning: an admin will review it.' : undefined });
      setDup(null);
      onSaved(saved);
    } catch (err) {
      const d = duplicateOf(err);
      if (d) return setDup(d);
      setErrors(fieldErrors(err));
      toast({ tone: 'error', title: 'Couldn’t save the party', description: errorMessage(err) });
    }
  }

  const use = onUseExisting
    ? (m: PartyMatch) => {
        setDup(null);
        onUseExisting(m);
      }
    : undefined;
  const busy = create.isPending || update.isPending;

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        size="lg"
        closeOnBackdrop={false}
        title={party ? `Edit ${party.name}` : 'Add party'}
        description={party ? `Party code ${party.code} · one record shared by Samples and CRM` : 'One Party Master for Samples and CRM. A party code (PTY-0001…) is given when you save.'}
        footer={
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" type="submit" form="party-form" loading={busy}>
              {party ? 'Save changes' : 'Add party'}
            </Button>
          </>
        }
      >
        <form
          id="party-form"
          noValidate
          className="grid gap-3 sm:grid-cols-2"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            // React passes events up through portals: keep this submit away from a form the picker sits in.
            e.stopPropagation();
            void save();
          }}
        >
          <Input required label="Company / party name" value={f.name} onChange={(e) => set('name')(e.target.value)} error={errors.name} disabled={locked('name')} containerClassName="sm:col-span-2" />
          <div>
            <Input required label="City" list={cityList} placeholder="Type or pick" value={f.city} onChange={(e) => onCity(e.target.value)} error={errors.city} disabled={locked('city')} />
            <datalist id={cityList}>
              {(cities ?? []).map((c) => (
                <option key={`${c.city}|${c.state}`} value={c.city}>
                  {c.state ?? ''}
                </option>
              ))}
            </datalist>
          </div>
          <Select required label="State" placeholder="Select state" options={states.map((s) => ({ value: s.name, label: s.name }))} value={f.state} onChange={(e) => set('state')(e.target.value)} error={errors.state} disabled={locked('state')} />
          <Select
            required
            label="Party type"
            placeholder="Select type"
            options={PARTY_CATEGORIES.map((c) => ({ value: c, label: c }))}
            value={f.category}
            onChange={(e) => set('category')(e.target.value)}
            error={errors.category}
            disabled={locked('category')}
          />
          <Input label="GST number" placeholder="24AAACG1234F1Z5" value={f.gst} onChange={(e) => set('gst')(e.target.value.toUpperCase())} error={errors.gst} disabled={locked('gst')} />

          {(liveExact.length > 0 || liveSimilar.length > 0) && (
            <div className={`rounded border px-3 py-2 text-sm sm:col-span-2 ${liveExact.length ? 'border-primary/40 bg-primary-light' : 'border-amber/40 bg-amber-light'}`} role="status">
              <p className="flex items-center gap-1.5 font-semibold text-ink">
                {liveExact.length ? <Ban size={14} aria-hidden /> : <AlertTriangle size={14} aria-hidden />}
                {liveExact.length ? 'This party already exists (same name, city and state)' : 'A similar party already exists. Please verify the existing record before creating a new party.'}
              </p>
              <ul className="mt-1 divide-y divide-divider">
                {[...liveExact.map((m) => ({ ...m, reason: 'Same name, city and state' })), ...liveSimilar].map((m) => (
                  <MatchRow key={m.id} m={m} onUse={party ? undefined : use} />
                ))}
              </ul>
            </div>
          )}
          {party && !master && <p className="text-caption text-faint sm:col-span-2">Name, city, state, GSTIN and party type can be filled in when empty; changing them needs a Party Master admin.</p>}

          <Input label="Contact person" value={f.contact} onChange={(e) => set('contact')(e.target.value)} />
          <Input label="Email" type="email" value={f.email} onChange={(e) => set('email')(e.target.value)} error={errors.email} />
          <Input label="Mobile" inputMode="tel" placeholder="98765 43210" value={f.mobile} onChange={(e) => set('mobile')(e.target.value)} error={errors.mobile} />
          <Input label="Mobile 2" inputMode="tel" placeholder="Optional" value={f.mobile2} onChange={(e) => set('mobile2')(e.target.value)} error={errors.mobile2} />
          <Input label="Address" placeholder="Plot / building, street, area" value={f.address} onChange={(e) => set('address')(e.target.value)} containerClassName="sm:col-span-2" />
          <Input label="Pincode" inputMode="numeric" maxLength={6} value={f.pin} onChange={(e) => set('pin')(e.target.value)} error={errors.pin} />
          <Select label="Industry" placeholder="—" options={INDUSTRIES.map((i) => ({ value: i, label: i }))} value={f.industry} onChange={(e) => set('industry')(e.target.value)} />
          <Select label="Relationship" options={PARTY_TYPES.map((t) => ({ value: t, label: t }))} value={f.type} onChange={(e) => set('type')(e.target.value)} />
          <Select label="Assigned to" placeholder="Nobody" options={assignees.map((a) => ({ value: a.id, label: `${a.name} · ${a.role}` }))} value={f.assignedUserId} onChange={(e) => set('assignedUserId')(e.target.value)} error={errors.assignedUserId} />
          <Input label="Remarks" value={f.remarks} onChange={(e) => set('remarks')(e.target.value)} containerClassName="sm:col-span-2" />
        </form>
      </Modal>

      <Modal
        open={!!dup}
        onClose={() => setDup(null)}
        size="md"
        title={dup?.kind === 'exact' ? 'This party already exists' : 'A similar party already exists'}
        description={dup?.kind === 'exact' ? 'Same name, city and state. Use the existing party instead of making a duplicate.' : 'Please verify the existing record before creating a new party.'}
        footer={
          <>
            <Button onClick={() => setDup(null)}>Back to the form</Button>
            {dup?.kind === 'similar' && (
              <Button variant="primary" icon={CheckCircle2} loading={busy} onClick={() => void save({ force: true })}>
                It’s a different party: save
              </Button>
            )}
            {dup?.kind === 'exact' && dup.canOverride && (
              <Button variant="primary" loading={busy} disabled={reason.trim().length < 5} onClick={() => void save({ force: true, overrideReason: reason.trim() })}>
                Save as a separate party
              </Button>
            )}
          </>
        }
      >
        <ul className="divide-y divide-divider text-base">
          {[...(dup?.exact ?? []).map((m) => ({ ...m, reason: 'Same name, city and state' })), ...(dup?.similar ?? [])].map((m) => (
            <MatchRow key={m.id} m={m} onUse={party ? undefined : use} />
          ))}
        </ul>
        {dup?.kind === 'exact' &&
          (dup.canOverride ? (
            <Input label="Why is this a separate party? (admin override, logged)" value={reason} onChange={(e) => setReason(e.target.value)} containerClassName="mt-3" placeholder="e.g. second branch with its own GSTIN" />
          ) : (
            <p className="mt-3 text-sm text-muted">Only a Party Master admin can save over an existing party.</p>
          ))}
        {dup?.kind === 'similar' && !master && <p className="mt-3 text-sm text-muted">If you save it, it goes to Under Review for an admin to check.</p>}
      </Modal>
    </>
  );
}
