import { nextNumber } from '../../../domain/numbering';
import { salesRecordOf, syncSalesRecord } from '../../sales/party-link';
import { quoteTotals } from '../../../contracts/crm';
import {
  CLOSED_PARTY_STATUSES,
  matchParties,
  partyCore,
  partyNorm,
  type AssigneeOption,
  type DuplicatePartyDetails,
  type Party,
  type PartyFilters,
  type PartyMatch,
  type PartyPick,
  type PartyProfile,
  type PartyReviewPair,
  type PartySampleRow,
  type PartyStatus,
  type PartyView,
} from '../../../contracts/sampletrack';
import { roleLabel } from '../../../domain/access';
import { conflict, forbidden, HttpError, notFound, validationFailed } from '../../../lib/errors';
import { isoNow, type Clock } from '../../../lib/clock';
import { businessToday } from '../../../lib/dates';
import { newId } from '../../../lib/crypto';
import { writeXlsx } from '../../../lib/spreadsheet';
import { UniqueViolationError, unscoped, viewScope, type DataLayer, type ListQuery, type PartyPatch, type Repos } from '../../../repos';
import type { ActivityService } from '../activity-service';
import type { Actor } from '../actor';
import { canBeAssigned } from '../people';
import { assertNotInUse, changedKeys, collectAll } from './common';
import type { PartyCreate, PartyUpdate } from './validation';

/** st_counters name for party codes. */
export const PARTY_COUNTER = 'PTY';
export const formatPartyCode = (n: number) => `PTY-${String(n).padStart(4, '0')}`;

/** Core identity (spec §3.2): only Party Master users change these once set. */
const CORE: (keyof Party)[] = ['name', 'city', 'state', 'gst', 'category'];
const LABEL: Partial<Record<keyof Party, string>> = { name: 'Name', city: 'City', state: 'State', gst: 'GSTIN', category: 'Party type', contact: 'Contact', mobile: 'Mobile', mobile2: 'Mobile 2', email: 'Email', address: 'Address', pin: 'Pincode', industry: 'Industry', type: 'Relationship', assignedUserId: 'Assigned to', remarks: 'Remarks' };

/** What the caller may do; the routes work it out from the signed-in user's permissions. */
export interface PartyAccess {
  /** party_master: core details, status, exact-duplicate override, merge. */
  master: boolean;
}

/** Copies the party's identity onto its CRM profile, so CRM lists and reports show the same name and place. */
export const crmIdentity = (p: Party) => ({ companyName: p.name, city: p.city, state: p.state, gstin: p.gst, customerType: p.category });

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : String(v));

export class PartyService {
  constructor(
    private readonly data: DataLayer,
    private readonly activity: ActivityService,
    private readonly clock: Clock,
  ) {}

  private async views(repos: Repos, rows: Party[]): Promise<PartyView[]> {
    const ids = [...new Set(rows.map((r) => r.assignedUserId).filter((x): x is string => !!x))];
    const [users, crm] = await Promise.all([ids.length ? repos.users.getByIds(ids) : [], repos.crmCustomers.listAll()]);
    const names = new Map(users.map((u) => [u.id, u.name]));
    const crmOf = new Map(crm.filter((c) => c.partyId).map((c) => [c.partyId!, c.id]));
    return rows.map((r) => ({ ...r, assignedUserName: r.assignedUserId ? (names.get(r.assignedUserId) ?? null) : null, crmCustomerId: crmOf.get(r.id) ?? null }));
  }

  async list(query: ListQuery<PartyFilters>) {
    const { rows, total } = await this.data.repos.parties.list(query);
    return { rows: await this.views(this.data.repos, rows), total };
  }

  async get(id: string): Promise<PartyView> {
    const p = await this.data.repos.parties.getById(id);
    if (!p) throw notFound('Party');
    return (await this.views(this.data.repos, [p]))[0]!;
  }

  async assignees(): Promise<AssigneeOption[]> {
    const users = (await this.data.repos.users.listActive()).filter(canBeAssigned);
    return users.map((u) => ({ id: u.id, name: u.name, role: roleLabel(u.role) }));
  }

  /** The duplicate check a form runs while the user types (spec §4). The same check runs again at save. */
  async check(input: { name: string; city?: string | null; state?: string | null; gst?: string | null; mobile?: string | null; excludeId?: string }, access: PartyAccess): Promise<DuplicatePartyDetails> {
    const state = input.state ? ((await this.data.repos.states.getByName(input.state))?.name ?? input.state) : input.state;
    return this.matches(this.data.repos, { ...input, state }, input.excludeId, access);
  }

  private async matches(tx: Repos, input: Parameters<typeof matchParties>[0], excludeId: string | undefined, access: PartyAccess): Promise<DuplicatePartyDetails> {
    // Every party counts, also those the user can't see: they are told one exists, by its code only.
    const { exact, similar } = matchParties(input, await unscoped(() => tx.parties.listAll()), excludeId);
    const found = [...exact, ...similar.map((s) => s.party)];
    const seen = viewScope() ? new Set((await Promise.all(found.map((p) => this.data.repos.parties.getById(p.id)))).map((p) => p?.id)) : null;
    const m = (p: Party, reason: string): PartyMatch => (seen && !seen.has(p.id) ? { id: p.id, code: p.code, name: 'A party not assigned to you', city: null, state: null, gst: null, mobile: null, status: p.status, reason, hidden: true } : { id: p.id, code: p.code, name: p.name, city: p.city, state: p.state, gst: p.gst, mobile: p.mobile, status: p.status, reason });
    return { exact: exact.map((p) => m(p, 'Same name, city and state')), similar: similar.map((s) => m(s.party, s.reason)), canOverride: access.master };
  }

  /**
   * Exact Name + City + State match: 409 duplicate_party, unless a Party Master user gives overrideReason.
   * Only similar ones: 409 possible_duplicate, unless `force`. Returns how the save went past the check.
   */
  private async gate(tx: Repos, input: Parameters<typeof matchParties>[0], excludeId: string | undefined, opts: { force: boolean; overrideReason?: string | null; access: PartyAccess; checkSimilar: boolean }) {
    const found = await this.matches(tx, input, excludeId, opts.access);
    const codes = (ms: PartyMatch[]) => ms.map((x) => x.code).join(', ');
    if (found.exact.length) {
      const reason = opts.overrideReason?.trim();
      if (!reason) {
        const e = found.exact[0]!;
        if (e.hidden) throw new HttpError(409, 'duplicate_party', `This party already exists (${e.code}) but is not assigned to you. Ask your manager or an admin to assign it to you.`, found);
        throw new HttpError(409, 'duplicate_party', `${e.code} ${e.name} (${e.city}, ${e.state}) already exists. Pick that party instead.`, found);
      }
      if (!opts.access.master) throw forbidden('party_master', 'Only a Party Master admin can save over an existing party');
      if (reason.length < 5) throw validationFailed('Invalid input', [{ path: 'overrideReason', message: 'Say why this is a different party' }]);
      return { override: true, note: ` Saved over exact match ${codes(found.exact)}. Reason: ${reason}`, warned: false };
    }
    if (opts.checkSimilar && found.similar.length) {
      if (!opts.force) throw new HttpError(409, 'possible_duplicate', 'A similar party already exists. Please verify the existing record before creating a new party.', found);
      return { override: false, note: ` Saved past the similar-party warning (${found.similar.map((s) => `${s.code}: ${s.reason}`).join('; ')}).`, warned: true };
    }
    return { override: false, note: '', warned: false };
  }

  async create(actor: Actor, input: PartyCreate, { force = false, access }: { force?: boolean; access: PartyAccess }): Promise<PartyView> {
    return this.data.uow.run((tx) => this.createIn(tx, actor, input, { force, access }));
  }

  /** Create inside a caller's unit of work (CRM lead conversion makes the party and the profile together). */
  async createIn(tx: Repos, actor: Actor, input: PartyCreate, { force = false, access, source = 'Samples' }: { force?: boolean; access: PartyAccess; source?: string }): Promise<PartyView> {
    const fields = await this.checkRefs(tx, input);
    assertTwoMobiles(input.mobile, input.mobile2);
    const candidate = { ...input, state: fields.state };
    const gate = await this.gate(tx, candidate, undefined, { force, overrideReason: input.overrideReason, access, checkSimilar: true });
    const at = isoNow(this.clock);
    let party: Party;
    try {
      party = await tx.parties.create({
        id: newId(),
        // Same unit of work as the insert, so a failed insert doesn't use up a code.
        code: await nextNumber(tx, 'party', businessToday(this.clock), at),
        name: input.name,
        contact: input.contact ?? null,
        mobile: input.mobile ?? null,
        mobile2: input.mobile2 ?? null,
        email: input.email ?? null,
        gst: input.gst ?? null,
        address: input.address ?? null,
        city: input.city,
        state: fields.state ?? null,
        pin: input.pin ?? null,
        industry: input.industry ?? null,
        type: input.type,
        category: input.category,
        // Past a similar-party warning, a non-admin's party waits for an admin to check it.
        status: gate.warned && !access.master ? 'Under Review' : 'Active',
        mergedIntoId: null,
        dupOverride: gate.override,
        assignedUserId: input.assignedUserId ?? null,
        remarks: input.remarks ?? null,
        createdBy: actor.id,
        createdAt: at,
        updatedAt: at,
      });
    } catch (err) {
      // Someone saved the same Name + City + State a moment ago (the unique key, spec §10 concurrency).
      if (err instanceof UniqueViolationError) await this.gate(this.data.repos, candidate, undefined, { force: true, access, checkSimilar: false });
      throw err;
    }
    await this.activity.record(tx, actor, {
      action: 'Create',
      entityType: 'party',
      entityId: party.id,
      details: `Created party ${party.code} ${party.name} (${party.city}, ${party.state}) from ${source}.${gate.note}${party.status === 'Under Review' ? ' Status: Under Review.' : ''}`,
    });
    return (await this.views(tx, [party]))[0]!;
  }

  async update(actor: Actor, id: string, input: PartyUpdate, { force = false, access }: { force?: boolean; access: PartyAccess }): Promise<PartyView> {
    return this.data.uow.run(async (tx) => {
      const before = await tx.parties.getById(id);
      if (!before) throw notFound('Party');
      if (before.status === 'Merged') throw conflict('merged', `${before.code} was merged into another party. Edit that one.`);
      const fields = await this.checkRefs(tx, input);
      assertTwoMobiles(input.mobile !== undefined ? input.mobile : before.mobile, input.mobile2 !== undefined ? input.mobile2 : before.mobile2);
      const { overrideReason, ...rest } = input;
      const patch: Partial<Party> = { ...rest, ...(input.state !== undefined ? { state: fields.state } : {}) };
      const changed = changedKeys(before, patch);
      if (!changed.length) return (await this.views(tx, [before]))[0]!;
      // Anyone who can edit may fill in a missing core detail; changing one needs Party Master.
      const coreChanged = changed.filter((k) => CORE.includes(k as keyof Party) && before[k as keyof Party] !== null && before[k as keyof Party] !== '');
      if (coreChanged.length && !access.master) {
        throw forbidden('party_master', `Only a Party Master admin can change a party's ${coreChanged.map((k) => LABEL[k as keyof Party] ?? k).join(', ')}`);
      }
      const after = { ...before, ...patch };
      let note = '';
      if (changed.some((k) => k === 'name' || k === 'city' || k === 'state' || k === 'gst' || k === 'mobile' || k === 'mobile2')) {
        const gate = await this.gate(tx, after, id, { force, overrideReason, access, checkSimilar: changed.includes('name') || changed.includes('city') || changed.includes('state') });
        note = gate.note;
        if (gate.override) patch.dupOverride = true;
      }
      const updated = (await tx.parties.update(id, { ...pick(patch, [...changed, ...(patch.dupOverride ? ['dupOverride' as const] : [])] as (keyof Party)[]), updatedAt: isoNow(this.clock) } as PartyPatch))!;
      if (changed.some((k) => CORE.includes(k as keyof Party))) {
        await this.syncCrm(tx, updated);
        await syncSalesRecord(tx, updated, isoNow(this.clock));
      }
      const names = await this.assigneeNames(tx, [before.assignedUserId, updated.assignedUserId]);
      const val = (k: string, p: Party) => (k === 'assignedUserId' ? names.get(p.assignedUserId ?? '') ?? show(p.assignedUserId) : show(p[k as keyof Party]));
      await this.activity.record(tx, actor, {
        action: 'Edit',
        entityType: 'party',
        entityId: id,
        details: `Updated party ${updated.code} ${updated.name}: ${changed.map((k) => `${LABEL[k as keyof Party] ?? k} "${val(k, before)}" → "${val(k, updated)}"`).join('; ')}.${note}`,
      });
      return (await this.views(tx, [updated]))[0]!;
    });
  }

  /** Active / Inactive / Under Review (Merged only comes from a merge). Party Master only. */
  async setStatus(actor: Actor, id: string, status: Exclude<PartyStatus, 'Merged'>, reason?: string | null): Promise<PartyView> {
    return this.data.uow.run(async (tx) => {
      const before = await tx.parties.getById(id);
      if (!before) throw notFound('Party');
      if (before.status === 'Merged') throw conflict('merged', `${before.code} was merged into another party`);
      if (before.status === status) return (await this.views(tx, [before]))[0]!;
      const updated = (await tx.parties.update(id, { status, updatedAt: isoNow(this.clock) }))!;
      await this.activity.record(tx, actor, {
        action: 'StatusChange',
        entityType: 'party',
        entityId: id,
        details: `Party ${updated.code} ${updated.name}: status "${before.status}" → "${status}"${reason ? `. Reason: ${reason}` : ''}`,
      });
      return (await this.views(tx, [updated]))[0]!;
    });
  }

  /**
   * Folds `fromId` into `intoId` (spec §8): its sample requests and dispatches move over, its CRM profile moves over
   * (or, when both have one, its follow-ups, opportunities, quotations, orders, tasks and leads join the surviving
   * profile), and it stays as a Merged record pointing at the survivor. Party Master only.
   */
  async merge(actor: Actor, fromId: string, intoId: string, reason: string): Promise<PartyView> {
    if (fromId === intoId) throw validationFailed('Invalid input', [{ path: 'intoId', message: 'Pick a different party to keep' }]);
    return this.data.uow.run(async (tx) => {
      const [from, into] = await Promise.all([tx.parties.getById(fromId), tx.parties.getById(intoId)]);
      if (!from) throw notFound('Party');
      if (!into) throw validationFailed('Invalid input', [{ path: 'intoId', message: 'Pick an existing party to keep' }]);
      if (from.status === 'Merged') throw conflict('merged', `${from.code} is already merged`);
      if (into.status === 'Merged') throw validationFailed('Invalid input', [{ path: 'intoId', message: `${into.code} is itself merged; pick the party it was merged into` }]);
      const at = isoNow(this.clock);
      const moved = await tx.parties.relinkSamples(fromId, intoId, at);
      const crmNote = (await this.mergeCrm(tx, from, into, at)) + (await this.mergeSales(tx, from, into, at));
      // Parties merged into `from` earlier now point at the survivor too.
      for (const p of (await tx.parties.listAll()).filter((p) => p.mergedIntoId === fromId)) await tx.parties.update(p.id, { mergedIntoId: intoId, updatedAt: at });
      await tx.parties.update(fromId, { status: 'Merged', mergedIntoId: intoId, updatedAt: at });
      const what = `${moved.requests} sample request(s), ${moved.dispatches} dispatch(es)${crmNote}`;
      await this.activity.record(tx, actor, { action: 'StatusChange', entityType: 'party', entityId: fromId, details: `Merged party ${from.code} ${from.name} into ${into.code} ${into.name}: moved ${what}. Reason: ${reason}` });
      await this.activity.record(tx, actor, { action: 'StatusChange', entityType: 'party', entityId: intoId, details: `Party ${from.code} ${from.name} merged into ${into.code} ${into.name}: moved ${what}. Reason: ${reason}` });
      return (await this.views(tx, [(await tx.parties.getById(intoId))!]))[0]!;
    });
  }

  private async mergeCrm(tx: Repos, from: Party, into: Party, at: string): Promise<string> {
    const all = await tx.crmCustomers.listAll();
    const a = all.find((c) => c.partyId === from.id);
    if (!a) return '';
    const b = all.find((c) => c.partyId === into.id);
    if (!b) {
      await tx.crmCustomers.update(a.id, { partyId: into.id, ...crmIdentity(into), updatedAt: at } as never);
      return ' and its CRM profile';
    }
    let n = 0;
    const move = async <T extends { id: string; customerId: string | null }>(repo: { listAll(): Promise<T[]>; update(id: string, patch: Partial<T>): Promise<T | null> }) => {
      for (const r of (await repo.listAll()).filter((x) => x.customerId === a.id)) {
        await repo.update(r.id, { customerId: b.id, updatedAt: at } as unknown as Partial<T>);
        n++;
      }
    };
    await move(tx.crmFollowups);
    await move(tx.crmOpportunities);
    await move(tx.crmQuotations);
    await move(tx.crmWon);
    await move(tx.crmLost);
    await move(tx.crmTasks);
    await move(tx.crmLeads);
    const dates = (x: string | null, y: string | null, pickLater: boolean) => (!x ? y : !y ? x : (pickLater ? x > y : x < y) ? x : y);
    await tx.crmCustomers.update(b.id, {
      firstContactDate: dates(a.firstContactDate, b.firstContactDate, false),
      lastContactDate: dates(a.lastContactDate, b.lastContactDate, true),
      updatedAt: at,
    } as never);
    await tx.crmCustomers.update(a.id, { partyId: null, updatedAt: at } as never);
    await tx.crmCustomers.softDelete(a.id, at);
    return ` and ${n} CRM record(s) onto its CRM profile`;
  }

  /**
   * Sales: the merged party's Sales record moves to the survivor; when both have one, the merged party's record keeps
   * its documents but is unlinked and made inactive, so new documents use the survivor's.
   */
  private async mergeSales(tx: Repos, from: Party, into: Party, at: string): Promise<string> {
    const a = await salesRecordOf(tx, from.id);
    if (!a) return '';
    if (!(await salesRecordOf(tx, into.id))) {
      await tx.salesCustomers.update(a.id, { partyId: into.id, updatedAt: at });
      await syncSalesRecord(tx, into, at);
      return ' and its Sales record';
    }
    await tx.salesCustomers.update(a.id, { partyId: null, active: false, updatedAt: at });
    return `; its Sales record ${a.name} is now inactive (its documents stay as they are)`;
  }

  /** Keeps the CRM profile's copy of the identity fields in step with the party. */
  private async syncCrm(tx: Repos, p: Party) {
    const at = isoNow(this.clock);
    for (const c of (await tx.crmCustomers.listAll()).filter((c) => c.partyId === p.id)) await tx.crmCustomers.update(c.id, { ...crmIdentity(p), updatedAt: at } as never);
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.data.uow.run(async (tx) => {
      const party = await tx.parties.getById(id);
      if (!party) throw notFound('Party');
      // TODO(d1): make this a guarded UPDATE … WHERE NOT EXISTS (live request/dispatch) in the same batch.
      assertNotInUse('Party', party.name, await tx.usage.party(id));
      if ((await tx.crmCustomers.listAll()).some((c) => c.partyId === id)) {
        throw conflict('in_use', `${party.name} has a CRM profile. Mark the party Inactive instead.`);
      }
      if (await salesRecordOf(tx, id)) throw conflict('in_use', `${party.name} is used in Sales. Mark the party Inactive instead.`);
      await tx.parties.softDelete(id, isoNow(this.clock));
      await this.activity.record(tx, actor, {
        action: 'Delete',
        entityType: 'party',
        entityId: id,
        details: `Deleted party ${party.code} ${party.name}`,
      });
    });
  }

  /** Samples sent to a party: its requests and dispatches, newest first. */
  async samplesOf(repos: Repos, partyId: string): Promise<PartySampleRow[]> {
    const [requests, dispatches] = await Promise.all([
      collectAll((q) => repos.requests.list(q), { filters: { partyId }, sort: '-createdAt' }),
      collectAll((q) => repos.dispatches.list(q), { filters: { partyId }, sort: '-createdAt' }),
    ]);
    const rows: PartySampleRow[] = [
      ...requests.map((r): PartySampleRow => ({ kind: 'request', id: r.id, no: r.reqNo, date: r.date, status: r.status, products: r.items.map((i) => [i.productName, i.qtyRaw].filter(Boolean).join(' ')).join(', '), detail: r.requestedByName, deliveredDate: null, linkedNo: null })),
      ...dispatches.map((d): PartySampleRow => ({
        kind: 'dispatch',
        id: d.id,
        no: d.dspNo,
        date: d.date,
        status: d.status,
        products: d.productDescription ?? '',
        detail: [d.courierName ?? d.mode, d.trackingNo].filter(Boolean).join(' · ') || null,
        deliveredDate: d.deliveredDate,
        linkedNo: d.linkedRequestNo,
      })),
    ];
    return rows.sort((a, b) => b.date.localeCompare(a.date) || b.no.localeCompare(a.no));
  }

  /** Party 360° (spec §6): identity, samples, CRM history and one timeline. */
  async profile(id: string, see: { samples: boolean; crm: boolean }): Promise<PartyProfile> {
    const r = this.data.repos;
    const p = await r.parties.getById(id);
    if (!p) throw notFound('Party');
    const all = await r.parties.listAll();
    const pickOf = (x: Party): PartyPick => ({ id: x.id, code: x.code, name: x.name, city: x.city, state: x.state, mobile: x.mobile });
    const into = p.mergedIntoId ? all.find((x) => x.id === p.mergedIntoId) : undefined;
    const samples = see.samples ? await this.samplesOf(r, id) : [];
    const log = await collectAll((q) => r.activity.list(q), { filters: { entityType: 'party', entityId: id } });
    const timeline: PartyProfile['timeline'] = log.map((e) => ({ date: e.createdAt.slice(0, 10), module: 'Party', kind: e.action === 'Create' ? 'Created' : e.action === 'StatusChange' ? 'Status' : 'Updated', text: e.details, by: e.userName }));
    for (const s of samples) {
      timeline.push({ date: s.date, module: 'Samples', kind: s.kind === 'request' ? 'Sample requested' : 'Sample dispatched', text: `${s.no}: ${s.products || '—'} (${s.status})`, by: s.kind === 'request' ? s.detail : null });
      if (s.deliveredDate) timeline.push({ date: s.deliveredDate, module: 'Samples', kind: 'Sample delivered', text: s.no, by: null });
    }
    let crm: PartyProfile['crm'] = null;
    if (see.crm) {
      const c = (await r.crmCustomers.listAll()).find((x) => x.partyId === id) ?? null;
      const mine = <T extends { customerId: string | null }>(xs: T[]) => (c ? xs.filter((x) => x.customerId === c.id) : []);
      const [f, o, q, w, l] = await Promise.all([r.crmFollowups.listAll(), r.crmOpportunities.listAll(), r.crmQuotations.listAll(), r.crmWon.listAll(), r.crmLost.listAll()]);
      const quotes = mine(q).map((x) => ({ id: x.id, quoteNo: x.quoteNo, date: x.date, product: x.product, finalPaise: quoteTotals(x).finalPaise, status: x.status }));
      crm = {
        customerId: c?.id ?? null,
        salesperson: c?.salesperson ?? null,
        customerStatus: c?.status ?? null,
        priority: c?.priority ?? null,
        nextFollowUp: c?.nextFollowUp ?? null,
        lastContactDate: c?.lastContactDate ?? null,
        followups: mine(f)
          .sort((a, b) => b.date.localeCompare(a.date))
          .map((x) => ({ id: x.id, date: x.date, type: x.type, discussion: x.discussion, nextAction: x.nextAction, nextFollowUpDate: x.nextFollowUpDate, status: x.status, salesperson: x.salesperson })),
        opportunities: mine(o).map((x) => ({ id: x.id, product: x.product, stage: x.stage, estValuePaise: x.estValuePaise })),
        quotations: quotes.sort((a, b) => b.date.localeCompare(a.date)),
        orders: [
          ...mine(w).map((x) => ({ id: x.id, date: x.orderDate, kind: 'Won' as const, product: x.product, valuePaise: x.orderValuePaise, note: x.orderNo })),
          ...mine(l).map((x) => ({ id: x.id, date: x.lostDate, kind: 'Lost' as const, product: x.product, valuePaise: x.estValuePaise, note: x.lostReason })),
        ].sort((a, b) => b.date.localeCompare(a.date)),
      };
      for (const x of crm.followups) timeline.push({ date: x.date, module: 'CRM', kind: `Follow-up: ${x.type}`, text: [x.discussion, x.nextAction && `Next: ${x.nextAction}`, x.status].filter(Boolean).join(' · '), by: x.salesperson });
      for (const x of crm.quotations) timeline.push({ date: x.date, module: 'CRM', kind: 'Quotation', text: `${x.quoteNo} ${x.product} (${x.status})`, by: null });
      for (const x of crm.orders) timeline.push({ date: x.date, module: 'CRM', kind: `Order ${x.kind.toLowerCase()}`, text: `${x.product}${x.note ? ` · ${x.note}` : ''}`, by: null });
    }
    timeline.sort((a, b) => b.date.localeCompare(a.date));
    return {
      party: (await this.views(r, [p]))[0]!,
      mergedInto: into ? pickOf(into) : null,
      mergedFrom: all.filter((x) => x.mergedIntoId === id).map(pickOf),
      samples,
      crm,
      timeline,
    };
  }

  /** Pairs of live parties that look like the same business (same rules as the duplicate check), for an admin to merge. */
  async reviewPairs(): Promise<PartyReviewPair[]> {
    const live = (await this.data.repos.parties.listAll()).filter((p) => p.status !== 'Merged');
    // Compare only within blocks that can match: same core name, same town, same GSTIN or same mobile.
    const blocks = new Map<string, Party[]>();
    const add = (k: string, p: Party) => (blocks.get(k) ?? blocks.set(k, []).get(k)!).push(p);
    for (const p of live) {
      const core = partyCore(p.name);
      if (core) add(`n:${core}`, p);
      if (p.city && p.state) add(`t:${partyNorm(p.city)}|${partyNorm(p.state)}`, p);
      if (p.gst) add(`g:${p.gst.toUpperCase()}`, p);
      for (const m of [p.mobile, p.mobile2]) if (m) add(`m:${m.replace(/\D/g, '').slice(-10)}`, p);
    }
    const m = (p: Party, reason: string): PartyMatch => ({ id: p.id, code: p.code, name: p.name, city: p.city, state: p.state, gst: p.gst, mobile: p.mobile, status: p.status, reason });
    const seen = new Map<string, PartyReviewPair>();
    for (const group of blocks.values()) {
      if (group.length < 2 || group.length > 400) continue;
      for (const p of group) {
        const { exact, similar } = matchParties(p, group, p.id);
        for (const [q, reason] of [...exact.map((x) => [x, 'Same name, city and state'] as const), ...similar.map((s) => [s.party, s.reason] as const)]) {
          const [a, b] = p.code < q.code ? [p, q] : [q, p];
          const key = `${a.id}|${b.id}`;
          if (!seen.has(key)) seen.set(key, { a: m(a, reason), b: m(b, reason), reason });
        }
      }
    }
    const rank = (r: string) => (r.startsWith('Same name, city') ? 0 : r === 'Same name' ? 1 : r === 'Same GSTIN' ? 2 : 3);
    return [...seen.values()].sort((x, y) => rank(x.reason) - rank(y.reason) || x.a.name.localeCompare(y.a.name)).slice(0, 500);
  }

  async exportXlsx(actor: Actor, query: ListQuery<PartyFilters>): Promise<Uint8Array> {
    const rows = await this.views(this.data.repos, await collectAll((q) => this.data.repos.parties.list(q), query));
    const bytes = writeXlsx([
      {
        name: 'Parties',
        rows,
        columns: [
          { header: 'Party Code', value: (p: PartyView) => p.code },
          { header: 'Party Name', value: (p: PartyView) => p.name },
          { header: 'Party Type', value: (p: PartyView) => p.category },
          { header: 'Status', value: (p: PartyView) => p.status },
          { header: 'Contact Person', value: (p: PartyView) => p.contact },
          { header: 'Mobile', value: (p: PartyView) => p.mobile },
          { header: 'Mobile 2', value: (p: PartyView) => p.mobile2 },
          { header: 'Email', value: (p: PartyView) => p.email },
          { header: 'GST Number', value: (p: PartyView) => p.gst },
          { header: 'Full Address', value: (p: PartyView) => p.address },
          { header: 'City', value: (p: PartyView) => p.city },
          { header: 'State', value: (p: PartyView) => p.state },
          { header: 'Pincode', value: (p: PartyView) => p.pin },
          { header: 'Industry', value: (p: PartyView) => p.industry },
          { header: 'Relationship', value: (p: PartyView) => p.type },
          { header: 'In CRM', value: (p: PartyView) => (p.crmCustomerId ? 'Yes' : 'No') },
          { header: 'Assigned To', value: (p: PartyView) => p.assignedUserName },
          { header: 'Remarks', value: (p: PartyView) => p.remarks },
          { header: 'Created At (UTC)', value: (p: PartyView) => p.createdAt },
          { header: 'Updated At (UTC)', value: (p: PartyView) => p.updatedAt },
        ],
      },
    ]);
    await this.data.uow.run((tx) =>
      this.activity.record(tx, actor, { action: 'Export', entityType: 'party', details: `Exported ${rows.length} parties` }),
    );
    return bytes;
  }

  private async assigneeNames(tx: Repos, ids: (string | null)[]) {
    const list = ids.filter((x): x is string => !!x);
    return new Map((list.length ? await tx.users.getByIds(list) : []).map((u) => [u.id, u.name]));
  }

  /** The state must be a known state (stored under its canonical name). The assignee must be eligible. */
  private async checkRefs(tx: Repos, input: { state?: string | null; assignedUserId?: string | null }) {
    let state = input.state;
    if (state) {
      const s = await tx.states.getByName(state);
      if (!s) throw validationFailed('Invalid input', [{ path: 'state', message: `Unknown state "${state}"` }]);
      state = s.name;
    }
    if (input.assignedUserId) {
      const u = await tx.users.getById(input.assignedUserId);
      if (!u || !canBeAssigned(u)) {
        throw validationFailed('Invalid input', [
          { path: 'assignedUserId', message: 'Assign to an active marketing or admin user, or one who sees only their own or their team’s records' },
        ]);
      }
    }
    return { state };
  }
}

/** A party a new sample request, dispatch or CRM profile can use: not Inactive, not merged away. */
export function assertOpenParty(p: Party, path = 'partyId') {
  if (!CLOSED_PARTY_STATUSES.includes(p.status)) return;
  const message = p.status === 'Merged' ? `${p.code} ${p.name} was merged into another party. Pick that party.` : `${p.code} ${p.name} is Inactive`;
  throw validationFailed('Invalid input', [{ path, message }]);
}

function assertTwoMobiles(mobile: string | null | undefined, mobile2: string | null | undefined) {
  if (mobile2 && mobile2 === mobile) throw validationFailed('Invalid input', [{ path: 'mobile2', message: 'Same as the first mobile' }]);
}

function pick<T extends object, K extends keyof T>(obj: T, keys: K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((k) => [k, obj[k]])) as Pick<T, K>;
}
