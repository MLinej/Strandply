// The PostgreSQL data layer: every repo of every module. A repo added to `Repos` without a PostgreSQL version
// here answers with a clear "not connected to the database yet" error instead of failing silently.
import type { DataLayer, Repos, UnitOfWork } from '../index';
import type { Sql } from './client';
import { PgActivityRepo, PgCounterRepo, PgRolePermissionRepo, PgSessionRepo, PgSettingsRepo } from './core';
import { currentTx, notOnPostgresYet, type Db } from './db';
import { PgCityRepo, PgCourierRepo, PgPartyRepo, PgProductRepo, PgStateRepo, PgUsageRepo } from './masters';
import { PgMattBatchRepo, PgResinRepo, PgWipAdjustmentRepo, PgWipBatchRepo, pgChippingRepo, pgCuttingRepo, pgHotPressRepo, pgMdoRepo, pgPlanRepo, pgSummaryRepo } from './production';
import { PgCustomerRepo, PgIntercompanyRepo, PgSalesItemRepo, pgFgStockRepo, pgPriceRepo, pgProformaRepo, pgSalesInvoiceRepo, pgSalesOrderRepo, pgWeightRepo } from './sales';
import { complaintsRepos, dwpasRepos, electricityRepos, maintenanceRepos } from './operations';
import { crmRepos, transportRepos } from './records';
import { PgConsumptionRepo, PgOpeningStockRepo, PgPurchaseDocumentRepo, PgPurchaseEntryRepo, PgPurchaseOrderRepo, PgPurchaseReturnRepo, PgPurchaseTypeRepo } from './purchase';
import { PgReclassRepo, PgSkuGroupRepo, PgStockOpeningRepo, PgStockSlipRepo } from './stock';
import { PgGrnRepo, PgMrnRepo } from './stores';
import { PgTeamRepo } from './teams';
import { PgUserRepo } from './users';
import { PgTncRepo, PgVendorCategoryRepo, PgVendorProductRepo, PgVendorRepo } from './vendors';
import { PgDispatchRepo, PgNotificationRepo, PgRequestRepo } from './workflow';

export { createSql, type Sql } from './client';

export function createPgDataLayer(sql: Sql): DataLayer {
  // One set of repos. Inside uow.run every query (through `tx` or through `repos`) joins the open transaction,
  // so code that reads `repos` during a unit of work sees its own uncommitted writes, as with memory.
  const db: Db = () => currentTx.getStore() ?? sql;
  const implemented: Partial<Repos> = {
    users: new PgUserRepo(db),
    teams: new PgTeamRepo(db),
    sessions: new PgSessionRepo(db),
    rolePermissions: new PgRolePermissionRepo(db),
    activity: new PgActivityRepo(db),
    settings: new PgSettingsRepo(db),
    counters: new PgCounterRepo(db),
    // SampleTrack
    parties: new PgPartyRepo(db),
    couriers: new PgCourierRepo(db),
    products: new PgProductRepo(db),
    states: new PgStateRepo(db),
    cities: new PgCityRepo(db),
    usage: new PgUsageRepo(db),
    requests: new PgRequestRepo(db),
    notifications: new PgNotificationRepo(db),
    dispatches: new PgDispatchRepo(db),
    // Vendors
    vendorCategories: new PgVendorCategoryRepo(db),
    vendorProducts: new PgVendorProductRepo(db),
    vendors: new PgVendorRepo(db),
    tnc: new PgTncRepo(db),
    // Purchase
    purchaseTypes: new PgPurchaseTypeRepo(db),
    purchaseEntries: new PgPurchaseEntryRepo(db),
    purchaseOrders: new PgPurchaseOrderRepo(db),
    purchaseReturns: new PgPurchaseReturnRepo(db),
    openingStock: new PgOpeningStockRepo(db),
    consumption: new PgConsumptionRepo(db),
    purchaseDocuments: new PgPurchaseDocumentRepo(db),
    // Stores
    mrns: new PgMrnRepo(db),
    grns: new PgGrnRepo(db),
    // Stock
    skuGroups: new PgSkuGroupRepo(db),
    stockSlips: new PgStockSlipRepo(db),
    stockOpening: new PgStockOpeningRepo(db),
    reclasses: new PgReclassRepo(db),
    // Production
    prodPlans: pgPlanRepo(db),
    prodHotpress: pgHotPressRepo(db),
    prodChipping: pgChippingRepo(db),
    prodResin: new PgResinRepo(db),
    prodCutting: pgCuttingRepo(db),
    prodSummary: pgSummaryRepo(db),
    prodMdo: pgMdoRepo(db),
    mattBatches: new PgMattBatchRepo(db),
    wipBatches: new PgWipBatchRepo(db),
    wipAdjustments: new PgWipAdjustmentRepo(db),
    // Sales
    salesCustomers: new PgCustomerRepo(db),
    salesItems: new PgSalesItemRepo(db),
    salesPrices: pgPriceRepo(db),
    salesWeights: pgWeightRepo(db),
    proformas: pgProformaRepo(db),
    salesOrders: pgSalesOrderRepo(db),
    salesInvoices: pgSalesInvoiceRepo(db),
    fgStock: pgFgStockRepo(db),
    intercompany: new PgIntercompanyRepo(db),
    // CRM and Transport
    ...crmRepos(db),
    ...transportRepos(db),
    // Maintenance, Electricity, Complaints, DWPAS
    ...maintenanceRepos(db),
    ...electricityRepos(db),
    ...complaintsRepos(db),
    ...dwpasRepos(db),
  };
  const pending = new Map<string, unknown>();
  const repos = new Proxy(implemented, {
    get: (t, key) => {
      if (typeof key === 'symbol' || key in t) return t[key as keyof Repos];
      if (!pending.has(key)) pending.set(key, notOnPostgresYet(key));
      return pending.get(key);
    },
  }) as Repos;

  const uow: UnitOfWork = {
    // Everything in `fn` commits together or not at all. A nested run joins the outer transaction.
    async run<T>(fn: (tx: Repos) => Promise<T>): Promise<T> {
      if (currentTx.getStore()) return fn(repos);
      return (await sql.begin((tx) => currentTx.run(tx as unknown as Sql, () => fn(repos)))) as T;
    },
  };
  return { repos, uow };
}
