// Electricity (meter readings, rates, bills, meter details), DWPAS (departments, employees, daily plans) and
// Maintenance (areas, work orders with their timeline). Master names already in the new database are matched.
import { BILL_CHARGES, SHIFTS, type BillCharge, type RateKind } from '../contracts/electricity';
import { EMPLOYEE_TYPES, LINE_PRIORITIES, PLAN_STATUSES, PLAN_TYPES, type PlanLine, type PlanStep } from '../contracts/dwpas';
import { MT_CATEGORIES, MT_PRIORITIES, MT_STATUSES, TIMELINE_TYPES, type TimelineEntry } from '../contracts/maintenance';
import { newId } from '../lib/crypto';
import { userIdFor, type ImportContext } from './context';
import { json, legacyDate, legacyTime, longText, nameKey, num, oneOf, paise, text } from './util';

export async function importOperations(ctx: ImportContext) {
  await importElectricity(ctx);
  await importDwpas(ctx);
  await importMaintenance(ctx);
}

// ── Electricity ──────────────────────────────────────────────────────

/** The old power factor was stored negative for lagging (−0.757); the new app keeps 0–1. */
const pfOf = (v: unknown) => {
  const n = num(v);
  if (n == null) return null;
  const a = Math.abs(n);
  return a <= 1 ? a : null;
};

async function importElectricity(ctx: ImportContext) {
  const rates = ctx.report.for('electricity.rates');
  const have = new Set((await ctx.tx.elRates.listAll()).map((r) => `${r.kind}|${r.effectiveFrom}`));
  const histories: [string, RateKind, (row: Record<string, unknown>) => number | null][] = [
    ['electricity_mf_history', 'mf', (r) => num(r.mf)],
    ['electricity_fc_history', 'fixed', (r) => (num(r.fc) == null ? null : paise(r.fc))],
    ['electricity_er_history', 'energy', (r) => (num(r.rate) == null ? null : paise(r.rate))],
    ['electricity_fr_history', 'fuel', (r) => (num(r.rate) == null ? null : paise(r.rate))],
  ];
  for (const [table, kind, value] of histories) {
    for (const r of ctx.src.rows(table)) {
      const effectiveFrom = legacyDate(r.effective_date);
      const v = value(r);
      if (!effectiveFrom || v == null) continue;
      if (have.has(`${kind}|${effectiveFrom}`)) {
        rates.matched++;
        continue;
      }
      const at = legacyTime(r.created_at) ?? ctx.now;
      await ctx.tx.elRates.create({ id: newId(), kind, value: v, effectiveFrom, createdBy: null, createdAt: at, updatedAt: at });
      have.add(`${kind}|${effectiveFrom}`);
      rates.imported++;
    }
  }

  const readings = ctx.report.for('electricity.readings');
  const ats = new Set((await ctx.tx.elReadings.listAll()).map((r) => r.at));
  for (const r of ctx.src.rows('electricity_readings')) {
    const date = legacyDate(r.date);
    const m = /^(\d{1,2}):(\d{2})/.exec(text(r.time) ?? '');
    const kwh = num(r.kwh);
    const ref = `reading ${text(r.date) ?? '?'} ${text(r.shift) ?? ''} ${text(r.time) ?? ''}`;
    if (!date || !m || kwh == null || kwh <= 0) {
      readings.skipped.push({ ref, reason: !date ? 'no date' : !m ? 'no time' : 'no meter reading' });
      continue;
    }
    const time = `${m[1]!.padStart(2, '0')}:${m[2]}`;
    const at = `${date}T${time}`;
    if (ats.has(at)) {
      readings.skipped.push({ ref, reason: 'another reading at the same date and time' });
      continue;
    }
    ats.add(at);
    const created = legacyTime(r.created_at) ?? ctx.now;
    await ctx.tx.elReadings.create({
      id: newId(),
      date,
      shift: oneOf(r.shift, SHIFTS, Number(m[1]) < 12 ? 'AM' : 'PM'),
      time,
      at,
      kwh,
      pf: pfOf(r.pf),
      nightKwh: num(r.night_kwh),
      remarks: longText(r.remarks),
      createdBy: userIdFor(ctx, r.created_by),
      createdAt: created,
      updatedAt: created,
    });
    readings.imported++;
  }

  const bills = ctx.report.for('electricity.bills');
  const billDates = new Set((await ctx.tx.elBills.listAll()).map((b) => b.billDate));
  const chargeCol: Record<BillCharge, string> = {
    demand: 'demand_chg',
    energy: 'energy_chg',
    fuelSurcharge: 'fuel_sur',
    pfRebate: 'pf_rebate',
    nightRebate: 'night_rebate',
    ehvRebate: 'ehv_rebate',
    timeOfUse: 'tou_chg',
    gt: 'gt_chg',
    totalConsumption: 'total_consp',
    electricityDuty: 'elec_duty',
    meterCharges: 'meter_chg',
    tcs: 'tcs',
  };
  for (const b of ctx.src.rows('electricity_bills')) {
    const billDate = legacyDate(b.bill_date);
    if (!billDate || billDates.has(billDate)) {
      bills.skipped.push({ ref: `bill ${text(b.bill_date) ?? '?'}`, reason: billDate ? 'another bill on the same date' : 'no bill date' });
      continue;
    }
    billDates.add(billDate);
    const charges = Object.fromEntries(BILL_CHARGES.map((c) => [c, num(b[chargeCol[c]]) == null ? null : paise(b[chargeCol[c]], true)])) as Record<BillCharge, number | null>;
    const at = legacyTime(b.created_at) ?? ctx.now;
    await ctx.tx.elBills.create({
      id: newId(),
      billDate,
      dueDate: legacyDate(b.due_date),
      paidDate: legacyDate(b.paid_date),
      advancePaymentPaise: num(b.adv_payment) == null ? null : paise(b.adv_payment),
      kwhReading: num(b.kwh_curr) ?? 0,
      kvarhReading: num(b.kvarh_curr),
      pf: pfOf(b.pf),
      nightUnits: num(b.night_units),
      charges,
      netPayablePaise: num(b.net_payable) == null ? null : paise(b.net_payable, true),
      totalPayablePaise: paise(b.total_payable, true),
      remarks: longText(b.remarks),
      invoice: null,
      createdBy: userIdFor(ctx, b.created_by),
      createdAt: at,
      updatedAt: legacyTime(b.updated_at) ?? at,
    });
    if (text(b.pdf_data)) bills.notes.push(`Bill ${billDate}: the attached PDF was not carried over; attach it again in the new app`);
    bills.imported++;
  }

  const meter = ctx.src.rows('electricity_meter_config')[0];
  if (meter) {
    const r = ctx.report.for('electricity.meter');
    await ctx.tx.settings.set(
      'electricity.meter',
      {
        meterNo: text(meter.meter_no, 50),
        consumerNo: text(meter.consumer_no, 50),
        category: text(meter.category, 100),
        sanctionedLoadKva: num(meter.sanc_load),
        ctRatio: text(meter.ct, 50),
        ptRatio: text(meter.pt, 50),
        tariff: text(meter.tariff, 50),
        billingCycle: (text(meter.cycle) ?? '').toLowerCase().startsWith('bi') ? 'Bi-monthly' : 'Monthly',
      },
      null,
      legacyTime(meter.updated_at) ?? ctx.now,
    );
    r.imported++;
  }
}

// ── DWPAS ────────────────────────────────────────────────────────────

const active = (v: unknown) => !(v === 0 || v === '0' || v === false || v === 'false');

async function importDwpas(ctx: ImportContext) {
  const deps = ctx.report.for('dwpas.departments');
  const depNames = new Set((await ctx.tx.dwDepartments.listAll()).map((d) => nameKey(d.name)));
  for (const d of ctx.src.rows('dwpas_departments')) {
    const name = text(d.name, 100);
    if (!name) continue;
    if (depNames.has(nameKey(name))) {
      deps.matched++;
      continue;
    }
    const at = legacyTime(d.created_at) ?? ctx.now;
    await ctx.tx.dwDepartments.create({
      id: newId(),
      name,
      code: text(d.code, 20),
      head: text(d.head, 100) ?? '—',
      description: longText(d.description, 500),
      active: active(d.is_active),
      createdBy: null,
      createdAt: at,
      updatedAt: at,
    });
    depNames.add(nameKey(name));
    deps.imported++;
  }

  const emps = ctx.report.for('dwpas.employees');
  const empNames = new Set((await ctx.tx.dwEmployees.listAll()).map((e) => nameKey(e.name)));
  for (const e of ctx.src.rows('dwpas_employees')) {
    const name = text(e.name, 100);
    if (!name) continue;
    if (empNames.has(nameKey(name))) {
      emps.matched++;
      continue;
    }
    const at = legacyTime(e.created_at) ?? ctx.now;
    await ctx.tx.dwEmployees.create({
      id: newId(),
      code: text(e.code, 20),
      name,
      department: text(e.dept, 100),
      designation: text(e.desg, 100),
      type: oneOf(e.type, EMPLOYEE_TYPES, 'Skilled'),
      active: active(e.is_active),
      createdBy: null,
      createdAt: at,
      updatedAt: at,
    });
    empNames.add(nameKey(name));
    emps.imported++;
  }

  const plans = ctx.report.for('dwpas.plans');
  for (const p of ctx.src.rows('dwpas_plans')) {
    const date = legacyDate(p.plan_date);
    if (!date) {
      plans.skipped.push({ ref: `plan ${String(p.id)}`, reason: 'no plan date' });
      continue;
    }
    const lines: PlanLine[] = json<Record<string, unknown>[]>(p.lines, [])
      .filter((l) => l && typeof l === 'object')
      .map((l) => ({
        department: text(l.dept, 100) ?? '—',
        head: text(l.head, 100) ?? '—',
        work: longText(l.work, 500) ?? '—',
        qty: num(l.qty) ?? 0,
        unit: text(l.unit, 20) ?? 'Nos',
        skilled: num(l.skilled) ?? 0,
        unskilled: num(l.unskilled) ?? 0,
        machine: text(l.machine, 100),
        priority: oneOf(l.priority, LINE_PRIORITIES, 'Medium'),
        operator: text(l.operator, 100),
        actualQty: num(l.actualQty),
        actualSkilled: num(l.actualSkilled),
        actualUnskilled: num(l.actualUnskilled),
        reason: longText(l.reason, 500),
        headRemarks: longText(l.headRemarks, 500),
      }));
    const status = oneOf(p.status, PLAN_STATUSES, 'Draft');
    const at = legacyTime(p.created_at) ?? ctx.now;
    const preparedName = text(p.prepared_by, 100);
    const trail: PlanStep[] =
      status === 'Draft' ? [] : [{ action: status === 'Approved' ? 'approved' : 'submitted', by: null, byName: preparedName ?? 'Old site', at: legacyTime(p.saved_at) ?? at, note: 'Imported from the old site' }];
    await ctx.tx.dwPlans.create({
      id: newId(),
      date,
      type: oneOf(p.plan_type, PLAN_TYPES, 'Regular Day'),
      preparedBy: preparedName,
      remarks: longText(p.remarks),
      status,
      lines,
      trail,
      createdBy: userIdFor(ctx, preparedName),
      createdAt: at,
      updatedAt: legacyTime(p.updated_at) ?? at,
    });
    plans.imported++;
  }
}

// ── Maintenance ──────────────────────────────────────────────────────

async function importMaintenance(ctx: ImportContext) {
  const areas = ctx.report.for('maintenance.areas');
  const areaNames = new Set((await ctx.tx.mtAreas.listAll()).map((a) => nameKey(a.name)));
  for (const a of ctx.src.rows('maintenance_areas')) {
    const name = text(a.name, 100);
    if (!name) continue;
    if (areaNames.has(nameKey(name))) {
      areas.matched++;
      continue;
    }
    const at = legacyTime(a.created_at) ?? ctx.now;
    await ctx.tx.mtAreas.create({ id: newId(), name, active: active(a.is_active), createdBy: null, createdAt: at, updatedAt: at });
    areaNames.add(nameKey(name));
    areas.imported++;
  }

  const wos = ctx.report.for('maintenance.work_orders');
  const timeline = ctx.src.rows('maintenance_timeline');
  const woNos = new Set((await ctx.tx.mtWorkOrders.listAll()).map((w) => w.woNo.toLowerCase()));
  for (const w of ctx.src.rows('maintenance_work_orders')) {
    const woNo = text(w.id, 30);
    const title = text(w.title, 200);
    if (!woNo || !title || woNos.has(woNo.toLowerCase())) {
      wos.skipped.push({ ref: `work order ${woNo ?? '?'}`, reason: !title ? 'no title' : 'number already used' });
      continue;
    }
    woNos.add(woNo.toLowerCase());
    const createdAt = legacyTime(w.created_at) ?? ctx.now;
    const area = text(w.area, 100) ?? '—';
    if (!areaNames.has(nameKey(area))) wos.notes.push(`${woNo}: area "${area}" is not in the area list`);
    const category = oneOf(w.category, MT_CATEGORIES, 'Mechanical');
    const entries: TimelineEntry[] = timeline
      .filter((t) => t.work_order_id === w.id)
      .map((t) => ({
        id: newId(),
        type: oneOf(t.entry_type, TIMELINE_TYPES, 'note'),
        text: longText(t.entry_text, 1000) ?? '',
        by: userIdFor(ctx, t.entry_by),
        byName: text(t.entry_by, 100) ?? 'Old site',
        at: legacyTime(t.created_at) ?? createdAt,
      }));
    await ctx.tx.mtWorkOrders.create({
      id: newId(),
      woNo,
      title,
      category,
      area,
      equipment: null,
      station: null,
      priority: oneOf(w.priority, MT_PRIORITIES, 'High'),
      status: oneOf(w.status, MT_STATUSES, 'Open'),
      assignee: text(w.assignee, 100) ?? '—',
      description: longText(w.description),
      notes: [longText(w.notes), text(w.category) && !MT_CATEGORIES.some((c) => c.toLowerCase() === text(w.category)!.toLowerCase()) ? `Category: ${text(w.category)}` : null].filter(Boolean).join('\n') || null,
      dueDate: legacyDate(w.due_date) ?? legacyDate(createdAt)!,
      completedOn: legacyDate(w.completed_at),
      timeline: entries,
      photos: [],
      createdBy: userIdFor(ctx, w.created_by),
      createdAt,
      updatedAt: legacyTime(w.updated_at) ?? createdAt,
    });
    wos.imported++;
  }
}
