// Common Party Master setup on memory-backend data: the same steps as db/migrations/0014_party_master.sql.
// Exact duplicate parties after the oldest go to Under Review, and every live CRM customer is linked to the party with
// the same Name + City + State, or to a new party made from its profile.
import { PARTY_CATEGORIES, partyKey, type Party, type PartyCategory } from '../contracts/sampletrack';
import type { MemoryData } from '../repos/memory';

const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const mobile10 = (s: string | null) => (s ?? '').replace(/\D/g, '').match(/([6-9]\d{9})$/)?.[1] ?? null;
const categoryOf = (t: string | null): PartyCategory | null => ((PARTY_CATEGORIES as readonly string[]).includes(t ?? '') ? (t as PartyCategory) : null);
const byAge = <T extends { createdAt: string; id: string }>(a: T, b: T) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

export function setUpPartyMaster(data: Partial<MemoryData>, at: string): void {
  const parties = (data.parties ?? []) as Party[];
  for (const p of parties) {
    p.category ??= null;
    p.status ??= 'Active';
    p.mergedIntoId ??= null;
    p.dupOverride ??= false;
  }
  const live = () => parties.filter((p) => !p.deletedAt && p.status !== 'Merged');
  const seen = new Set<string>();
  for (const p of live().sort(byAge)) {
    const k = partyKey(p.name, p.city, p.state);
    if (!k) continue;
    if (seen.has(k)) Object.assign(p, { dupOverride: true, status: 'Under Review', updatedAt: at });
    seen.add(k);
  }

  const states = data.states ?? [];
  const counters = data.counters ?? [];
  let pty = counters.find((c) => c.name === 'PTY');
  if (!pty) {
    pty = { name: 'PTY', lastValue: parties.length, createdBy: null, createdAt: at, updatedAt: at, deletedAt: null };
    counters.push(pty);
    data.counters = counters;
  }
  const customers = data.crmCustomers ?? [];
  for (const c of customers) c.partyId ??= null;
  const linked = new Set(customers.filter((c) => !c.deletedAt && c.partyId).map((c) => c.partyId));

  for (const c of customers.filter((x) => !x.deletedAt && !x.partyId).sort(byAge)) {
    const state = states.find((s) => s.name.toLowerCase() === (c.state ?? '').trim().toLowerCase())?.name ?? null;
    const k = partyKey(c.companyName, c.city, state);
    const sameKey = k ? live().filter((p) => partyKey(p.name, p.city, p.state) === k) : [];
    let party = sameKey.filter((p) => !linked.has(p.id)).sort((a, b) => Number(a.dupOverride) - Number(b.dupOverride) || byAge(a, b))[0];
    const category = categoryOf(c.customerType);
    const gst = c.gstin && GSTIN.test(c.gstin.trim().toUpperCase()) ? c.gstin.trim().toUpperCase() : null;
    if (party) {
      party.category ??= category;
      party.gst ??= gst;
      party.updatedAt = at;
    } else {
      const clash = sameKey.length > 0;
      pty.lastValue += 1;
      pty.updatedAt = at;
      const mob = mobile10(c.mobile);
      const mob2 = mobile10(c.mobile2);
      party = {
        id: `pty-${c.id}`,
        code: `PTY-${String(pty.lastValue).padStart(4, '0')}`,
        name: c.companyName.trim(),
        contact: c.contactPerson?.trim() || null,
        mobile: mob,
        mobile2: mob2 === mob ? null : mob2,
        email: c.email?.trim().toLowerCase() || null,
        gst,
        address: c.address?.trim() || null,
        city: c.city?.trim() || null,
        state,
        pin: c.pincode && /^[1-9]\d{5}$/.test(c.pincode.trim()) ? c.pincode.trim() : null,
        industry: null,
        type: 'Existing Customer',
        category,
        status: clash ? 'Under Review' : 'Active',
        mergedIntoId: null,
        dupOverride: clash,
        assignedUserId: null,
        remarks: 'Added from the CRM customer profile when the Party Master was set up',
        createdBy: c.createdBy,
        createdAt: c.createdAt,
        updatedAt: at,
        deletedAt: null,
      };
      parties.push(party);
    }
    linked.add(party.id);
    Object.assign(c, { partyId: party.id, companyName: party.name, city: party.city, state: party.state, gstin: party.gst, customerType: party.category, updatedAt: at });
  }
  data.parties = parties;
}

/**
 * Sales joins the Party Master: the same steps as db/migrations/0015_sales_party_master.sql. Every live Sales record
 * is linked to the party with the same Name + City + State that has no Sales record yet, or to a new party made from it.
 */
export function setUpSalesParties(data: Partial<MemoryData>, at: string): void {
  const parties = (data.parties ?? []) as Party[];
  const states = data.states ?? [];
  const counters = data.counters ?? [];
  let pty = counters.find((c) => c.name === 'PTY');
  if (!pty) {
    pty = { name: 'PTY', lastValue: parties.length, createdBy: null, createdAt: at, updatedAt: at, deletedAt: null };
    counters.push(pty);
    data.counters = counters;
  }
  const live = () => parties.filter((p) => !p.deletedAt && p.status !== 'Merged');
  const customers = data.slCustomers ?? [];
  for (const c of customers) c.partyId ??= null;
  const linked = new Set(customers.filter((c) => !c.deletedAt && c.partyId).map((c) => c.partyId));
  const categoryOfDealer = (t: string): PartyCategory => (t === 'OEM' || t === 'Distributor' || t === 'Dealer' ? t : 'Other');

  for (const c of customers.filter((x) => !x.deletedAt && !x.partyId).sort(byAge)) {
    const state = states.find((s) => s.name.toLowerCase() === (c.state ?? '').trim().toLowerCase())?.name ?? null;
    const k = partyKey(c.name, c.city, state);
    const sameKey = k ? live().filter((p) => partyKey(p.name, p.city, p.state) === k) : [];
    let party = sameKey.filter((p) => !linked.has(p.id)).sort((a, b) => Number(a.dupOverride) - Number(b.dupOverride) || byAge(a, b))[0];
    const gst = c.gstin && GSTIN.test(c.gstin.trim().toUpperCase()) ? c.gstin.trim().toUpperCase() : null;
    if (party) {
      party.gst ??= gst;
      party.category ??= c.dealerType === 'Internal Company' ? null : categoryOfDealer(c.dealerType);
      party.updatedAt = at;
    } else {
      const clash = sameKey.length > 0;
      pty.lastValue += 1;
      pty.updatedAt = at;
      const mob = mobile10(c.mobile1);
      const mob2 = mobile10(c.mobile2);
      party = {
        id: `pty-s-${c.id}`,
        code: `PTY-${String(pty.lastValue).padStart(4, '0')}`,
        name: c.name.trim(),
        contact: c.contactPerson?.trim() || null,
        mobile: mob,
        mobile2: mob2 === mob ? null : mob2,
        email: c.email?.trim().toLowerCase() || null,
        gst,
        address: c.address?.trim() || null,
        city: c.city?.trim() || null,
        state,
        pin: c.pincode && /^[1-9]\d{5}$/.test(c.pincode.trim()) ? c.pincode.trim() : null,
        industry: null,
        type: 'Existing Customer',
        category: categoryOfDealer(c.dealerType),
        status: clash ? 'Under Review' : 'Active',
        mergedIntoId: null,
        dupOverride: clash,
        assignedUserId: null,
        remarks: 'Added from the Sales party master when Sales joined the Party Master',
        createdBy: c.createdBy,
        createdAt: c.createdAt,
        updatedAt: at,
        deletedAt: null,
      };
      parties.push(party);
    }
    linked.add(party.id);
    Object.assign(c, { partyId: party.id, city: party.city, state: party.state, gstin: party.gst ?? c.gstin, updatedAt: at });
  }
  data.parties = parties;
}
