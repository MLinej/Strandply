// Sales parties come from the Common Party Master: a Sales record (sl_customers) holds the Sales-only details (dealer
// type, tax types, credit, payment terms) of one Party Master party, and takes its name, city, state and GSTIN from it.
import type { Party } from '../../contracts/sampletrack';
import { partyRefOf, taxTypeFor, type Customer, type Firm, type SalesSettings, type SalesTaxType } from '../../contracts/sales';
import { newId } from '../../lib/crypto';
import type { Repos } from '../../repos';
import { badRef, readSettings } from './common';

/** Tax type per firm: from the GSTIN's state code, else the party's state's GST code, else what the record had. */
export async function partyTaxTypes(tx: Repos, p: Pick<Party, 'gst' | 'state'>, s: SalesSettings, before?: Record<Firm, SalesTaxType>): Promise<Record<Firm, SalesTaxType>> {
  const stateCode = !p.gst && p.state ? ((await tx.states.getByName(p.state))?.gstCode ?? null) : null;
  return taxTypesFrom(p.gst?.slice(0, 2) || stateCode, s, before);
}

/** Tax types from a GST state code (two digits), or the given ones without a code. */
export function taxTypesFrom(code: string | null, s: SalesSettings, before?: Record<Firm, SalesTaxType>): Record<Firm, SalesTaxType> {
  const pick = (firm: Firm) => (code ? taxTypeFor(code, s.firmStateCodes[firm]) : (before?.[firm] ?? 'SG+CG'));
  return { llp: pick('llp'), osb: pick('osb') };
}

/** Dealer type a new Sales record gets from the party's type. */
export const dealerTypeOf = (p: Pick<Party, 'category'>) => (p.category === 'OEM' ? 'OEM' : p.category === 'Distributor' ? 'Distributor' : 'Dealer') as Customer['dealerType'];

/** Sales names stay unique: a second party with the same name is told apart by its city, then its party code. */
async function salesNameFor(tx: Repos, p: Party, exceptId: string | null): Promise<string> {
  for (const name of [p.name, p.city ? `${p.name} (${p.city})` : null, `${p.name} (${p.code})`]) {
    if (!name) continue;
    const other = await tx.salesCustomers.getByName(name);
    if (!other || other.id === exceptId) return name;
  }
  return `${p.name} (${p.code} ${p.id.slice(0, 6)})`;
}

/** The party's identity as the Sales record shows it (`before`: the record's id and tax types, if it has them). */
export async function salesIdentity(tx: Repos, p: Party, s: SalesSettings, before: { id?: string; taxTypes?: Record<Firm, SalesTaxType> } | null) {
  return {
    name: await salesNameFor(tx, p, before?.id ?? null),
    gstin: p.gst,
    city: p.city,
    state: p.state,
    taxTypes: await partyTaxTypes(tx, p, s, before?.taxTypes),
  };
}

/** The live Sales record of a party, if it has one. */
export async function salesRecordOf(tx: Repos, partyId: string): Promise<Customer | null> {
  return (await tx.salesCustomers.listAll()).find((c) => c.partyId === partyId) ?? null;
}

/** The party's Sales record, made from the party the first time it's used in Sales. */
export async function ensureSalesRecord(tx: Repos, p: Party, ctx: { at: string; actorId: string | null }): Promise<{ customer: Customer; created: boolean }> {
  const had = await salesRecordOf(tx, p.id);
  if (had) return { customer: had, created: false };
  const s = await readSettings(tx);
  const customer = await tx.salesCustomers.create({
    id: newId(),
    ...(await salesIdentity(tx, p, s, null)),
    code: null,
    dealerType: dealerTypeOf(p),
    pan: p.gst ? p.gst.slice(2, 12) : null,
    group: 'SUNDRY DEBTORS',
    address: p.address,
    country: 'India',
    pincode: p.pin,
    contactPerson: p.contact,
    mobile1: p.mobile,
    mobile2: p.mobile2,
    email: p.email,
    creditDays: 0,
    creditLimitPaise: 0,
    transportPref: null,
    paymentTerms: null,
    active: true,
    partyId: p.id,
    createdBy: ctx.actorId,
    createdAt: ctx.at,
    updatedAt: ctx.at,
  });
  return { customer, created: true };
}

/** After a party's details change: its Sales record follows (name, city, state, GSTIN, tax types). */
export async function syncSalesRecord(tx: Repos, p: Party, at: string): Promise<void> {
  const c = await salesRecordOf(tx, p.id);
  if (!c) return;
  const s = await readSettings(tx);
  await tx.salesCustomers.update(c.id, { ...(await salesIdentity(tx, p, s, c)), updatedAt: at });
}

/** A picker id (a Sales record id, or PARTY_REF + a Party Master id) as a Sales record, made from the party if needed. */
async function salesParty(tx: Repos, id: string, path: string, ctx: { at: string; actorId: string | null }): Promise<Customer> {
  const partyId = partyRefOf(id);
  if (!partyId) {
    const c = await tx.salesCustomers.getById(id);
    if (!c) throw badRef(path, 'Unknown party');
    return c;
  }
  const p = await tx.parties.getById(partyId);
  if (!p || p.deletedAt) throw badRef(path, 'Unknown party');
  if (p.status === 'Merged') throw badRef(path, `${p.code} ${p.name} was merged into another party. Pick that party.`);
  if (p.status === 'Inactive') throw badRef(path, `${p.code} ${p.name} is Inactive`);
  return (await ensureSalesRecord(tx, p, ctx)).customer;
}

/** Bill-to and ship-to (blank ship-to = bill-to). New documents need active parties. */
export async function resolveParties(tx: Repos, billToId: string, shipToId: string | null | undefined, opts: { requireActive: boolean; at: string; actorId: string | null }) {
  const bill = await salesParty(tx, billToId, 'billToId', opts);
  const ship = shipToId && shipToId !== billToId ? await salesParty(tx, shipToId, 'shipToId', opts) : bill;
  if (opts.requireActive) {
    if (!bill.active) throw badRef('billToId', `${bill.name} is inactive`);
    if (!ship.active) throw badRef('shipToId', `${ship.name} is inactive`);
  }
  return { bill, ship, refs: { billToId: bill.id, billTo: bill.name, shipToId: ship.id, shipTo: ship.name, state: ship.state, city: ship.city } };
}
