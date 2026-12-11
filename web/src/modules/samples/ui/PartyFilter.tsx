import { useParty } from '../api';
import { PartyPicker } from './PartyPicker';

/**
 * "All parties" filter for list and report pages: searches as you type, so every party can be
 * picked however many there are. The chosen party's id lives in the URL; its name is looked up.
 */
export function PartyFilter({ partyId, onChange, label = null, className }: { partyId: string; onChange: (id: string | null) => void; label?: string | null; className?: string }) {
  const party = useParty(partyId || undefined).data;
  const value = partyId ? { id: partyId, code: party?.code, name: party?.name ?? '…', city: party?.city ?? null } : null;
  return <PartyPicker label={label} placeholder="All parties" value={value} onChange={(p) => onChange(p?.id ?? null)} className={className} />;
}
