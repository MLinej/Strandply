// Common Party Master: the rules every module uses to compare parties (Strandply Common Party Master spec §4).
// The API runs them at entry (GET /sampletrack/parties/check) and again at save; migration 0014 uses the same
// normalisation in SQL (party_norm), so keep the two in step.

/** Party types (spec §3.1 "Party Type"). CRM's customer types are the same list. */
export const PARTY_CATEGORIES = ['Customer', 'Dealer', 'Distributor', 'Architect', 'OEM', 'Contractor', 'Builder', 'Furniture Manufacturer', 'Plywood/Hardware Dealer', 'Project Customer', 'Other'] as const;
export type PartyCategory = (typeof PARTY_CATEGORIES)[number];

/** Active: in use. Inactive: kept for history, no new samples or CRM profiles. Under Review: saved past a duplicate warning, for an admin to check. Merged: folded into another party. */
export const PARTY_STATUSES = ['Active', 'Inactive', 'Under Review', 'Merged'] as const;
export type PartyStatus = (typeof PARTY_STATUSES)[number];

/** Parties in these states can't be picked for a new sample request, dispatch or CRM profile. */
export const CLOSED_PARTY_STATUSES: readonly PartyStatus[] = ['Inactive', 'Merged'];

/**
 * Lower case, "&" read as "and", every run of punctuation / spacing becomes one space, trimmed.
 * "ABC  Plywood." and "abc plywood" both give "abc plywood". Same as SQL party_norm().
 */
export function partyNorm(s: string | null | undefined): string {
  return (s ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The exact-duplicate key: normalised name + city + state. Null until all three are filled. */
export function partyKey(name: string | null | undefined, city: string | null | undefined, state: string | null | undefined): string | null {
  const [n, c, s] = [partyNorm(name), partyNorm(city), partyNorm(state)];
  return n && c && s ? `${n}|${c}|${s}` : null;
}

/** Words that don't tell two companies apart ("ABC Plywood Pvt. Ltd." ≈ "M/s ABC Plywood"). */
const NOISE = new Set(['m', 's', 'ms', 'the', 'and', 'pvt', 'private', 'ltd', 'limited', 'llp', 'co', 'company', 'corp', 'corporation', 'inc', 'firm']);
export function partyCore(name: string | null | undefined): string {
  return partyNorm(name)
    .split(' ')
    .filter((w) => w && !NOISE.has(w))
    .join(' ');
}

/** A sample request or dispatch of a party, for its profile. */
export interface PartySampleRow {
  kind: 'request' | 'dispatch';
  id: string;
  no: string;
  date: string;
  status: string;
  /** Products (request) or the dispatch's description. */
  products: string;
  /** Request: who asked. Dispatch: courier / transport and tracking no. */
  detail: string | null;
  deliveredDate: string | null;
  /** Dispatch: the request it fills. */
  linkedNo: string | null;
}

/** Numbers in a name tell businesses apart ("Shop 12" is not "Shop 13"). */
const digitsOf = (s: string) => s.replace(/\D/g, '');
const digits10 = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '').slice(-10);

/** Edit distance, stopping early once it passes `max`. */
function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, cur[j]!);
    }
    if (best > max) return false;
    prev = cur;
  }
  return prev[b.length]! <= max;
}

export interface PartyLike {
  id: string;
  name: string;
  city: string | null;
  state: string | null;
  gst: string | null;
  mobile: string | null;
  mobile2: string | null;
  status: PartyStatus;
  deletedAt?: string | null;
}

export interface PartyCandidate {
  name: string;
  city?: string | null;
  state?: string | null;
  gst?: string | null;
  mobile?: string | null;
  mobile2?: string | null;
}

/**
 * Compares a party being entered with the existing ones (spec §4).
 * exact: same normalised Name + City + State (blocks a normal save).
 * similar: same name elsewhere, a close spelling in the same city, the same GSTIN or the same mobile (a warning).
 * Merged and deleted parties are skipped; `excludeId` is the party being edited.
 */
export function matchParties<P extends PartyLike>(input: PartyCandidate, parties: P[], excludeId?: string): { exact: P[]; similar: { party: P; reason: string }[] } {
  const key = partyKey(input.name, input.city, input.state);
  const name = partyNorm(input.name);
  const core = partyCore(input.name);
  const city = partyNorm(input.city);
  const state = partyNorm(input.state);
  const gst = (input.gst ?? '').trim().toUpperCase();
  const mobiles = [digits10(input.mobile), digits10(input.mobile2)].filter((m) => m.length === 10);
  const exact: P[] = [];
  const similar: { party: P; reason: string }[] = [];
  for (const p of parties) {
    if (p.id === excludeId || p.deletedAt || p.status === 'Merged') continue;
    if (key && partyKey(p.name, p.city, p.state) === key) {
      exact.push(p);
      continue;
    }
    const pCore = partyCore(p.name);
    const sameTown = !!city && !!state && partyNorm(p.city) === city && partyNorm(p.state) === state;
    let reason: string | null = null;
    if (name && (partyNorm(p.name) === name || (core && pCore === core))) reason = sameTown ? 'Same name' : 'Same name in another city or state';
    else if (sameTown && core && pCore && digitsOf(core) === digitsOf(pCore) && ((core.length >= 4 && pCore.length >= 4 && (core.includes(pCore) || pCore.includes(core))) || within(core, pCore, core.length >= 10 ? 2 : 1))) reason = 'Similar name in the same city';
    else if (gst && p.gst && p.gst.toUpperCase() === gst) reason = 'Same GSTIN';
    else if (mobiles.length && [digits10(p.mobile), digits10(p.mobile2)].some((m) => m.length === 10 && mobiles.includes(m))) reason = 'Same mobile';
    if (reason) similar.push({ party: p, reason });
  }
  return { exact, similar: similar.slice(0, 10) };
}
