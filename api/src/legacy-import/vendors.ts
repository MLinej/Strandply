// Vendor Portal: categories, products, cities with pincodes, T&C clauses and vendor records.
// The new database already has the standard categories / products / clauses (0002_reference_data, taken from the
// same old app), so those are matched by name and only new ones are added. Old vendor codes are kept; a code the old
// data used twice gets the next free SPL-VEN-YY-NNN.
import {
  CATEGORY_COLORS,
  GST_RATES,
  PAYMENT_TERMS,
  PRODUCT_UNITS,
  TNC_APPLIES,
  TNC_CATEGORIES,
  VENDOR_STATUSES,
  VENDOR_TYPES,
  type GstRate,
} from '../contracts/vendors';
import { newId } from '../lib/crypto';
import { nextCode, productCode, vendorCode } from '../modules/vendors/masters';
import { raiseCounter, userIdFor, type ImportContext } from './context';
import { email, gstin, json, legacyTime, longText, mobile10, nameKey, num, oneOf, pan, pin6, text } from './util';

export async function importVendors(ctx: ImportContext) {
  const categories = await importCategories(ctx);
  const products = await importVendorProducts(ctx, categories);
  await importCities(ctx);
  await importTnc(ctx);
  await importVendorRecords(ctx, categories, products);
}

const clockAt = (iso: string) => () => new Date(iso);

async function importCategories(ctx: ImportContext): Promise<Map<string, string>> {
  const r = ctx.report.for('vendors.categories');
  const byName = new Map((await ctx.tx.vendorCategories.listAll()).map((c) => [nameKey(c.name), c.id]));
  for (const c of ctx.src.rows('vendor_categories')) {
    const name = text(c.name, 100);
    if (!name) continue;
    if (byName.has(nameKey(name))) {
      r.matched++;
      continue;
    }
    const colorNo = num(String(c.color_class ?? '').replace(/^c/, ''));
    const at = legacyTime(c.created_at) ?? legacyTime(c.updated_at) ?? ctx.now;
    const row = await ctx.tx.vendorCategories.create({
      id: newId(),
      name,
      icon: text(c.icon, 8),
      color: CATEGORY_COLORS[colorNo && colorNo >= 1 && colorNo <= 12 ? colorNo - 1 : 6]!,
      description: longText(c.description, 500),
      sortOrder: num(c.sort_order) ?? 0,
      status: oneOf(c.status, ['active', 'inactive'] as const, 'active'),
      notes: longText(c.notes),
      createdBy: null,
      createdAt: at,
      updatedAt: at,
    });
    byName.set(nameKey(name), row.id);
    r.imported++;
  }
  return byName;
}

async function importVendorProducts(ctx: ImportContext, categories: Map<string, string>): Promise<Map<string, string>> {
  const r = ctx.report.for('vendors.products');
  const existing = await ctx.tx.vendorProducts.listAll();
  const byName = new Map(existing.map((p) => [nameKey(p.name), p.id]));
  const codes = new Set(existing.map((p) => p.code.toLowerCase()));
  const legacy = ctx.src.rows('vendor_products');
  // Keep old codes and move the counters past them before any new code is handed out.
  for (const p of legacy) {
    const m = /^SPL-P-(\d{2})-(\d+)$/.exec(text(p.code) ?? '');
    if (m) await raiseCounter(ctx.tx, `VP-${m[1]}`, Number(m[2]), ctx.now);
  }
  for (const p of legacy) {
    const name = text(p.name, 200);
    if (!name) continue;
    if (byName.has(nameKey(name))) {
      r.matched++;
      continue;
    }
    const catName = text(p.category);
    let categoryId = catName ? categories.get(nameKey(catName)) : undefined;
    if (!categoryId) {
      categoryId = categories.get(nameKey('Other')) ?? [...categories.values()][0];
      if (!categoryId) {
        r.skipped.push({ ref: `product "${name}"`, reason: 'no category to put it in' });
        continue;
      }
      r.notes.push(`"${name}": category "${catName ?? ''}" not found, filed under the first category`);
    }
    let code = text(p.code, 30);
    if (!code || codes.has(code.toLowerCase())) {
      code = await nextCode(ctx.tx, clockAt(ctx.now), 'VP', productCode, async (c) => codes.has(c.toLowerCase()));
    }
    codes.add(code.toLowerCase());
    const gst = num(p.gst_rate);
    const at = legacyTime(p.created_at) ?? legacyTime(p.updated_at) ?? ctx.now;
    const row = await ctx.tx.vendorProducts.create({
      id: newId(),
      code,
      name,
      categoryId,
      unit: oneOf(p.unit, PRODUCT_UNITS, 'Nos'),
      altUnit: text(p.alt_unit, 20),
      convFactor: num(p.conv_factor) && num(p.conv_factor)! > 0 ? num(p.conv_factor) : null,
      hsn: text(p.hsn, 10),
      gstRate: gst != null && (GST_RATES as readonly number[]).includes(gst) ? (gst as GstRate) : null,
      moq: num(p.moq) || null,
      leadTimeDays: num(p.lead_time) || null,
      description: longText(p.description, 500),
      notes: longText(p.notes),
      createdBy: null,
      createdAt: at,
      updatedAt: at,
    });
    byName.set(nameKey(name), row.id);
    r.imported++;
  }
  return byName;
}

async function importCities(ctx: ImportContext) {
  const r = ctx.report.for('vendors.cities');
  const states = new Map((await ctx.tx.states.listAll()).map((s) => [s.name.toLowerCase(), s.id]));
  for (const c of ctx.src.rows('vendor_cities')) {
    const city = text(c.city, 100);
    const stateId = states.get((text(c.state) ?? '').toLowerCase());
    if (!city || !stateId) {
      r.skipped.push({ ref: `city "${city ?? ''}"`, reason: stateId ? 'no city name' : `unknown state "${text(c.state) ?? ''}"` });
      continue;
    }
    if (await ctx.tx.cities.find(city, stateId)) {
      r.matched++;
      continue;
    }
    // A pincode belongs to one city: leave out any another city already lists.
    const pincodes: string[] = [];
    for (const p of json<unknown[]>(c.pincodes, [])) {
      const pin = pin6(p);
      if (pin && !pincodes.includes(pin) && !(await ctx.tx.cities.findByPincode(pin))) pincodes.push(pin);
    }
    const at = legacyTime(c.updated_at) ?? ctx.now;
    await ctx.tx.cities.create({ id: newId(), city, stateId, isCustom: true, pincodes, createdBy: null, createdAt: at, updatedAt: at });
    r.imported++;
  }
}

async function importTnc(ctx: ImportContext) {
  const r = ctx.report.for('vendors.tnc');
  const titles = new Set((await ctx.tx.tnc.listAll()).map((t) => nameKey(t.title)));
  for (const t of ctx.src.rows('vendor_tnc')) {
    const title = text(t.title, 200);
    const body = longText(t.body, 10_000);
    if (!title || !body) continue;
    if (titles.has(nameKey(title))) {
      r.matched++;
      continue;
    }
    const at = legacyTime(t.created_at) ?? legacyTime(t.updated_at) ?? ctx.now;
    await ctx.tx.tnc.create({
      id: newId(),
      title,
      category: TNC_CATEGORIES.find((c) => c.toLowerCase() === (text(t.category) ?? '').toLowerCase()) ?? null,
      version: text(t.version, 20) ?? '1.0',
      body,
      summary: longText(t.summary, 500),
      status: oneOf(t.status, ['active', 'inactive'] as const, 'active'),
      appliesTo: oneOf(t.applies, TNC_APPLIES, 'all'),
      notes: longText(t.notes),
      createdBy: null,
      createdAt: at,
      updatedAt: at,
    });
    titles.add(nameKey(title));
    r.imported++;
  }
}

async function importVendorRecords(ctx: ImportContext, categories: Map<string, string>, products: Map<string, string>) {
  const r = ctx.report.for('vendors.vendors');
  const codes = new Set((await ctx.tx.vendors.listAll()).map((v) => v.code.toLowerCase()));
  const legacy = ctx.src.rows('vendor_records');
  for (const v of legacy) {
    const m = /^SPL-VEN-(\d{2})-(\d+)$/.exec(text(v.code) ?? '');
    if (m) await raiseCounter(ctx.tx, `VEN-${m[1]}`, Number(m[2]), ctx.now);
  }
  for (const v of legacy) {
    const name = text(v.name, 200);
    if (!name) {
      r.skipped.push({ ref: `vendor ${String(v.id)}`, reason: 'no name' });
      continue;
    }
    let code = text(v.code, 30);
    const oldCode = code;
    if (!code || codes.has(code.toLowerCase())) {
      code = await nextCode(ctx.tx, clockAt(ctx.now), 'VEN', vendorCode, async (c) => codes.has(c.toLowerCase()));
      if (oldCode) r.notes.push(`${name}: old code ${oldCode} was used twice, now ${code}`);
    }
    codes.add(code.toLowerCase());

    const categoryIds = [...new Set(json<unknown[]>(v.categories, []).map((c) => categories.get(nameKey(c))).filter((x): x is string => !!x))];
    const productIds = [
      ...new Set(
        json<unknown[]>(v.products, [])
          .map((p) => products.get(nameKey(typeof p === 'object' && p ? (p as { name?: unknown }).name : p)))
          .filter((x): x is string => !!x),
      ),
    ];
    const createdAt = legacyTime(v.created_at) ?? ctx.now;
    const status = oneOf(v.status, VENDOR_STATUSES, 'pending');
    const rating = num(v.rating);
    const reached = (s: (typeof VENDOR_STATUSES)[number][]) => s.includes(status);
    const extras = [
      longText(v.notes),
      text(v.phone) && !mobile10(v.phone) ? `Phone: ${text(v.phone)}` : null,
      text(v.gst) && !gstin(v.gst) ? `GST: ${text(v.gst)}` : null,
      text(v.pan) && !pan(v.pan) ? `PAN: ${text(v.pan)}` : null,
      text(v.payment_terms) && !PAYMENT_TERMS.some((t) => t.toLowerCase() === text(v.payment_terms)!.toLowerCase()) ? `Payment terms: ${text(v.payment_terms)}` : null,
    ].filter(Boolean);
    await ctx.tx.vendors.create({
      id: newId(),
      code,
      name,
      type: VENDOR_TYPES.find((t) => t.toLowerCase() === (text(v.type) ?? '').toLowerCase()) ?? null,
      yearEstablished: null,
      categoryIds,
      productIds,
      contact: text(v.contact, 100),
      designation: text(v.designation, 100),
      phone: mobile10(v.phone),
      email: email(v.email),
      address: longText(v.address, 500),
      pincode: pin6(v.pincode),
      city: text(v.city, 100),
      state: text(v.state, 100),
      website: text(v.website, 200),
      gst: gstin(v.gst),
      pan: pan(v.pan),
      msme: text(v.msme, 50),
      paymentTerms: PAYMENT_TERMS.find((t) => t.toLowerCase() === (text(v.payment_terms) ?? '').toLowerCase()) ?? null,
      bank: text(v.bank, 100),
      branch: null,
      accountNo: text(v.account_no, 30),
      ifsc: text(v.ifsc, 11)?.toUpperCase() ?? null,
      documents: [],
      rating: rating && rating >= 1 && rating <= 5 ? Math.round(rating) : null,
      notes: extras.length ? extras.join('\n') : null,
      status,
      submittedAt: createdAt,
      approvedAt: reached(['approved', 'active', 'inactive']) ? (legacyTime(v.approved_at) ?? null) : null,
      approvedBy: reached(['approved', 'active', 'inactive']) ? userIdFor(ctx, v.approved_by) : null,
      activatedAt: reached(['active', 'inactive']) ? (legacyTime(v.activated_at) ?? null) : null,
      activatedBy: null,
      blacklistReason: status === 'blacklisted' ? (text(v.blacklist_reason, 500) ?? 'Blacklisted on the old site (no reason recorded)') : null,
      blacklistedAt: status === 'blacklisted' ? (legacyTime(v.blacklisted_at) ?? createdAt) : null,
      blacklistedBy: null,
      createdBy: userIdFor(ctx, v.created_by),
      createdAt,
      updatedAt: legacyTime(v.updated_at) ?? createdAt,
    });
    r.imported++;
  }
}
