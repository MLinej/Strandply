import { sampleSizeOf } from '../contracts/sampletrack';
import { businessDateOf } from '../lib/dates';
// One-time upgrades for memory-backend data saved before a feature existed (the dev.json snapshot).
// Each one mirrors what a numbered migration does to an existing D1 database, and runs once:
// its name is recorded in the `upgrades` table. A fresh seed lists every upgrade as applied.
import { ACTION_KEYS, PAGE_KEYS, type PermissionSet } from '../domain/access';
import type { MemoryData } from '../repos/memory';
import { setUpPartyMaster, setUpSalesParties } from './party-master';
import { REF_CITY_PINCODES } from './reference';

export interface Upgrade {
  name: string;
  /** Mutates `data` in place. `seed` supplies any rows the upgrade adds. */
  apply(data: Partial<MemoryData>, seed: MemoryData): void;
}

const VENDOR_PAGES = ['vendors', 'vendor_reports', 'vendor_masters', 'vendor_settings'] as const;

export const UPGRADES: Upgrade[] = [
  {
    // Same as db/sqlite-archive/0005_vendors.sql on an existing database.
    name: '0005_vendors',
    apply(data, seed) {
      // Admin gets the whole Vendors module; Management can view vendors and reports (the new defaults).
      for (const row of data.rolePermissions ?? []) {
        const p = row.permissions as PermissionSet;
        const add = (pages: readonly string[], actions: readonly string[] = []) => {
          p.pages = PAGE_KEYS.filter((k) => p.pages.includes(k) || pages.includes(k));
          p.actions = ACTION_KEYS.filter((k) => p.actions.includes(k) || actions.includes(k));
        };
        if (row.role === 'superadmin' || row.role === 'admin') add(VENDOR_PAGES, ['vendor_approve']);
        if (row.role === 'management') add(['vendors', 'vendor_reports']);
      }
      // Cities gain pincodes, and Valsad joins the built-in list.
      const cities = data.cities ?? [];
      for (const c of cities) c.pincodes ??= REF_CITY_PINCODES[c.id] ?? [];
      const valsad = seed.cities.find((c) => c.id === 'city-valsad');
      if (valsad && !cities.some((c) => c.id === valsad.id)) cities.push(structuredClone(valsad));
      data.cities = cities;
      // New settings keys and the product-code counter; the new tables come from the seed.
      const keys = new Set((data.settings ?? []).map((s) => s.key));
      data.settings = [...(data.settings ?? []), ...seed.settings.filter((s) => !keys.has(s.key))];
      const counters = new Set((data.counters ?? []).map((c) => c.name));
      data.counters = [...(data.counters ?? []), ...seed.counters.filter((c) => !counters.has(c.name))];
    },
  },
];

/** Appends page and action keys to roles' saved permissions (keeps any custom changes). */
function grant(data: Partial<MemoryData>, roles: string[], pages: readonly string[], actions: readonly string[] = []) {
  for (const row of data.rolePermissions ?? []) {
    if (!roles.includes(row.role)) continue;
    const p = row.permissions as PermissionSet;
    p.pages = PAGE_KEYS.filter((k) => p.pages.includes(k) || pages.includes(k));
    p.actions = ACTION_KEYS.filter((k) => p.actions.includes(k) || actions.includes(k));
  }
}

const PURCHASE_PAGES = ['purchase_dashboard', 'purchase_entries', 'purchase_orders', 'purchase_notes', 'purchase_inventory'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0006_purchase.sql on an existing database. The new tables come from the seed.
  name: '0006_purchase',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], PURCHASE_PAGES, ['purchase_approve']);
    grant(data, ['management'], ['purchase_dashboard', 'purchase_inventory']);
    // PO clauses join the shared T&C master.
    const have = new Set((data.vnTnc ?? []).map((t) => t.id));
    if (data.vnTnc) data.vnTnc.push(...seed.vnTnc.filter((t) => t.id.startsWith('tnc-po-') && !have.has(t.id)));
    // A snapshot written by a half-built version can hold these tables empty; nothing real lives in
    // them before this upgrade, so take the seed's (type masters, plus the demo register in dev).
    for (const t of ['puTypes', 'puEntries', 'puOrders'] as const) if (!data[t]?.length) (data as Record<string, unknown>)[t] = structuredClone(seed[t]);
  },
});

const STORES_PAGES = ['stores_dashboard', 'stores_gate', 'stores_grn', 'stores_accounting', 'stores_reports', 'stores_settings'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0007_stores.sql on an existing database. The new tables come from the seed.
  name: '0007_stores',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], STORES_PAGES, ['stores_review', 'stores_approve', 'stores_account']);
    grant(data, ['management'], ['stores_dashboard', 'stores_reports']);
    const keys = new Set((data.settings ?? []).map((s) => s.key));
    if (data.settings) data.settings.push(...seed.settings.filter((s) => s.key.startsWith('stores.') && !keys.has(s.key)));
  },
});

const STOCK_PAGES = ['stock_dashboard', 'stock_slips', 'stock_ledger', 'stock_reclass', 'stock_masters'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0008_stock.sql on an existing database. The new tables come from the seed.
  name: '0008_stock',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], STOCK_PAGES);
    grant(data, ['management'], ['stock_dashboard', 'stock_ledger']);
    // The item master is reference data: take the seed's if the snapshot has none.
    if (!data.skGroups?.length) data.skGroups = structuredClone(seed.skGroups);
  },
});

const PRODUCTION_PAGES = ['production_dashboard', 'production_planning', 'production_press', 'production_matt', 'production_materials', 'production_settings'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0009_production.sql on an existing database. The new tables come from the seed.
  name: '0009_production',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], PRODUCTION_PAGES, ['production_review', 'production_approve']);
    grant(data, ['management'], ['production_dashboard']);
    const keys = new Set((data.settings ?? []).map((s) => s.key));
    if (data.settings) data.settings.push(...seed.settings.filter((s) => s.key.startsWith('production.') && !keys.has(s.key)));
  },
});

const SALES_PAGES = ['sales_dashboard', 'sales_masters', 'sales_proforma', 'sales_orders', 'sales_invoices', 'sales_dispatch', 'sales_reports', 'sales_settings'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0010_sales.sql on an existing database. The new tables come from the seed.
  name: '0010_sales',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], SALES_PAGES, ['sales_approve']);
    grant(data, ['management'], ['sales_dashboard', 'sales_reports']);
    const keys = new Set((data.settings ?? []).map((s) => s.key));
    if (data.settings) data.settings.push(...seed.settings.filter((s) => s.key.startsWith('sales.') && !keys.has(s.key)));
    // The item master is reference data, and in dev the demo register comes with it: take the seed's when empty.
    for (const t of ['slItems', 'slCustomers', 'slOrders', 'slInvoices', 'slIntercompany'] as const) if (!data[t]?.length) (data as Record<string, unknown>)[t] = structuredClone(seed[t]);
    const counters = new Set((data.counters ?? []).map((c) => c.name));
    if (data.counters) data.counters.push(...seed.counters.filter((c) => c.name.startsWith('SL-') && !counters.has(c.name)));
  },
});

const CRM_PAGES = ['crm_dashboard', 'crm_leads', 'crm_followups', 'crm_customers', 'crm_pipeline', 'crm_masters', 'crm_reports'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0011_crm.sql on an existing database. The new tables come from the seed.
  name: '0011_crm',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], CRM_PAGES);
    grant(data, ['marketing'], ['crm_dashboard', 'crm_leads', 'crm_followups', 'crm_customers', 'crm_pipeline']);
    grant(data, ['management'], ['crm_dashboard', 'crm_reports']);
    const keys = new Set((data.settings ?? []).map((s) => s.key));
    if (data.settings) data.settings.push(...seed.settings.filter((s) => s.key.startsWith('crm.') && !keys.has(s.key)));
    // Products and salespersons are reference data, and in dev the demo records come with them.
    for (const t of ['crmProducts', 'crmSalespersons', 'crmLeads', 'crmCustomers', 'crmFollowups', 'crmOpportunities', 'crmQuotations', 'crmWon', 'crmLost', 'crmTasks', 'crmCampaigns'] as const)
      if (!data[t]?.length) (data as Record<string, unknown>)[t] = structuredClone(seed[t]);
    const counters = new Set((data.counters ?? []).map((c) => c.name));
    if (data.counters) data.counters.push(...seed.counters.filter((c) => c.name.startsWith('CRM-') && !counters.has(c.name)));
  },
});

const TRANSPORT_PAGES = ['transport_dashboard', 'transport_freight', 'transport_masters', 'transport_reports'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0012_transport.sql on an existing database. The new tables come from the seed.
  name: '0012_transport',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], TRANSPORT_PAGES, ['transport_approve']);
    grant(data, ['dispatch'], ['transport_dashboard', 'transport_freight']);
    grant(data, ['management'], ['transport_dashboard', 'transport_reports']);
    // Vehicle types are reference data, and in dev the demo transporters come with them.
    for (const t of ['trVehicles', 'trTransporters'] as const) if (!data[t]?.length) (data as Record<string, unknown>)[t] = structuredClone(seed[t]);
    const counters = new Set((data.counters ?? []).map((c) => c.name));
    if (data.counters) data.counters.push(...seed.counters.filter((c) => c.name.startsWith('TR-') && !counters.has(c.name)));
  },
});

const MAINTENANCE_PAGES = ['maintenance_dashboard', 'maintenance_orders', 'maintenance_masters', 'maintenance_reports'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0013_maintenance.sql on an existing database. The new tables come from the seed.
  name: '0013_maintenance',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], MAINTENANCE_PAGES);
    grant(data, ['management'], ['maintenance_dashboard', 'maintenance_reports']);
    // Areas are reference data, and in dev the demo work orders come with them.
    for (const t of ['mtAreas', 'mtWorkOrders'] as const) if (!data[t]?.length) (data as Record<string, unknown>)[t] = structuredClone(seed[t]);
    const counters = new Set((data.counters ?? []).map((c) => c.name));
    if (data.counters) data.counters.push(...seed.counters.filter((c) => c.name.startsWith('MT-') && !counters.has(c.name)));
  },
});

const ELECTRICITY_PAGES = ['electricity_dashboard', 'electricity_readings', 'electricity_reports', 'electricity_bills', 'electricity_settings'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0014_electricity.sql on an existing database. The new tables come from the seed.
  name: '0014_electricity',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], ELECTRICITY_PAGES);
    grant(data, ['management'], ['electricity_dashboard', 'electricity_reports', 'electricity_bills']);
    const keys = new Set((data.settings ?? []).map((s) => s.key));
    if (data.settings) data.settings.push(...seed.settings.filter((s) => s.key.startsWith('electricity.') && !keys.has(s.key)));
    // The rate histories start from the legacy defaults, and in dev the demo readings and bills come with them.
    for (const t of ['elRates', 'elReadings', 'elBills'] as const) if (!data[t]?.length) (data as Record<string, unknown>)[t] = structuredClone(seed[t]);
  },
});

const COMPLAINTS_PAGES = ['complaints_dashboard', 'complaints_register', 'complaints_reports', 'complaints_masters'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0015_complaints.sql on an existing database. The new tables come from the seed.
  name: '0015_complaints',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], COMPLAINTS_PAGES);
    grant(data, ['marketing'], ['complaints_dashboard', 'complaints_register']);
    grant(data, ['management'], ['complaints_dashboard', 'complaints_register', 'complaints_reports']);
    // Recipients are reference data, and in dev the demo complaints come with them.
    for (const t of ['cpRecipients', 'complaints'] as const) if (!data[t]?.length) (data as Record<string, unknown>)[t] = structuredClone(seed[t]);
    const counters = new Set((data.counters ?? []).map((c) => c.name));
    if (data.counters) data.counters.push(...seed.counters.filter((c) => c.name.startsWith('CP-') && !counters.has(c.name)));
  },
});

const DWPAS_PAGES = ['dwpas_dashboard', 'dwpas_plans', 'dwpas_reports', 'dwpas_masters'] as const;

UPGRADES.push({
  // Same as db/sqlite-archive/0016_dwpas.sql on an existing database. The new tables come from the seed.
  name: '0016_dwpas',
  apply(data, seed) {
    grant(data, ['superadmin', 'admin'], DWPAS_PAGES, ['dwpas_approve']);
    grant(data, ['management'], ['dwpas_dashboard', 'dwpas_plans', 'dwpas_reports']);
    // Departments and employees are the legacy defaults, and in dev the demo plans come with them.
    for (const t of ['dwDepartments', 'dwEmployees', 'dwPlans'] as const) if (!data[t]?.length) (data as Record<string, unknown>)[t] = structuredClone(seed[t]);
  },
});

UPGRADES.push({
  // Same as db/sqlite-archive/0017_hub.sql on an existing database: only role permissions.
  name: '0017_hub',
  apply(data) {
    grant(data, ['superadmin', 'admin'], ['hub_dashboard', 'hub_modules', 'hub_periodic', 'hub_sources']);
    grant(data, ['management'], ['hub_dashboard', 'hub_modules', 'hub_periodic']);
  },
});

UPGRADES.push({
  // Same as db/sqlite-archive/0018_change_requests.sql on an existing database.
  name: '0018_change_requests',
  apply(data) {
    for (const v of data.vendors ?? []) {
      v.branch ??= null;
      v.documents ??= [];
    }
    // Entries saved before invoice lines: one item, notes as before.
    for (const e of data.puEntries ?? []) {
      e.lines ??= [];
      e.raiseNotes ??= true;
    }
    // Gate and receiving lines saved before products were picked keep their material.
    for (const m of data.stoMrns ?? []) {
      for (const k of ['challanDate', 'poNo', 'timeOut', 'transporter', 'lrNo', 'ewayBill'] as const) m[k] ??= null;
      for (const it of m.items) {
        it.itemId ??= null;
        it.itemName ??= null;
        it.challanQty ??= null;
        it.condition ??= null;
      }
    }
    for (const g of data.stoGrns ?? []) {
      g.location ??= null;
      for (const it of g.items) {
        it.itemId ??= null;
        it.itemName ??= null;
        it.rejectedQty ??= 0;
      }
    }
    // Work orders gain photos; the new "Assigned to" master starts with everyone already on a work order.
    for (const w of data.mtWorkOrders ?? []) {
      w.photos ??= [];
      w.equipment ??= null;
      w.station ??= null;
    }
    if (!data.mtAssignees?.length) {
      const at = new Date().toISOString();
      data.mtAssignees = [...new Set((data.mtWorkOrders ?? []).filter((w) => !w.deletedAt).map((w) => w.assignee))]
        .sort()
        .map((name, i) => ({ id: `mtp-${i + 1}`, name, active: true, createdBy: null, createdAt: at, updatedAt: at, deletedAt: null }));
    }
    // POs saved before lines: shown as one line of their material; GST at the old default.
    for (const p of data.puOrders ?? []) {
      p.lines ??= [];
      p.taxType ??= 'SG+CG';
      p.gstPct ??= 18;
      p.freightPaise ??= 0;
      p.paymentTerms ??= null;
      p.deliveryTerms ??= null;
      p.deliveryDate ??= null;
      p.quotationRef ??= null;
      p.reviewedBy ??= null;
      p.reviewedAt ??= null;
    }
  },
});

UPGRADES.push({
  // Same as db/sqlite-archive/0019_item_weight.sql on an existing database.
  name: '0019_item_weight',
  apply(data) {
    // Each item takes its latest weight-chart weight; the weight chart itself is no longer used.
    const latest = new Map<string, { effectiveDate: string; weightKg: number }>();
    for (const w of data.slWeights ?? []) {
      if (w.deletedAt) continue;
      const cur = latest.get(w.itemId);
      if (!cur || w.effectiveDate > cur.effectiveDate) latest.set(w.itemId, w);
    }
    for (const i of data.slItems ?? []) i.weightKg ??= latest.get(i.id)?.weightKg ?? 0;
  },
});

UPGRADES.push({
  // Same as db/migrations/0009_party_codes.sql: codes for existing parties (oldest first) and a second mobile.
  name: '0020_party_codes',
  apply(data, seed) {
    const parties = [...(data.parties ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    parties.forEach((p, i) => {
      p.code ??= `PTY-${String(i + 1).padStart(4, '0')}`;
      p.mobile2 ??= null;
    });
    const counters = data.counters ?? [];
    const pty = counters.find((c) => c.name === 'PTY');
    if (pty) pty.lastValue = Math.max(pty.lastValue, parties.length);
    else {
      const base = seed.counters.find((c) => c.name === 'REQ')!;
      counters.push({ ...base, name: 'PTY', lastValue: parties.length });
    }
    data.counters = counters;
  },
});

UPGRADES.push({
  // Same as db/migrations/0010_delivered_date.sql: a Delivered dispatch gets the India date it last became Delivered.
  name: '0021_delivered_date',
  apply(data) {
    const history = data.dispatchHistory ?? [];
    for (const d of data.dispatches ?? []) {
      if (d.status !== 'Delivered') {
        d.deliveredDate = null;
        continue;
      }
      if (d.deliveredDate) continue;
      const last = history.filter((h) => h.dispatchId === d.id && h.status === 'Delivered').map((h) => h.changedAt).sort().at(-1);
      d.deliveredDate = [businessDateOf(last ?? d.updatedAt), d.date].sort().at(-1)!;
    }
  },
});

UPGRADES.push({
  // Same as db/migrations/0011_sample_sizes.sql: sizes spelled another way take the dropdown list's spelling.
  name: '0022_sample_sizes',
  apply(data) {
    for (const p of data.products ?? []) if (p.size) p.size = sampleSizeOf(p.size);
    for (const i of data.requestItems ?? []) if (i.size) i.size = sampleSizeOf(i.size);
  },
});

UPGRADES.push({
  // Same as db/migrations/0013_dated_consumption.sql: each FY consumption total becomes one dated entry.
  name: '0023_dated_consumption',
  apply(data) {
    const old = (data.puConsumption ?? []) as unknown as { id?: string; fy?: string; key: string; qty: number; createdBy: string | null; createdAt: string; updatedAt: string; deletedAt: string | null }[];
    data.puConsumption = old
      .filter((r) => r.id || (r.fy && !r.deletedAt && r.qty > 0))
      .map((r) => {
        if (r.id) return r as never;
        const y = Number(r.fy!.slice(0, 4));
        const day = businessDateOf(r.updatedAt);
        const date = day < `${y}-04-01` ? `${y}-04-01` : day > `${y + 1}-03-31` ? `${y + 1}-03-31` : day;
        return { id: `cons-${r.fy}-${r.key}`, date, key: r.key, qty: r.qty, remarks: `Total for FY ${r.fy}, as entered before consumption was recorded by date`, createdBy: r.createdBy, createdAt: r.createdAt, updatedAt: r.updatedAt, deletedAt: null };
      });
  },
});

UPGRADES.push({
  // Same as db/migrations/0014_party_master.sql: one Party Master shared by Samples and CRM.
  name: '0024_party_master',
  apply(data) {
    setUpPartyMaster(data, new Date().toISOString());
    grant(data, ['superadmin', 'admin'], [], ['party_master']);
  },
});

UPGRADES.push({
  // Same as db/migrations/0015_sales_party_master.sql: Sales parties come from the Party Master.
  name: '0025_sales_party_master',
  apply(data) {
    setUpSalesParties(data, new Date().toISOString());
  },
});

UPGRADES.push({
  // Same as db/migrations/0016_view_levels.sql: everyone starts seeing the whole organisation, with their role's permissions.
  name: '0026_view_levels',
  apply(data) {
    data.users = (data.users ?? []).map((u) => ({ ...u, viewLevel: u.viewLevel ?? 'organisation', teamId: u.teamId ?? null, permissions: u.permissions ?? null }));
  },
});

/** Applies the upgrades `data` hasn't had yet. An old snapshot has no `upgrades` table, so all of them run. */
export function upgradeSnapshot(data: Partial<MemoryData>, seed: MemoryData, at: string): Partial<MemoryData> {
  const done = new Set((data.upgrades ?? []).map((u) => u.name));
  const applied = [...(data.upgrades ?? [])];
  for (const u of UPGRADES) {
    if (done.has(u.name)) continue;
    u.apply(data, seed);
    applied.push({ name: u.name, appliedAt: at });
  }
  return { ...data, upgrades: applied };
}
