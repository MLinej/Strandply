// Raw material stock ledger (legacy renderInventory / opening stock module / consumption).
// Opening + purchases (SPL qty) − returns − consumption = closing, per FY, valued at basic (GST is input credit).
// Consumption = the lots used by Production's chipping and resin reports, plus what is recorded on the stock page.
import {
  amountFor,
  fyEnd,
  fyOf,
  fyStart,
  MATERIAL_BY_ID,
  MATERIALS,
  prevFy,
  type AgeBucket,
  type ConsumptionEntry,
  type ConsumptionEntryView,
  type ConsumptionInput,
  type InventoryView,
  type LedgerRow,
  type MaterialId,
  type OpeningItem,
  type OpeningStockView,
} from '../../contracts/purchase';
import { isoNow, type Clock } from '../../lib/clock';
import { businessToday } from '../../lib/dates';
import { conflict, notFound, validationFailed } from '../../lib/errors';
import { newId } from '../../lib/crypto';
import { writeXlsx } from '../../lib/spreadsheet';
import type { DataLayer } from '../../repos';
import type { ActivityService } from '../sampletrack/activity-service';
import type { Actor } from '../sampletrack/actor';
import { calcOf, isPosted, ledgerKey, materialLabel, stockParts } from './common';
import type { OpeningStockBody } from './validation';

const rupees = (p: number) => Math.round(p) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const keyLabel = (key: string) => {
  const [m, product] = key.split('::') as [MaterialId, string | undefined];
  return `${materialLabel(m)}${product ? ` — ${product}` : ''}`;
};
const parseKey = (key: string): { material: MaterialId; species: string | null } => {
  const [m, s] = key.split('::') as [MaterialId, string | undefined];
  return { material: m, species: m === 'nilgiri' ? (s ?? 'Unspecified') : null };
};

type Use = ConsumptionEntry & Pick<ConsumptionEntryView, 'source'>;

/** One stretch of the ledger for a row: opening + purchases − returns − consumption, consumption valued at the average rate. */
function period(
  material: MaterialId,
  openQty: number,
  openPaise: number,
  parts: { qty: number; paise: number }[],
  rets: { material: MaterialId; qty: number; ratePaise: number }[],
  cons: { qty: number }[],
) {
  const purchQty = parts.reduce((s, p) => s + p.qty, 0);
  const purchPaise = parts.reduce((s, p) => s + p.paise, 0);
  const returnQty = rets.reduce((s, r) => s + r.qty, 0);
  const returnPaise = rets.reduce((s, r) => s + amountFor(r.material, r.qty, r.ratePaise), 0);
  const preQty = openQty + purchQty - returnQty;
  const prePaise = openPaise + purchPaise - returnPaise;
  const rateUnits = MATERIAL_BY_ID[material].rateBasis === 'ton' ? preQty / 1000 : preQty;
  const avgRatePaise = rateUnits > 0 ? Math.round(prePaise / rateUnits) : null;
  const consumeQty = cons.reduce((s, c) => s + c.qty, 0);
  const consumePaise = avgRatePaise ? amountFor(material, consumeQty, avgRatePaise) : 0;
  return { purchQty, purchPaise, returnQty, returnPaise, consumeQty, consumePaise, avgRatePaise, closingQty: preQty - consumeQty, closingPaise: prePaise - consumePaise };
}

export class InventoryService {
  constructor(
    private readonly data: DataLayer,
    private readonly activity: ActivityService,
    private readonly clock: Clock,
  ) {}

  /** FY of the earliest entry or opening record; nothing is carried forward from before it. */
  private async firstFy(): Promise<string | null> {
    const first = (await this.data.repos.purchaseEntries.list({ sort: 'date', pageSize: 1 })).rows[0];
    return first ? fyOf(first.date) : null;
  }

  /** Ledger keys: one per material, and for Nilgiri one per product used in this FY's data (in name order). */
  private keys(used: string[]): string[] {
    const out: string[] = [];
    for (const m of MATERIALS) {
      if (m.id !== 'nilgiri') out.push(m.id);
      else out.push(...[...new Set(used.filter((k) => k.startsWith('nilgiri::')))].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
    }
    return out;
  }

  async opening(fy: string, depth = 0): Promise<OpeningStockView> {
    const saved = await this.data.repos.openingStock.get(fy);
    if (saved) {
      const people = saved.approvedBy ? await this.data.repos.users.getByIds([saved.approvedBy]) : [];
      const items = saved.items.map((i) => ({ ...i, valuePaise: amountFor(i.material, i.qty, i.ratePaise) }));
      return {
        fy,
        asOnDate: saved.asOnDate,
        source: 'saved',
        status: saved.status,
        approvedByName: people[0]?.name ?? null,
        approvedAt: saved.approvedAt,
        items,
        totalPaise: items.reduce((s, i) => s + i.valuePaise, 0),
      };
    }
    const blank: OpeningStockView = { fy, asOnDate: fyEnd(prevFy(fy)), source: 'blank', status: null, approvedByName: null, approvedAt: null, items: [], totalPaise: 0 };
    const first = await this.firstFy();
    if (!first || fyStart(prevFy(fy)) < fyStart(first) || depth > 20) return blank;
    // Legacy ensureOSRecord: last FY's closing becomes this FY's opening until someone saves one.
    const prev = await this.ledger(prevFy(fy), depth + 1);
    const items = prev.rows
      .filter((r) => r.closingQty > 0)
      .map((r) => ({
        material: r.material,
        species: r.species,
        qty: r.closingQty,
        ratePaise: r.avgRatePaise ?? 0,
        remarks: `Carried from FY ${prevFy(fy)} closing`,
        valuePaise: r.closingPaise,
      }));
    return { ...blank, source: items.length ? 'carried' : 'blank', items, totalPaise: items.reduce((s, i) => s + i.valuePaise, 0) };
  }

  /**
   * Purchase lots used by chipping (wood) and resin reports between two dates, one line per report and ledger row.
   * Every live report counts, as in the lots Production offers. A lot holding several wood products is shared
   * between them by weight. A lot whose entry is deleted or a draft isn't in stock, so its use isn't counted either.
   */
  private async productionUse(from: string, to: string): Promise<Use[]> {
    const { prodChipping, prodResin, purchaseEntries } = this.data.repos;
    const [chips, resins] = await Promise.all([prodChipping.listAll(), prodResin.listAll()]);
    const docs = [...chips.map((d) => ({ d, kind: 'chipping' as const, lots: d.lots })), ...resins.map((d) => ({ d, kind: 'resin' as const, lots: [d.lot] }))].filter(({ d }) => d.date >= from && d.date <= to);
    if (!docs.length) return [];
    const entries = new Map((await purchaseEntries.listBetween('0000-01-01', '9999-12-31')).filter(isPosted).map((e) => [e.id, e]));
    return docs.flatMap(({ d, kind, lots }) => {
      const byKey = new Map<string, { qty: number; lotNos: Set<string> }>();
      for (const l of lots) {
        const e = entries.get(l.purchaseEntryId);
        if (!e) continue;
        const parts = stockParts(e);
        const total = parts.reduce((s, p) => s + p.qty, 0);
        for (const p of parts) {
          const cur = byKey.get(p.key) ?? { qty: 0, lotNos: new Set<string>() };
          cur.qty += total > 0 ? (l.qty * p.qty) / total : l.qty / parts.length;
          cur.lotNos.add(l.lotNo);
          byKey.set(p.key, cur);
        }
      }
      return [...byKey].filter(([, u]) => u.qty > 0).map(([key, u]): Use => ({
        id: `${d.id}|${key}`,
        date: d.date,
        key,
        qty: u.qty,
        remarks: `Lot ${[...u.lotNos].join(', ')}`,
        createdBy: d.createdBy,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        deletedAt: null,
        source: { kind, docNo: d.docNo },
      }));
    });
  }

  /**
   * The ledger From–To (default: the whole FY). Opening is the stock on the From date: the FY's opening stock plus
   * everything that moved from the FY's start to the day before.
   */
  private async ledger(fy: string, depth = 0, range?: { from: string; to: string }): Promise<{ rows: LedgerRow[]; opening: OpeningStockView; consumption: Use[] }> {
    const fyFrom = fyStart(fy);
    const from = range?.from ?? fyFrom;
    const to = range?.to ?? fyEnd(fy);
    const [opening, entries, returns, recorded, produced] = await Promise.all([
      this.opening(fy, depth),
      this.data.repos.purchaseEntries.listBetween(fyFrom, to),
      this.data.repos.purchaseReturns.listBetween(fyFrom, to),
      this.data.repos.consumption.listBetween(fyFrom, to),
      this.productionUse(fyFrom, to),
    ]);
    const consumption = [...recorded.map((c): Use => ({ ...c, source: null })), ...produced].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
    const parts = entries.filter(isPosted).flatMap((e) => stockParts(e).map((p) => ({ ...p, entryId: e.id, date: e.date })));
    const used = [...parts.map((p) => p.key), ...returns.map((r) => ledgerKey(r.material, r.species)), ...opening.items.map((i) => ledgerKey(i.material, i.species)), ...consumption.map((c) => c.key)];
    const before = <T extends { date: string }>(xs: T[]) => xs.filter((x) => x.date < from);
    const within = <T extends { date: string }>(xs: T[]) => xs.filter((x) => x.date >= from);
    const rows = this.keys(used).map((key): LedgerRow => {
      const { material, species } = parseKey(key);
      const open = opening.items.filter((i) => ledgerKey(i.material, i.species) === key);
      const mine = parts.filter((p) => p.key === key);
      const rets = returns.filter((r) => ledgerKey(r.material, r.species) === key);
      const cons = consumption.filter((c) => c.key === key);
      const pre = period(material, open.reduce((s, i) => s + i.qty, 0), open.reduce((s, i) => s + i.valuePaise, 0), before(mine), before(rets), before(cons));
      const cur = period(material, pre.closingQty, pre.closingPaise, within(mine), within(rets), within(cons));
      return {
        key,
        material,
        species,
        openQty: round3(pre.closingQty),
        openPaise: pre.closingPaise,
        purchQty: round3(cur.purchQty),
        purchPaise: cur.purchPaise,
        returnQty: round3(cur.returnQty),
        returnPaise: cur.returnPaise,
        consumeQty: round3(cur.consumeQty),
        consumePaise: cur.consumePaise,
        closingQty: round3(cur.closingQty),
        closingPaise: cur.closingPaise,
        avgRatePaise: cur.avgRatePaise,
        entries: new Set(within(mine).map((p) => p.entryId)).size,
      };
    });
    return { rows, opening, consumption: within(consumption) };
  }

  /**
   * Closing stock age per material, FIFO: what is left is the newest receipts, so walk receipts
   * newest first until the closing quantity is covered. Anything beyond the FY's receipts is opening stock.
   */
  private async ageing(fy: string, to: string, rows: LedgerRow[]): Promise<InventoryView['ageing']> {
    const from = fyStart(fy);
    const today = businessToday(this.clock);
    const asOf = today < to ? today : to;
    const entries = (await this.data.repos.purchaseEntries.listBetween(from, asOf)).filter(isPosted).reverse();
    return MATERIALS.map((m) => {
      let left = rows.filter((r) => r.material === m.id).reduce((s, r) => s + Math.max(0, r.closingQty), 0);
      const buckets: AgeBucket[] = ['0–30 days', '31–60 days', '61–90 days', '90+ days', 'Opening stock'].map((label) => ({ label, qty: 0, paise: 0 }));
      for (const e of entries) {
        if (left <= 0) break;
        if (e.material !== m.id || e.splQty <= 0) continue;
        const take = Math.min(left, e.splQty);
        const age = days(e.date, asOf);
        const b = buckets[age <= 30 ? 0 : age <= 60 ? 1 : age <= 90 ? 2 : 3]!;
        b.qty += take;
        b.paise += Math.round((calcOf(e).spl.basic * take) / e.splQty);
        left -= take;
      }
      if (left > 0) {
        const rate = rows.find((r) => r.material === m.id && r.avgRatePaise)?.avgRatePaise ?? 0;
        buckets[4]!.qty += left;
        buckets[4]!.paise += amountFor(m.id, left, rate);
      }
      return { material: m.id, buckets: buckets.map((b) => ({ ...b, qty: round3(b.qty) })) };
    });
  }

  /** From and To default to the FY's first and last day; both must fall in the FY. */
  private range(fy: string, from?: string, to?: string) {
    const r = { from: from ?? fyStart(fy), to: to ?? fyEnd(fy) };
    const issues: { path: string; message: string }[] = [];
    if (r.from < fyStart(fy) || r.from > fyEnd(fy)) issues.push({ path: 'from', message: `From date must be in FY ${fy}` });
    if (r.to < fyStart(fy) || r.to > fyEnd(fy)) issues.push({ path: 'to', message: `To date must be in FY ${fy}` });
    if (!issues.length && r.from > r.to) issues.push({ path: 'to', message: 'To date is before the From date' });
    if (issues.length) throw validationFailed('Invalid input', issues);
    return r;
  }

  async view(fy: string, from?: string, to?: string): Promise<InventoryView> {
    const range = this.range(fy, from, to);
    const { rows, opening, consumption } = await this.ledger(fy, 0, range);
    const people = await this.data.repos.users.getByIds([...new Set(consumption.map((c) => c.createdBy).filter((x): x is string => !!x))]);
    const views: ConsumptionEntryView[] = consumption
      .map((c) => ({ ...c, qty: round3(c.qty), ...parseKey(c.key), createdByName: people.find((u) => u.id === c.createdBy)?.name ?? null }))
      .reverse();
    return { fy, ...range, opening, rows, ageing: await this.ageing(fy, range.to, rows), consumption: views };
  }

  /** Total closing value for the dashboard. */
  async closingPaise(fy: string): Promise<number> {
    return (await this.ledger(fy)).rows.reduce((s, r) => s + r.closingPaise, 0);
  }

  async saveOpening(actor: Actor, fy: string, input: OpeningStockBody): Promise<OpeningStockView> {
    const items: OpeningItem[] = [];
    const seen = new Set<string>();
    for (const i of input.items) {
      if (i.material !== 'nilgiri' && i.species) throw validationFailed('Invalid input', [{ path: 'items', message: 'Only wood lines name a product' }]);
      const key = ledgerKey(i.material, i.species ?? null);
      if (seen.has(key)) throw validationFailed('Invalid input', [{ path: 'items', message: `${materialLabel(i.material)}${i.species ? ` (${i.species})` : ''} is listed twice` }]);
      seen.add(key);
      if (i.qty > 0 || i.ratePaise > 0) items.push({ material: i.material, species: i.material === 'nilgiri' ? (i.species ?? 'Unspecified') : null, qty: i.qty, ratePaise: i.ratePaise, remarks: i.remarks ?? null });
    }
    await this.data.uow.run(async (tx) => {
      const prev = await tx.openingStock.get(fy);
      if (prev?.status === 'approved') throw conflict('opening_locked', `Opening stock for FY ${fy} is approved and locked. Unlock it first.`);
      const at = isoNow(this.clock);
      await tx.openingStock.put({
        fy,
        asOnDate: input.asOnDate,
        items,
        status: input.mode === 'submit' ? 'pending' : 'draft',
        approvedBy: null,
        approvedAt: null,
        createdBy: actor.id,
        createdAt: at,
        updatedAt: at,
      });
      await this.activity.record(tx, actor, {
        action: prev ? 'Edit' : 'Create',
        entityType: 'purchase_opening',
        entityId: fy,
        details: `${input.mode === 'submit' ? 'Saved opening stock for approval' : 'Saved opening stock draft'}, FY ${fy} (${items.length} lines)`,
      });
    });
    return this.opening(fy);
  }

  /** approve: pending → approved (locked). unlock: approved → draft, so it can be corrected and re-approved. */
  async setOpeningApproval(actor: Actor, fy: string, action: 'approve' | 'unlock'): Promise<OpeningStockView> {
    await this.data.uow.run(async (tx) => {
      const os = await tx.openingStock.get(fy);
      if (!os) throw conflict('opening_missing', `No opening stock saved for FY ${fy}`);
      const at = isoNow(this.clock);
      if (action === 'approve') {
        if (os.status !== 'pending') throw conflict('not_submitted', os.status === 'approved' ? 'Already approved' : 'Submit the opening stock for approval first');
        await tx.openingStock.put({ ...os, status: 'approved', approvedBy: actor.id, approvedAt: at, updatedAt: at });
      } else {
        if (os.status !== 'approved') throw conflict('not_locked', 'Opening stock is not locked');
        await tx.openingStock.put({ ...os, status: 'draft', approvedBy: null, approvedAt: null, updatedAt: at });
      }
      await this.activity.record(tx, actor, {
        action: action === 'approve' ? 'Approve' : 'StatusChange',
        entityType: 'purchase_opening',
        entityId: fy,
        details: action === 'approve' ? `Approved opening stock for FY ${fy}` : `Unlocked opening stock for FY ${fy}`,
      });
    });
    return this.opening(fy);
  }

  /** Records material consumed on a day that no Production report covers, against a ledger row. */
  async addConsumption(actor: Actor, input: ConsumptionInput): Promise<ConsumptionEntry> {
    const material = input.key.split('::')[0] as MaterialId;
    if (!MATERIAL_BY_ID[material] || (material === 'nilgiri') !== input.key.includes('::') || input.key.endsWith('::')) {
      throw validationFailed('Invalid input', [{ path: 'key', message: 'Pick a material (for wood, its product)' }]);
    }
    const at = isoNow(this.clock);
    return this.data.uow.run(async (tx) => {
      const row = await tx.consumption.create({ id: newId(), date: input.date, key: input.key, qty: input.qty, remarks: input.remarks ?? null, createdBy: actor.id, createdAt: at, updatedAt: at });
      await this.activity.record(tx, actor, {
        action: 'Create',
        entityType: 'purchase_consumption',
        entityId: row.id,
        details: `Recorded consumption of ${keyLabel(row.key)} on ${row.date}: ${row.qty} ${MATERIAL_BY_ID[material].unit}`,
      });
      return row;
    });
  }

  async deleteConsumption(actor: Actor, id: string): Promise<void> {
    await this.data.uow.run(async (tx) => {
      const row = await tx.consumption.getById(id);
      if (!row) throw notFound('Consumption entry');
      await tx.consumption.softDelete(id, isoNow(this.clock));
      await this.activity.record(tx, actor, {
        action: 'Delete',
        entityType: 'purchase_consumption',
        entityId: id,
        details: `Deleted consumption of ${keyLabel(row.key)} on ${row.date}: ${row.qty}`,
      });
    });
  }

  async exportXlsx(actor: Actor, fy: string, from?: string, to?: string): Promise<Uint8Array> {
    const v = await this.view(fy, from, to);
    type Item = OpeningStockView['items'][number];
    const label = (m: MaterialId, s: string | null) => `${materialLabel(m)}${s ? ` — ${s}` : ''}`;
    const bytes = writeXlsx([
      {
        name: 'Opening Stock',
        rows: v.opening.items,
        columns: [
          { header: 'Material', value: (i: Item) => label(i.material, i.species) },
          { header: 'Unit', value: (i: Item) => MATERIAL_BY_ID[i.material].unit },
          { header: 'Qty', value: (i: Item) => i.qty },
          { header: 'Rate (₹)', value: (i: Item) => rupees(i.ratePaise) },
          { header: 'Value (₹)', value: (i: Item) => rupees(i.valuePaise) },
          { header: 'Remarks', value: (i: Item) => i.remarks },
          { header: 'As-on Date', value: () => v.opening.asOnDate },
          { header: 'Status', value: () => v.opening.status ?? v.opening.source },
        ],
      },
      {
        name: 'Stock Ledger',
        rows: v.rows,
        columns: [
          { header: 'Material', value: (r: LedgerRow) => label(r.material, r.species) },
          { header: 'Unit', value: (r: LedgerRow) => MATERIAL_BY_ID[r.material].unit },
          { header: 'Opening Qty', value: (r: LedgerRow) => r.openQty },
          { header: 'Opening (₹)', value: (r: LedgerRow) => rupees(r.openPaise) },
          { header: 'Purchased Qty', value: (r: LedgerRow) => r.purchQty },
          { header: 'Purchased (₹)', value: (r: LedgerRow) => rupees(r.purchPaise) },
          { header: 'Returns Qty', value: (r: LedgerRow) => r.returnQty },
          { header: 'Returns (₹)', value: (r: LedgerRow) => rupees(r.returnPaise) },
          { header: 'Consumption Qty', value: (r: LedgerRow) => r.consumeQty },
          { header: 'Consumption (₹)', value: (r: LedgerRow) => rupees(r.consumePaise) },
          { header: 'Closing Qty', value: (r: LedgerRow) => r.closingQty },
          { header: 'Closing (₹)', value: (r: LedgerRow) => rupees(r.closingPaise) },
          { header: 'Avg Rate (₹)', value: (r: LedgerRow) => (r.avgRatePaise === null ? null : rupees(r.avgRatePaise)) },
        ],
      },
    ]);
    await this.data.uow.run((tx) => this.activity.record(tx, actor, { action: 'Export', entityType: 'purchase_inventory', details: `Exported stock ledger ${v.from} to ${v.to}` }));
    return bytes;
  }
}
