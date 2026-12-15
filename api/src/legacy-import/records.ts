// Transport (vehicle types, transporters, inquiries, rate comparisons with their approval, freight orders), CRM
// (customers and follow-ups) and Stock opening entries. The old Transport kept everything in transport_state;
// its rate comparison and freight approval were two records, which are one record in the new app.
import { CREDIT_TERMS, DELIVERY_TYPES, FREIGHT_PAID_BY, INQUIRY_STATUSES, ORDER_STATUSES, type ApprovalStep, type Place, type Quote } from '../contracts/transport';
import { CUSTOMER_TYPES, FOLLOWUP_STATUSES, FOLLOWUP_TYPES, PRIORITIES } from '../contracts/crm';
import { skuCode } from '../contracts/stock';
import { newId } from '../lib/crypto';
import { raiseCounter, userIdFor, type ImportContext } from './context';
import { email, gstin, legacyDate, legacyTime, longText, mobile10, nameKey, num, oneOf, paise, pan, pin6, text } from './util';
import { fyOf } from '../contracts/purchase';

type Obj = Record<string, unknown>;

export async function importRecords(ctx: ImportContext) {
  await importTransport(ctx);
  await importCrm(ctx);
  await importStockOpening(ctx);
}

// ── Transport ────────────────────────────────────────────────────────

const place = (city: unknown, state?: unknown, pin?: unknown): Place => ({ city: text(city, 100) ?? '—', state: text(state, 100), pincode: pin6(pin) });

/** Keeps the old document numbers (INQ-26-001…) and moves the per-FY counters past them. */
async function keepNumber(ctx: ImportContext, prefix: 'INQ' | 'RC' | 'FRA' | 'SFO', no: string, date: string) {
  const m = new RegExp(`^${prefix}-\\d{2}-(\\d+)$`).exec(no);
  if (m) await raiseCounter(ctx.tx, `TR-${prefix}-${fyOf(date)}`, Number(m[1]), ctx.now);
}

async function importTransport(ctx: ImportContext) {
  const st = <T>(k: string) => ctx.src.state<T>('transport_state', k);

  const veh = ctx.report.for('transport.vehicle_types');
  const vehNames = new Set((await ctx.tx.trVehicles.listAll()).map((v) => nameKey(v.name)));
  for (const v of st<Obj[]>('VEHICLES') ?? []) {
    const name = text(v.name, 100);
    if (!name) continue;
    if (vehNames.has(nameKey(name))) {
      veh.matched++;
      continue;
    }
    await ctx.tx.trVehicles.create({ id: newId(), name, description: text(v.desc, 200), capacity: text(v.capacity, 50), active: v.active !== false, createdBy: null, createdAt: ctx.now, updatedAt: ctx.now });
    vehNames.add(nameKey(name));
    veh.imported++;
  }

  const tr = ctx.report.for('transport.transporters');
  const existing = await ctx.tx.trTransporters.listAll();
  const byLegacyId = new Map<string, { id: string; name: string }>();
  const byName = new Map(existing.map((t) => [nameKey(t.name), { id: t.id, name: t.name }]));
  const codes = new Set(existing.map((t) => t.code.toLowerCase()));
  let maxTrp = 0;
  for (const t of st<Obj[]>('TRANSPORTERS') ?? []) {
    const name = text(t.name, 200);
    if (!name) continue;
    const legacyId = text(t._id) ?? name;
    const found = byName.get(nameKey(name));
    if (found) {
      byLegacyId.set(legacyId, found);
      tr.matched++;
      continue;
    }
    let code = text(t.code, 30) ?? '';
    const m = /^TRP-\d{2}-(\d+)$/.exec(code);
    if (m) maxTrp = Math.max(maxTrp, Number(m[1]));
    if (!code || codes.has(code.toLowerCase())) code = `TRP-IMP-${String(codes.size + 1).padStart(3, '0')}`;
    codes.add(code.toLowerCase());
    const phone = mobile10(t.phone);
    const rating = num(t.rating);
    const row = await ctx.tx.trTransporters.create({
      id: newId(),
      code,
      name,
      contactPerson: text(t.contact, 100),
      phone: phone ?? text(t.phone, 20) ?? '—',
      phone2: mobile10(t.phone2),
      email: email(t.email),
      address: longText(t.address, 500),
      city: text(t.city, 100) ?? '—',
      state: text(t.state, 100),
      pincode: pin6(t.pincode),
      gstin: gstin(t.gst),
      pan: pan(t.pan),
      tds: (text(t.tds) ?? '').toLowerCase() === 'yes',
      creditTerms: oneOf(t.credit, CREDIT_TERMS, 'Against Delivery'),
      ifsc: text(t.ifsc, 11),
      bankName: text(t.bankName, 100),
      bankBranch: text(t.bankBranch, 100),
      accountName: text(t.accName, 100),
      accountNo: text(t.accNo, 30),
      vehicles: Array.isArray(t.vehicles) ? t.vehicles.map((v) => text(v, 100)).filter((v): v is string => !!v) : [],
      operatingCities: Array.isArray(t.op_cities) ? (t.op_cities as Obj[]).map((c) => place(c.city, c.state, c.pincode)) : [],
      rating: rating && rating >= 1 && rating <= 5 ? Math.round(rating) : 3,
      active: (text(t.status) ?? 'active').toLowerCase() !== 'inactive',
      createdBy: null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
    if (!phone) tr.notes.push(`${name}: phone "${text(t.phone) ?? ''}" is not a valid mobile; please correct it`);
    if (text(t.visitingCard)) tr.notes.push(`${name}: the visiting card image was not carried over`);
    byLegacyId.set(legacyId, { id: row.id, name });
    byName.set(nameKey(name), { id: row.id, name });
    tr.imported++;
  }
  await raiseCounter(ctx.tx, 'TR-TRP', maxTrp, ctx.now);

  const inq = ctx.report.for('transport.inquiries');
  const inquiries = new Map<string, { id: string; row: Obj; date: string }>();
  for (const q of st<Obj[]>('INQUIRIES') ?? []) {
    const inqNo = text(q.id, 30);
    if (!inqNo) continue;
    const createdAt = legacyTime(q.created_at) ?? legacyTime(q.date) ?? ctx.now;
    const date = legacyDate(q.date) ?? legacyDate(createdAt)!;
    await keepNumber(ctx, 'INQ', inqNo, date);
    const id = newId();
    await ctx.tx.trInquiries.create({
      id,
      inqNo,
      date,
      from: place(q.from, q.fromState, q.fromPin),
      to: place(q.to, q.toState, q.toPin),
      material: text(q.material, 200) ?? '—',
      weightMt: num(q.weight),
      vehicle: text(q.vehicle, 100) ?? '—',
      pickupDate: legacyDate(q.pickupDate),
      deliveryType: oneOf(q.dtype, DELIVERY_TYPES, 'Door Delivery'),
      freightPaidBy: oneOf(q.freightPaidBy, FREIGHT_PAID_BY, 'Strandply'),
      budgetPaise: paise(q.budget),
      remarks: longText(q.remarks),
      status: oneOf(q.status, INQUIRY_STATUSES, 'open'),
      createdBy: userIdFor(ctx, q.createdBy),
      createdAt,
      updatedAt: createdAt,
    });
    inquiries.set(inqNo, { id, row: q, date });
    inq.imported++;
  }

  const rcs = ctx.report.for('transport.rate_comparisons');
  const approvals = st<Obj[]>('APPROVALS') ?? [];
  const rcIds = new Map<string, string>();
  for (const c of st<Obj[]>('RATE_CMPS') ?? []) {
    const rcNo = text(c.id, 30);
    const inquiry = inquiries.get(text(c.inqId) ?? '');
    if (!rcNo || !inquiry) {
      rcs.skipped.push({ ref: `rate comparison ${rcNo ?? '?'}`, reason: 'its inquiry was not imported' });
      continue;
    }
    await keepNumber(ctx, 'RC', rcNo, inquiry.date);
    const quotes: Quote[] = [];
    for (const q of Array.isArray(c.quotes) ? (c.quotes as Obj[]) : []) {
      const t = byLegacyId.get(text(q.tid) ?? '') ?? byName.get(nameKey(q.transporter));
      if (!t) continue;
      const rating = num(q.rating);
      quotes.push({
        transporterId: t.id,
        transporterName: t.name,
        ratePaise: paise(q.rate),
        transit: text(q.transit, 30) ?? '—',
        mgWeightMt: num(q.mgWeight) || null,
        rating: rating && rating >= 1 && rating <= 5 ? Math.round(rating) : 3,
        phone: mobile10(q.phone),
      });
    }
    const selectedTid = text(c.selectedTid);
    const selectedIdx = selectedTid ? quotes.findIndex((q) => q.transporterId === byLegacyId.get(selectedTid)?.id) : -1;
    const ap = approvals.find((a) => a.rcId === c.id);
    const apStatus = (text(ap?.status) ?? '').toLowerCase();
    const status = apStatus === 'approved' ? 'approved' : apStatus === 'rejected' ? 'rejected' : (text(c.status) ?? '').startsWith('submitted') ? 'pending' : 'draft';
    const trail: ApprovalStep[] = (Array.isArray(ap?.history) ? (ap.history as Obj[]) : []).map((h) => {
      const action = (text(h.action) ?? '').toLowerCase();
      return {
        action: action.startsWith('approved') ? 'approved' : action.startsWith('rejected') ? 'rejected' : action.includes('order') ? 'ordered' : 'submitted',
        by: userIdFor(ctx, h.user),
        byName: text(h.user, 100),
        note: longText(h.note, 500),
        at: legacyTime(h.ts) ?? ctx.now,
      };
    });
    if (ap && text(ap.id)) await keepNumber(ctx, 'FRA', text(ap.id)!, inquiry.date);
    const createdAt = legacyTime(c.created_at) ?? ctx.now;
    const id = newId();
    await ctx.tx.trRateCmps.create({
      id,
      rcNo,
      inquiryId: inquiry.id,
      quotes,
      selected: selectedIdx >= 0 ? selectedIdx : null,
      justification: longText(ap?.justification),
      status,
      approvalNo: text(ap?.id, 30),
      trail,
      createdBy: null,
      createdAt,
      updatedAt: createdAt,
    });
    rcIds.set(rcNo, id);
    rcs.imported++;
  }

  const orders = ctx.report.for('transport.orders');
  const allTransporters = await ctx.tx.trTransporters.listAll();
  for (const o of st<Obj[]>('ORDERS') ?? []) {
    const orderNo = text(o.id, 30);
    const rcId = rcIds.get(text(o.rcId) ?? '');
    const inquiry = inquiries.get(text(o.inqId) ?? '');
    const t = byName.get(nameKey(o.transporter));
    const tFull = t ? allTransporters.find((x) => x.id === t.id) : undefined;
    if (!orderNo || !rcId || !inquiry || !tFull) {
      orders.skipped.push({ ref: `order ${orderNo ?? '?'}`, reason: !tFull ? 'transporter not found' : 'its rate comparison or inquiry was not imported' });
      continue;
    }
    const createdAt = legacyTime(o.created_at) ?? ctx.now;
    const date = legacyDate(createdAt)!;
    await keepNumber(ctx, 'SFO', orderNo, date);
    await ctx.tx.trOrders.create({
      id: newId(),
      orderNo,
      rcId,
      inquiryId: inquiry.id,
      date,
      transporterId: tFull.id,
      transporter: { name: tFull.name, contactPerson: tFull.contactPerson, phone: tFull.phone, gstin: tFull.gstin, address: tFull.address, city: tFull.city, state: tFull.state, creditTerms: tFull.creditTerms },
      from: place(o.from),
      to: place(o.to),
      vehicle: text(inquiry.row.vehicle, 100) ?? '—',
      material: text(o.material, 200) ?? '—',
      weightMt: num(o.weight),
      pickupDate: legacyDate(o.pickupDate),
      deliveryType: oneOf(o.dtype, DELIVERY_TYPES, 'Door Delivery'),
      freightPaidBy: oneOf(inquiry.row.freightPaidBy, FREIGHT_PAID_BY, 'Strandply'),
      ratePaise: paise(o.rate),
      transit: text(o.transit, 30) ?? '—',
      status: oneOf(o.status, ORDER_STATUSES, 'issued'),
      deliveredOn: legacyDate(o.deliveredOn),
      remarks: longText(o.remarks),
      createdBy: null,
      createdAt,
      updatedAt: createdAt,
    });
    orders.imported++;
  }
}

// ── CRM ──────────────────────────────────────────────────────────────

async function importCrm(ctx: ImportContext) {
  const cust = ctx.report.for('crm.customers');
  const ids = new Map<string, string>();
  for (const c of ctx.src.rows('crm_customers')) {
    const companyName = text(c.company_name, 200);
    if (!companyName) continue;
    const createdAt = legacyTime(c.created_at) ?? ctx.now;
    const id = newId();
    const mob = mobile10(c.mobile);
    await ctx.tx.crmCustomers.create({
      partyId: null,
      id,
      companyName,
      contactPerson: text(c.contact_person, 100),
      contactPerson2: null,
      designation: null,
      mobile: mob ?? text(c.mobile, 20) ?? '—',
      mobile2: mobile10(c.alt_mobile),
      whatsapp: mobile10(c.whatsapp),
      email: email(c.email),
      website: null,
      city: text(c.city, 100),
      state: text(c.state, 100),
      pincode: pin6(c.pincode),
      address: longText(c.address, 500),
      gstin: gstin(c.gst),
      pan: null,
      customerType: CUSTOMER_TYPES.find((t) => t.toLowerCase() === (text(c.customer_type) ?? '').toLowerCase()) ?? null,
      estMonthlyReq: null,
      productsUsed: null,
      currentSupplier: null,
      approxPurchaseValue: null,
      preferredThickness: null,
      preferredSize: null,
      application: null,
      existingBrand: null,
      competitorBrand: null,
      paymentPreference: null,
      creditRequirement: num(c.credit_days) ? `${num(c.credit_days)} days` : null,
      territory: null,
      leadSource: text(c.source, 100),
      salesperson: text(c.salesperson, 100),
      status: 'Active',
      priority: oneOf(c.priority, PRIORITIES, 'Warm'),
      firstContactDate: legacyDate(c.first_contact_date),
      lastContactDate: legacyDate(c.last_contact_date),
      nextFollowUp: legacyDate(c.next_follow_up),
      remarks: mob || !text(c.mobile) ? null : `Mobile: ${text(c.mobile)}`,
      leadId: null,
      salesCustomerId: null,
      createdBy: null,
      createdAt,
      updatedAt: legacyTime(c.updated_at) ?? createdAt,
    });
    ids.set(String(c.id), id);
    cust.imported++;
  }

  const fus = ctx.report.for('crm.followups');
  for (const f of ctx.src.rows('crm_followups')) {
    const customerId = ids.get(String(f.customer_id));
    const date = legacyDate(f.date);
    if (!customerId || !date) {
      fus.skipped.push({ ref: `follow-up ${String(f.id)}`, reason: !customerId ? 'customer not imported' : 'no date' });
      continue;
    }
    const createdAt = legacyTime(f.created_at) ?? ctx.now;
    await ctx.tx.crmFollowups.create({
      id: newId(),
      customerId,
      date,
      time: null,
      type: oneOf(f.type, FOLLOWUP_TYPES, 'Call'),
      contactPerson: text(f.contact_person, 100),
      salesperson: text(f.salesperson, 100),
      discussion: longText(f.discussion),
      customerResponse: longText(f.outcome),
      nextAction: text(f.products_discussed, 200) ? `Products: ${text(f.products_discussed, 200)}` : null,
      nextFollowUpDate: legacyDate(f.next_follow_up_date),
      status: oneOf(f.status, FOLLOWUP_STATUSES, 'Pending'),
      priority: 'Warm',
      createdBy: null,
      createdAt,
      updatedAt: legacyTime(f.updated_at) ?? createdAt,
    });
    fus.imported++;
  }
}

// ── Stock opening ────────────────────────────────────────────────────

async function importStockOpening(ctx: ImportContext) {
  const r = ctx.report.for('stock.opening');
  const groups = await ctx.tx.skuGroups.listAll();
  for (const o of ctx.src.rows('stock_opening')) {
    const sku = (text(o.sku, 30) ?? '').toUpperCase();
    const date = legacyDate(o.entry_date);
    const qty = num(o.qty);
    let ref: { groupId: string; thick: string | null; sku: string } | null = null;
    for (const g of groups) {
      if (g.thicknesses.length === 0 && skuCode(g, null) === sku) ref = { groupId: g.id, thick: null, sku };
      for (const t of g.thicknesses) if (skuCode(g, t) === sku) ref = { groupId: g.id, thick: t, sku };
      if (ref) break;
    }
    if (!ref || !date || qty == null) {
      r.skipped.push({ ref: `opening ${sku || '?'}`, reason: !ref ? 'SKU not in the SKU master' : 'no date or quantity' });
      continue;
    }
    const at = legacyTime(o.created_at) ?? ctx.now;
    await ctx.tx.stockOpening.create({ id: newId(), date, item: ref, qty, note: longText(o.note, 500), createdBy: null, createdAt: at, updatedAt: at });
    r.imported++;
  }
}
