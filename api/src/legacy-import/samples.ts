// SampleTrack: couriers, products, parties, sample requests (with product lines) and dispatches (with history).
// Old request/dispatch numbers (REQ-0534, DSP-0002) are kept, and the counters continue after the highest one.
import {
  BOARD_TYPES,
  COURIER_TYPES,
  DISPATCH_MODES,
  DISPATCH_STATUSES,
  PARTY_TYPES,
  REQUEST_PRIORITIES,
  REQUEST_STATUSES,
  STOCK_STATUSES,
  type DispatchStatus,
} from '../contracts/sampletrack';
import { newId } from '../lib/crypto';
import { businessDateOf } from '../lib/dates';
import { DSP_COUNTER } from '../modules/sampletrack/dispatches/dispatch-service';
import { REQ_COUNTER } from '../modules/sampletrack/requests/request-service';
import { formatPartyCode, PARTY_COUNTER } from '../modules/sampletrack/masters/party-service';
import { listAll, raiseCounter, userIdFor, type ImportContext } from './context';
import { email, gstin, json, legacyDate, legacyTime, longText, mobile10, nameKey, num, oneOf, paise, pin6, text } from './util';

export async function importSamples(ctx: ImportContext) {
  const couriers = await importCouriers(ctx);
  const products = await importProducts(ctx);
  const parties = await importParties(ctx);
  const requests = await importRequests(ctx, parties, products);
  await importDispatches(ctx, parties, couriers, requests);
}

async function importCouriers(ctx: ImportContext): Promise<Map<string, string>> {
  const r = ctx.report.for('samples.couriers');
  const byName = new Map((await listAll((q) => ctx.tx.couriers.list(q))).map((c) => [nameKey(c.name), c.id]));
  for (const c of ctx.src.rows('couriers')) {
    const name = text(c.name, 100);
    if (!name) {
      r.skipped.push({ ref: `courier ${String(c.id)}`, reason: 'no name' });
      continue;
    }
    if (byName.has(nameKey(name))) {
      r.matched++;
      continue;
    }
    const at = legacyTime(c.created_at) ?? ctx.now;
    const rating = num(c.rating);
    const row = await ctx.tx.couriers.create({
      id: newId(),
      name,
      type: oneOf(c.type, COURIER_TYPES, 'Courier'),
      contact: text(c.contact, 100),
      mobile: mobile10(c.mobile),
      email: email(c.email),
      coverage: text(c.coverage, 200),
      trackingUrlTemplate: text(c.track_url, 500),
      rating: rating != null && rating >= 1 && rating <= 5 ? Math.round(rating) : null,
      status: oneOf(c.status, ['Active', 'Inactive'] as const, 'Active'),
      remarks: longText([c.remarks, mobile10(c.mobile) ? null : text(c.mobile) && `Phone: ${text(c.mobile)}`].filter(Boolean).join('\n')),
      createdBy: userIdFor(ctx, c.created_by),
      createdAt: at,
      updatedAt: at,
    });
    byName.set(nameKey(name), row.id);
    r.imported++;
  }
  return byName;
}

async function importProducts(ctx: ImportContext): Promise<Map<string, string>> {
  const r = ctx.report.for('samples.products');
  const byName = new Map((await ctx.tx.products.listKeys()).map((p) => [nameKey(p.name), p.id]));
  for (const p of ctx.src.rows('products')) {
    const code = text(p.code, 50);
    const name = text(p.name, 200);
    if (!code || !name) {
      r.skipped.push({ ref: `product ${String(p.id)}`, reason: 'no code or name' });
      continue;
    }
    const existing = await ctx.tx.products.getByCode(code);
    if (existing) {
      byName.set(nameKey(name), existing.id);
      r.matched++;
      continue;
    }
    const at = legacyTime(p.created_at) ?? ctx.now;
    const thickness = num(p.thickness);
    const row = await ctx.tx.products.create({
      id: newId(),
      code,
      name,
      boardType: oneOf(p.board, BOARD_TYPES, 'OSB'),
      thicknessMm: thickness && thickness > 0 ? thickness : null,
      size: text(p.size, 50),
      category: text(p.category, 100),
      unitPricePaise: paise(p.price),
      stockStatus: oneOf(p.stock, STOCK_STATUSES, 'Available'),
      description: longText(p.description),
      createdBy: userIdFor(ctx, p.created_by),
      createdAt: at,
      updatedAt: at,
    });
    byName.set(nameKey(name), row.id);
    r.imported++;
  }
  return byName;
}

/** Parties by lower-case name (the old requests and dispatches refer to parties by name). */
type PartyIndex = { byName: Map<string, string>; create: (name: string, why: string) => Promise<string> };

async function importParties(ctx: ImportContext): Promise<PartyIndex> {
  const r = ctx.report.for('samples.parties');
  const byName = new Map<string, string>();
  const states = new Map((await ctx.tx.states.listAll()).map((s) => [s.name.toLowerCase(), s.name]));
  for (const p of ctx.src.rows('parties')) {
    const name = text(p.name, 200);
    if (!name) {
      r.skipped.push({ ref: `party ${String(p.id)}`, reason: 'no name' });
      continue;
    }
    const at = legacyTime(p.created_at) ?? ctx.now;
    const stateRaw = text(p.state);
    const state = stateRaw ? (states.get(stateRaw.toLowerCase()) ?? null) : null;
    const assignedUserId = userIdFor(ctx, p.mkt);
    // Values the new form would reject are kept in remarks rather than lost.
    const extras = [
      longText(p.remarks),
      !assignedUserId && text(p.mkt) ? `Marketing person: ${text(p.mkt)}` : null,
      stateRaw && !state ? `State: ${stateRaw}` : null,
      text(p.mobile) && !mobilesIn(p.mobile).length ? `Phone: ${text(p.mobile)}` : null,
      text(p.gst) && !gstin(p.gst) ? `GST: ${text(p.gst)}` : null,
      text(p.pin) && !pin6(p.pin) ? `PIN: ${text(p.pin)}` : null,
      text(p.email) && !email(p.email) ? `Email: ${text(p.email)}` : null,
    ].filter(Boolean);
    // The old system had one phone field; two numbers in it ("98765 43210 / 91234 56789") go in the two mobiles.
    const phones = mobilesIn(p.mobile);
    const row = await ctx.tx.parties.create({
      id: newId(),
      code: formatPartyCode(await ctx.tx.counters.next(PARTY_COUNTER, ctx.now)),
      name,
      contact: text(p.contact, 100),
      mobile: phones[0] ?? null,
      mobile2: phones[1] ?? null,
      email: email(p.email),
      gst: gstin(p.gst),
      address: longText(p.address, 500),
      city: text(p.city, 100),
      state,
      pin: pin6(p.pin),
      industry: text(p.industry, 100),
      type: oneOf(p.type, PARTY_TYPES, 'Existing Customer'),
      category: null,
      status: 'Active',
      mergedIntoId: null,
      dupOverride: false,
      assignedUserId,
      remarks: extras.length ? extras.join('\n') : null,
      createdBy: userIdFor(ctx, p.created_by),
      createdAt: at,
      updatedAt: at,
    });
    if (!byName.has(nameKey(name))) byName.set(nameKey(name), row.id);
    r.imported++;
  }
  return {
    byName,
    // A request or dispatch can name a party that isn't in the party list: add it, so the record isn't lost.
    async create(name, why) {
      const row = await ctx.tx.parties.create({
        id: newId(),
        code: formatPartyCode(await ctx.tx.counters.next(PARTY_COUNTER, ctx.now)),
        name,
        contact: null,
        mobile: null,
        mobile2: null,
        email: null,
        gst: null,
        address: null,
        city: null,
        state: null,
        pin: null,
        industry: null,
        type: 'Existing Customer',
        category: null,
        status: 'Active',
        mergedIntoId: null,
        dupOverride: false,
        assignedUserId: null,
        remarks: `Added by the data import: named on ${why} but missing from the old party list`,
        createdBy: null,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });
      byName.set(nameKey(name), row.id);
      r.imported++;
      r.notes.push(`Added missing party "${name}" (named on ${why})`);
      return row.id;
    },
  };
}

async function partyId(parties: PartyIndex, name: string, why: string) {
  return parties.byName.get(nameKey(name)) ?? (await parties.create(name, why));
}

const docNumber = (v: unknown, prefix: string) => {
  const m = new RegExp(`^${prefix}-(\\d+)$`).exec(text(v) ?? '');
  return m ? Number(m[1]) : null;
};

interface LegacyLine {
  name?: unknown;
  board?: unknown;
  thickness?: unknown;
  size?: unknown;
  qty?: unknown;
}

async function importRequests(ctx: ImportContext, parties: PartyIndex, products: Map<string, string>): Promise<Map<string, string>> {
  const r = ctx.report.for('samples.requests');
  const byNo = new Map<string, string>();
  let maxNo = 0;
  for (const q of ctx.src.rows('requests')) {
    const reqNo = text(q.id, 20);
    const n = docNumber(reqNo, 'REQ');
    const partyName = text(q.party, 200);
    if (!reqNo || n == null || !partyName) {
      r.skipped.push({ ref: `request ${String(q.id)}`, reason: !partyName ? 'no party' : 'number is not REQ-<n>' });
      continue;
    }
    if (byNo.has(reqNo)) {
      r.skipped.push({ ref: reqNo, reason: 'duplicate request number' });
      continue;
    }
    maxNo = Math.max(maxNo, n);
    const createdAt = legacyTime(q.created_at) ?? legacyTime(q.date) ?? ctx.now;
    const updatedAt = legacyTime(q.updated_at) ?? createdAt;
    const requestedBy = userIdFor(ctx, q.requested_by);
    const remarks = [!requestedBy && text(q.requested_by) ? `Requested by: ${text(q.requested_by)}` : null, longText(q.remarks)].filter(Boolean).join('\n');
    const lines = json<LegacyLine[]>(q.products, []).filter((l) => l && typeof l === 'object');
    const id = newId();
    await ctx.tx.requests.create(
      {
        id,
        reqNo,
        date: legacyDate(q.date) ?? legacyDate(createdAt)!,
        partyId: await partyId(parties, partyName, reqNo),
        purpose: text(q.purpose, 500),
        priority: oneOf(q.priority, REQUEST_PRIORITIES, 'Normal'),
        requiredDispatchDate: legacyDate(q.req_date),
        requestedByUserId: requestedBy,
        remarks: remarks || null,
        status: oneOf(q.status, REQUEST_STATUSES, 'Pending'),
        approvedBy: null,
        approvedAt: null,
        createdBy: userIdFor(ctx, q.created_by),
        createdAt,
        updatedAt: updatedAt < createdAt ? createdAt : updatedAt,
      },
      lines.map((l, i) => {
        const qtyRaw = text(l.qty, 50);
        const qtyValue = num(qtyRaw);
        const productName = text(l.name, 200) ?? '(product not recorded)';
        return {
          id: newId(),
          requestId: id,
          lineNo: i + 1,
          productId: products.get(nameKey(productName)) ?? null,
          productName,
          board: text(l.board, 50),
          thickness: text(l.thickness, 20),
          size: text(l.size, 50),
          qtyValue: qtyValue != null && qtyValue >= 0 ? qtyValue : null,
          qtyUnit: qtyRaw ? (text(qtyRaw.replace(/^[\d.,\s]+/, ''), 20) ?? null) : null,
          qtyRaw,
          createdBy: null,
          createdAt,
          updatedAt: createdAt,
        };
      }),
    );
    if (!lines.length) r.notes.push(`${reqNo} had no product lines`);
    byNo.set(reqNo, id);
    r.imported++;
  }
  await raiseCounter(ctx.tx, REQ_COUNTER, maxNo, ctx.now);
  return byNo;
}

async function importDispatches(ctx: ImportContext, parties: PartyIndex, couriers: Map<string, string>, requests: Map<string, string>) {
  const r = ctx.report.for('samples.dispatches');
  const seen = new Set<string>();
  let maxNo = 0;
  for (const d of ctx.src.rows('dispatches')) {
    const dspNo = text(d.id, 20);
    const n = docNumber(dspNo, 'DSP');
    const partyName = text(d.party, 200);
    if (!dspNo || n == null || !partyName) {
      r.skipped.push({ ref: `dispatch ${String(d.id)}`, reason: !partyName ? 'no party' : 'number is not DSP-<n>' });
      continue;
    }
    if (seen.has(dspNo)) {
      r.skipped.push({ ref: dspNo, reason: 'duplicate dispatch number' });
      continue;
    }
    seen.add(dspNo);
    maxNo = Math.max(maxNo, n);
    const createdAt = legacyTime(d.created_at) ?? legacyTime(d.date) ?? ctx.now;
    const updatedAt = legacyTime(d.updated_at) ?? createdAt;
    const courierName = text(d.courier, 100);
    const courierId = courierName ? (couriers.get(nameKey(courierName)) ?? null) : null;
    const reqLink = text(d.req_link);
    const linkedRequestId = reqLink ? (requests.get(reqLink) ?? null) : null;
    const weight = num(d.weight);
    const status = oneOf(d.status, DISPATCH_STATUSES, 'Pending');
    const history = json<{ s?: unknown; t?: unknown; by?: unknown; note?: unknown }[]>(d.history, []).filter((h) => h && typeof h === 'object');
    const date = legacyDate(d.date) ?? legacyDate(createdAt)!;
    // Delivered: the day it last became Delivered in the old history, else its last update (never before the dispatch date).
    const deliveredTime = status === 'Delivered' ? (legacyTime([...history].reverse().find((h) => h.s === 'Delivered')?.t, true) ?? updatedAt) : null;
    const deliveredDate = deliveredTime ? [businessDateOf(deliveredTime), date].sort().at(-1)! : null;
    const row = await ctx.tx.dispatches.create({
      id: newId(),
      dspNo,
      date,
      partyId: await partyId(parties, partyName, dspNo),
      mode: oneOf(d.mode, DISPATCH_MODES, 'Courier'),
      courierId,
      courierNameManual: courierId ? null : courierName,
      trackingNo: text(d.tracking, 100),
      vehicleNo: text(d.vehicle, 50),
      driverDetails: text(d.driver, 200),
      expectedDeliveryDate: legacyDate(d.exp_date),
      freightPaise: paise(d.freight),
      weightKg: weight != null && weight >= 0 ? weight : null,
      dimensions: text(d.dims, 100),
      productDescription: longText(d.product, 1000),
      linkedRequestId,
      remarks: [longText(d.remarks), reqLink && !linkedRequestId ? `Linked request (not found): ${reqLink}` : null, text(d.city) ? `City: ${text(d.city)}` : null]
        .filter(Boolean)
        .join('\n') || null,
      status,
      deliveredDate,
      createdBy: userIdFor(ctx, d.created_by),
      createdAt,
      updatedAt: updatedAt < createdAt ? createdAt : updatedAt,
    });
    let wrote = 0;
    for (const h of history) {
      const s = oneOf(h.s, DISPATCH_STATUSES, '' as DispatchStatus);
      if (!s) continue;
      const at = legacyTime(h.t, true) ?? createdAt;
      await ctx.tx.dispatches.appendHistory({
        id: newId(),
        dispatchId: row.id,
        status: s,
        changedBy: userIdFor(ctx, h.by),
        changedAt: at,
        note: text(h.note, 500) ?? 'Imported from the old site',
        createdBy: null,
        createdAt: at,
        updatedAt: at,
      });
      wrote++;
    }
    if (!wrote) {
      await ctx.tx.dispatches.appendHistory({
        id: newId(),
        dispatchId: row.id,
        status,
        changedBy: null,
        changedAt: createdAt,
        note: 'Imported from the old site',
        createdBy: null,
        createdAt,
        updatedAt: createdAt,
      });
    }
    r.imported++;
  }
  await raiseCounter(ctx.tx, DSP_COUNTER, maxNo, ctx.now);
}

/** Up to two valid 10-digit mobiles from the old free-text phone field (split on / , ; or "and"). */
function mobilesIn(value: unknown): string[] {
  if (value == null) return [];
  const whole = mobile10(value);
  if (whole) return [whole];
  const found = String(value)
    .split(/[\/,;&]|\band\b/i)
    .map((part) => mobile10(part))
    .filter((m): m is string => !!m);
  return [...new Set(found)].slice(0, 2);
}
