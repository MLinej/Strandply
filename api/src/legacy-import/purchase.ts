// Purchase ERP: purchase orders, inward entries (per material) and opening stock, from the old purchase_state blob.
// The old app stored rates per ton for some Nilgiri entries and per kg for others, so the rate is worked out from
// each entry's invoice basic amount where it has one. Every entry is recalculated with the new app's calcEntry and
// any whose invoice total differs from the old one by more than ₹1 is listed in the report for checking.
import {
  amountFor,
  calcEntry,
  MATERIAL_BY_ID,
  MATERIAL_IDS,
  TAX_TYPES,
  type MaterialId,
  type OpeningItem,
  type TaxType,
} from '../contracts/purchase';
import { newId } from '../lib/crypto';
import { userIdFor, type ImportContext } from './context';
import { gstin, legacyDate, legacyTime, longText, mobile10, nameKey, num, oneOf, pan, paise, text } from './util';

type LegacyEntry = Record<string, unknown>;

export async function importPurchase(ctx: ImportContext) {
  const vendors = await vendorIndex(ctx);
  const pos = await importOrders(ctx, vendors);
  await importEntries(ctx, vendors, pos);
  await importOpeningStock(ctx);
}

interface VendorRef {
  id: string;
  name: string;
  code: string;
}
async function vendorIndex(ctx: ImportContext) {
  const all = await ctx.tx.vendors.listAll();
  const byCode = new Map(all.map((v) => [v.code.toLowerCase(), v as VendorRef]));
  const byName = new Map(all.map((v) => [nameKey(v.name), v as VendorRef]));
  return (code: unknown, name: unknown): VendorRef | null => byCode.get((text(code) ?? '').toLowerCase()) ?? byName.get(nameKey(name)) ?? null;
}

/** GST % from the old split: cgst 0.09 + sgst 0.09 → 18; 9 + 9 → 18; IGST from the invoice amounts. */
function gstPctOf(e: LegacyEntry, taxType: TaxType): number {
  if (taxType === 'URD') return 0;
  const frac = (v: unknown) => {
    const n = num(v) ?? 0;
    return n > 0 && n < 1 ? n * 100 : n;
  };
  let pct = taxType === 'IGST' ? frac(e.igst_pct) : frac(e.cgst_pct) + frac(e.sgst_pct);
  if (!pct) {
    const basic = num(e.basic_inv) ?? 0;
    const tax = (num(e.cgst_inv) ?? 0) + (num(e.sgst_inv) ?? 0) + (num(e.igst_inv) ?? 0);
    if (basic > 0 && tax > 0) pct = (tax / basic) * 100;
  }
  return [0, 5, 12, 18, 28].reduce((best, r) => (Math.abs(r - pct) < Math.abs(best - pct) ? r : best), 18);
}

/**
 * Paise per rate unit. For per-ton materials the old rate was sometimes per kg (6.75 for ₹6,750/ton): the invoice
 * basic amount decides; without one, a rate under ₹100 is taken as per kg.
 */
function ratePaiseOf(material: MaterialId, e: LegacyEntry): { ratePaise: number; perKg: boolean } {
  const rate = num(e.rate) ?? 0;
  if (MATERIAL_BY_ID[material].rateBasis !== 'ton') return { ratePaise: Math.round(rate * 100), perKg: false };
  const basic = num(e.basic_inv) ?? 0;
  const qty = num(e.inv_qty) ?? 0;
  let perKg = rate > 0 && rate < 100;
  if (basic > 0 && qty > 0) {
    const perKgRate = basic / qty;
    perKg = Math.abs(perKgRate - rate) < Math.abs(perKgRate * 1000 - rate);
  }
  return { ratePaise: Math.round(rate * (perKg ? 1000 : 1) * 100), perKg };
}

async function importOrders(ctx: ImportContext, vendorOf: Awaited<ReturnType<typeof vendorIndex>>): Promise<Map<string, string>> {
  const r = ctx.report.for('purchase.orders');
  const byNo = new Map<string, string>();
  for (const p of ctx.src.state<LegacyEntry[]>('purchase_state', 'pos') ?? []) {
    const poNo = text(p.no, 50);
    const material = MATERIAL_IDS.find((m) => m === text(p.mat));
    if (!poNo || !material) {
      r.skipped.push({ ref: `PO ${poNo ?? '?'}`, reason: !poNo ? 'no PO number' : `unknown material "${text(p.mat) ?? ''}"` });
      continue;
    }
    const existing = await ctx.tx.purchaseOrders.getByPoNo(poNo);
    if (existing || byNo.has(poNo.toLowerCase())) {
      byNo.set(poNo.toLowerCase(), existing?.id ?? byNo.get(poNo.toLowerCase())!);
      r.matched++;
      continue;
    }
    const qty = num(p.qty) ?? 0;
    const { ratePaise } = ratePaiseOf(material, { rate: p.rate });
    const vendorName = text(p.vendor, 200) ?? '(vendor not recorded)';
    const vendor = vendorOf(null, vendorName);
    const date = legacyDate(p.date) ?? legacyDate(ctx.now)!;
    const at = legacyTime(p.date) ?? ctx.now;
    const row = await ctx.tx.purchaseOrders.create({
      id: newId(),
      poNo,
      date,
      material,
      vendorId: vendor?.id ?? null,
      vendorName: vendor?.name ?? vendorName,
      lines: [{ itemId: null, itemName: MATERIAL_BY_ID[material].label, hsn: null, qty, ratePaise, amountPaise: amountFor(material, qty, ratePaise) }],
      qty,
      ratePaise,
      // The old POs recorded no tax; GST is left at 0 rather than guessed.
      taxType: 'SG+CG',
      gstPct: 0,
      freightPaise: 0,
      paymentTerms: null,
      deliveryTerms: null,
      deliveryDate: null,
      quotationRef: null,
      remarks: longText(p.remarks),
      tncIds: [],
      // Goods were received against them on the old site, so they come in approved.
      status: 'approved',
      reviewedBy: null,
      reviewedAt: null,
      approvedBy: null,
      approvedAt: at,
      createdBy: null,
      createdAt: at,
      updatedAt: at,
    });
    byNo.set(poNo.toLowerCase(), row.id);
    r.imported++;
  }
  return byNo;
}

async function importEntries(ctx: ImportContext, vendorOf: Awaited<ReturnType<typeof vendorIndex>>, pos: Map<string, string>) {
  const r = ctx.report.for('purchase.entries');
  const entries = ctx.src.state<Record<string, LegacyEntry[]>>('purchase_state', 'entries') ?? {};
  const seen = new Set<string>();
  for (const material of MATERIAL_IDS) {
    const def = MATERIAL_BY_ID[material];
    for (const e of entries[material] ?? []) {
      const ref = `${def.label} sr ${text(e.sr) ?? '?'} (invoice ${text(e.inv_no) ?? '—'})`;
      const date = legacyDate(e.date);
      if (!date && !text(e.vendor) && !num(e.inv_qty) && !text(e.inv_no)) {
        r.skipped.push({ ref, reason: 'blank row in the old register (no date, vendor, quantity or invoice)' });
        continue;
      }
      if (!date) {
        r.skipped.push({ ref, reason: `no valid date ("${text(e.date) ?? ''}")` });
        continue;
      }
      const taxType = oneOf(e.tax_type, TAX_TYPES, 'SG+CG');
      const gstPct = gstPctOf(e, taxType);
      const { ratePaise, perKg } = ratePaiseOf(material, e);
      const scale = perKg ? 1000 : 1;
      const invQty = num(e.inv_qty) ?? 0;
      const splQty = num(e.spl_qty) ?? invQty;
      const rateDiffPaise = Math.round((num(e.dn_rate_diff) ?? 0) * scale * 100);
      const otherChargesPaise = paise(e.other_charges) + paise(e.freight_inv);
      const raiseNotes = def.notes !== 'none';
      const lotNo = text(e.lot, 20) ?? text(e.so, 20) ?? `${def.lotPrefix}${text(e.sr) ?? ''}`;
      const key = `${material}|${lotNo}|${text(e.inv_no) ?? ''}`.toLowerCase();
      if (seen.has(key)) {
        r.skipped.push({ ref, reason: 'same material, lot and invoice already imported' });
        continue;
      }
      seen.add(key);
      const poText = text(e.po, 50);
      const poId = poText ? (pos.get(poText.toLowerCase()) ?? null) : null;
      const vendorName = text(e.vendor, 200) ?? '(vendor not recorded)';
      const vendor = vendorOf(e.v_code, vendorName);
      const createdAt = legacyTime(e.date) ?? ctx.now;

      // Compare the new calculation with what the old site showed.
      const calc = calcEntry({ material, invQty, splQty, ratePaise, raiseNotes, rateDiffPaise, otherChargesPaise, taxType, gstPct });
      const oldTotal = num(e.total_inv);
      if (oldTotal != null && oldTotal > 0 && Math.abs(calc.invoice.total - Math.round(oldTotal * 100)) > 100) {
        const newTotal = (calc.invoice.total / 100).toFixed(2);
        const why =
          taxType === 'URD' && Math.abs(oldTotal - (num(e.basic_inv) ?? 0)) > 1
            ? 'marked URD (no GST) but the old site still added GST'
            : otherChargesPaise > 0 && Math.abs((num(e.basic_inv) ?? 0) * 100 - amountFor(material, invQty, ratePaise)) >= otherChargesPaise - 100
              ? 'the old site taxed the freight/other charges with the goods; the new app adds them after GST'
              : 'rounding or rate difference';
        r.notes.push(`${ref}: invoice total ₹${newTotal} in the new app vs ₹${oldTotal} on the old site (${why})`);
      }

      await ctx.tx.purchaseEntries.create({
        id: newId(),
        material,
        date,
        lotNo,
        poId,
        invoiceNo: text(e.inv_no, 50) ?? '(not recorded)',
        invoiceDate: legacyDate(e.inv_date),
        taxType,
        gstPct,
        vehicleNo: text(e.truck, 20),
        driver: text(e.driver, 100),
        transporter: text(e.transport, 100),
        rstNo: text(e.rst, 20),
        mrnNo: text(e.mrn, 20),
        grnNo: text(e.grn, 20),
        remarks: [longText(e.remarks), poText && !poId ? `PO: ${poText}` : null, text(e.paid_amt) ? `Paid ₹${text(e.paid_amt)}${text(e.paid_date) ? ` on ${text(e.paid_date)}` : ''}` : null]
          .filter(Boolean)
          .join('\n') || null,
        itemId: null,
        itemName: null,
        hsn: null,
        species: material === 'nilgiri' ? text(e.species, 50) : null,
        veneerType: def.hasVeneerType ? text(e.veneer_type, 50) : null,
        altQtyPcs: num(e.alt_qty_pcs),
        lines: [],
        raiseNotes,
        invQty,
        splQty,
        ratePaise,
        rateDiffPaise,
        otherChargesPaise,
        status: e._approved === true ? 'approved' : 'pending',
        approvedBy: null,
        approvedAt: e._approved === true ? createdAt : null,
        qtyNoteStatus: 'Pending',
        rateNoteStatus: 'Pending',
        vendorId: vendor?.id ?? null,
        vendorName: vendor?.name ?? vendorName,
        vendorCode: vendor?.code ?? text(e.v_code, 30),
        gstin: gstin(e.v_gstin),
        pan: pan(e.v_pan),
        city: text(e.city, 100),
        state: text(e.state, 100),
        mobile: mobile10(e.v_mobile),
        createdBy: userIdFor(ctx, e.created_by),
        createdAt,
        updatedAt: createdAt,
      });
      r.imported++;
    }
  }
  // The old erp_purchases table holds a few early test copies of the same entries; they are left out.
  const extra = ctx.src.rows('erp_purchases');
  if (extra.length) r.notes.push(`${extra.length} rows in the old erp_purchases table were not imported: early copies, the entries come from the purchase register`);
}

async function importOpeningStock(ctx: ImportContext) {
  const r = ctx.report.for('purchase.opening');
  const years =
    ctx.src.state<
      Record<string, { asOnDate?: unknown; lockedByApproval?: unknown; _approval?: { approvedBy?: unknown; approvedAt?: unknown } | null; items?: Record<string, { qty?: unknown; rate?: unknown; remarks?: unknown }> }>
    >('purchase_state', 'opening_stock') ?? {};
  for (const [fy, y] of Object.entries(years)) {
    const items: OpeningItem[] = [];
    for (const [mat, it] of Object.entries(y.items ?? {})) {
      const material = MATERIAL_IDS.find((m) => m === mat);
      const qty = num(it?.qty) ?? 0;
      if (!material || qty <= 0) continue;
      items.push({ material, species: null, qty, ratePaise: ratePaiseOf(material, { rate: it?.rate }).ratePaise, remarks: longText(it?.remarks) });
    }
    if (!items.length) {
      r.notes.push(`FY ${fy}: opening stock is all zero on the old site, nothing to import`);
      continue;
    }
    if (await ctx.tx.openingStock.get(fy)) {
      r.matched++;
      continue;
    }
    const approved = y.lockedByApproval === true;
    const approvedAt = approved ? (legacyTime(y._approval?.approvedAt) ?? ctx.now) : null;
    await ctx.tx.openingStock.put({
      fy,
      asOnDate: legacyDate(y.asOnDate) ?? `${fy.slice(0, 4)}-03-31`,
      items,
      status: approved ? 'approved' : 'draft',
      approvedBy: approved ? userIdFor(ctx, y._approval?.approvedBy) : null,
      approvedAt,
      createdBy: null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });
    r.imported++;
    r.notes.push(`FY ${fy}: opening stock imported${approved ? ' as approved' : ' as a draft'} (${items.map((i) => `${MATERIAL_BY_ID[i.material].label} ${i.qty}`).join(', ')})`);
  }
}
