// Runs the API tests on PostgreSQL instead of memory: TEST_BACKEND=postgres with TEST_DATABASE_URL pointing at a
// local server (its database name must contain "test"). Each Vitest worker gets its own database
// (<name>_w<worker>), migrated on first use; every makeTestApp() empties it and loads the same fixture data the
// memory backend starts from.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DataLayer, Repos } from '../src/repos';
import type { MemoryData } from '../src/repos/memory';
import { createPgDataLayer, createSql, type Sql } from '../src/repos/pg';
import { currentTx } from '../src/repos/pg/db';

export const usePostgres = process.env.TEST_BACKEND === 'postgres';
const MIGRATIONS = resolve(fileURLToPath(import.meta.url), '../../../db/migrations');

let workerSql: Promise<Sql> | null = null;
let tables: string[] | null = null;

/** This worker's database: created and migrated the first time. */
function workerDb(): Promise<Sql> {
  workerSql ??= (async () => {
    const base = process.env.TEST_DATABASE_URL;
    if (!base) throw new Error('TEST_BACKEND=postgres needs TEST_DATABASE_URL');
    const url = new URL(base);
    if (!url.pathname.toLowerCase().includes('test')) throw new Error('TEST_DATABASE_URL must name a database containing "test"');
    const name = `${url.pathname.slice(1)}_w${process.env.VITEST_POOL_ID ?? '1'}`;
    const admin = createSql(Object.assign(new URL(base), { pathname: '/postgres' }).toString(), { max: 1 });
    if (!(await admin`SELECT 1 FROM pg_database WHERE datname = ${name}`).length) await admin.unsafe(`CREATE DATABASE "${name}"`);
    await admin.end();
    const sql = createSql(Object.assign(url, { pathname: `/${name}` }).toString(), { max: 4, idleTimeout: 5 });
    const [{ n }] = await sql<{ n: number }[]>`SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'schema_migrations'`;
    if (!n) {
      await sql`CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`;
      for (const f of readdirSync(MIGRATIONS).filter((x) => /^\d{4}_.+\.sql$/.test(x)).sort()) {
        await sql.begin(async (tx) => {
          await tx.unsafe(readFileSync(resolve(MIGRATIONS, f), 'utf8')).simple();
          await tx`INSERT INTO schema_migrations (name, checksum) VALUES (${f}, '')`;
        });
      }
    }
    return sql;
  })();
  return workerSql;
}

type Row = Record<string, unknown>;
type Loader = (r: Repos, rows: Row[], sql: Sql, data: Partial<MemoryData>) => Promise<void>;
const each = (fn: (r: Repos, row: Row) => Promise<unknown>): Loader => async (r, rows) => {
  for (const row of rows) await fn(r, row);
};
const create = (repo: keyof Repos): Loader => each((r, row) => (r[repo] as unknown as { create(x: Row): Promise<unknown> }).create(row));
const insert = (table: string): Loader => async (_r, rows, sql) => {
  if (rows.length) await sql`INSERT INTO ${sql(table)} ${sql(rows as Record<string, never>[])}`;
};

/** MemoryData table → how its rows go into PostgreSQL (through the repos where they have a write method). */
const LOADERS: [keyof MemoryData, Loader][] = [
  ['users', create('users')],
  ['states', insert('st_states')],
  ['cities', create('cities')],
  ['parties', create('parties')],
  ['couriers', create('couriers')],
  ['products', create('products')],
  ['requests', async (r, rows, _sql, data) => {
    const items = (data.requestItems ?? []) as unknown as Row[];
    for (const req of rows) await r.requests.create(req as never, items.filter((i) => i.requestId === req.id) as never);
  }],
  ['dispatches', create('dispatches')],
  ['dispatchHistory', each((r, row) => r.dispatches.appendHistory(row as never))],
  ['notifications', create('notifications')],
  ['notificationReads', insert('st_notification_reads')],
  ['sessions', each((r, row) => r.sessions.create(row as never))],
  ['activity', each((r, row) => r.activity.append(row as never))],
  ['counters', insert('st_counters')],
  ['settings', each((r, row) => r.settings.set(String(row.key), row.value, (row.createdBy as string) ?? null, String(row.updatedAt)))],
  ['rolePermissions', each((r, row) => r.rolePermissions.upsert(row as never))],
  ['vnCategories', create('vendorCategories')],
  ['vnProducts', create('vendorProducts')],
  ['vendors', create('vendors')],
  ['vnTnc', create('tnc')],
  ['puTypes', create('purchaseTypes')],
  ['puOrders', create('purchaseOrders')],
  ['puEntries', create('purchaseEntries')],
  ['puReturns', create('purchaseReturns')],
  ['puDocuments', create('purchaseDocuments')],
  ['puOpening', each((r, row) => r.openingStock.put(row as never))],
  ['puConsumption', each((r, row) => r.consumption.set(String(row.fy), String(row.key), Number(row.qty), (row.createdBy as string) ?? null, String(row.updatedAt)))],
  ['stoMrns', create('mrns')],
  ['stoGrns', create('grns')],
  ['skGroups', create('skuGroups')],
  ['skSlips', create('stockSlips')],
  ['skOpening', create('stockOpening')],
  ['skReclass', create('reclasses')],
  ['prHotpress', create('prodHotpress')],
  ['prCutting', create('prodCutting')],
  ['prChipping', create('prodChipping')],
  ['prWip', create('wipBatches')],
  ['prWipAdj', create('wipAdjustments')],
  ['prResin', create('prodResin')],
  ['prMatt', create('mattBatches')],
  ['prPlans', create('prodPlans')],
  ['prSummary', create('prodSummary')],
  ['prMdo', create('prodMdo')],
  ['slCustomers', create('salesCustomers')],
  ['slItems', create('salesItems')],
  ['slPrices', create('salesPrices')],
  ['slWeights', create('salesWeights')],
  ['slOrders', create('salesOrders')],
  ['slProformas', create('proformas')],
  ['slInvoices', create('salesInvoices')],
  ['slFgStock', create('fgStock')],
  ['slIntercompany', create('intercompany')],
  ...(['crmSalespersons', 'crmProducts', 'crmCampaigns', 'crmCustomers', 'crmLeads', 'crmOpportunities', 'crmFollowups', 'crmQuotations', 'crmWon', 'crmLost', 'crmTasks'] as const).map((k) => [k, create(k)] as [keyof MemoryData, Loader]),
  ...(['trVehicles', 'trTransporters', 'trInquiries', 'trRateCmps', 'trOrders'] as const).map((k) => [k, create(k)] as [keyof MemoryData, Loader]),
  ...(['mtAreas', 'mtAssignees', 'mtWorkOrders', 'elRates', 'elReadings', 'elBills', 'cpRecipients', 'complaints', 'dwDepartments', 'dwEmployees', 'dwPlans'] as const).map((k) => [k, create(k)] as [keyof MemoryData, Loader]),
];
const SKIPPED: (keyof MemoryData)[] = ['requestItems', 'upgrades'];

/** An emptied worker database holding `data` (the memory backend's starting point), as a data layer. */
export async function postgresDataLayer(data: Partial<MemoryData>): Promise<DataLayer> {
  const sql = await workerDb();
  tables ??= (await sql<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`).map((t) => t.tablename);
  await sql.unsafe(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`);
  const dl = createPgDataLayer(sql);
  const known = new Set([...LOADERS.map(([k]) => k), ...SKIPPED]);
  const unknown = Object.keys(data).filter((k) => !known.has(k as keyof MemoryData) && (data as Record<string, unknown[]>)[k]?.length);
  if (unknown.length) throw new Error(`pg-backend: no loader for ${unknown.join(', ')}`);
  // Fixtures (unlike real data) may point both ways or at rows they don't include: foreign keys are checked by
  // the tests afterwards, not while loading.
  await sql.begin((tx) =>
    currentTx.run(tx as unknown as Sql, async () => {
      await tx`SET LOCAL session_replication_role = replica`;
      for (const [key, load] of LOADERS) {
        const rows = (data[key] ?? []) as unknown as Row[];
        if (rows.length) await load(dl.repos, rows, tx as unknown as Sql, data);
      }
    }),
  );
  return dl;
}
