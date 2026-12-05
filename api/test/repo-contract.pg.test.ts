// The shared repo contract against PostgreSQL. Each test starts from an EMPTY database (every table truncated),
// so this only runs against a database whose name contains "test":
//   TEST_DATABASE_URL=postgres://postgres:localdev@127.0.0.1:54329/strandply_test npx vitest run test/repo-contract.pg.test.ts
// See db/README.md for creating it. Skipped when TEST_DATABASE_URL is not set.
import { afterAll, vi } from 'vitest';
import { createPgDataLayer, createSql } from '../src/repos/pg';
import { runComplaintsRepoContract, runCrmRepoContract, runDwpasRepoContract, runElectricityRepoContract, runMaintenanceRepoContract, runMasterRepoContract, runProductionRepoContract, runPurchaseRepoContract, runRepoContract, runSalesRepoContract, runStockRepoContract, runStoresRepoContract, runTransportRepoContract, runVendorRepoContract, runWorkflowRepoContract, type MasterSeed } from './repo-contract';

const url = process.env.TEST_DATABASE_URL;
const isTestDb = !!url && new URL(url).pathname.toLowerCase().includes('test');
const sql = isTestDb ? createSql(url!, { max: 4 }) : null;
afterAll(() => sql?.end());
// Emptying ~106 tables before every test is slow on some disks.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let tables: string[] | null = null;
async function makeEmpty() {
  tables ??= (await sql!<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`).map((t) => t.tablename);
  await sql!.unsafe(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`);
  return createPgDataLayer(sql!);
}

/** An empty database plus the masters test's seed rows, parents first. */
async function makeWith(seed: MasterSeed) {
  const dl = await makeEmpty();
  const insert = async (table: string, rows: object[] | undefined) => {
    if (rows?.length) await sql!`INSERT INTO ${sql!(table)} ${sql!(rows as Record<string, unknown>[])}`;
  };
  await insert('st_states', seed.states);
  await insert('st_parties', seed.parties);
  await insert('st_products', seed.products);
  await insert('st_couriers', seed.couriers);
  await insert('st_requests', seed.requests);
  await insert('st_request_items', seed.requestItems);
  await insert('st_dispatches', seed.dispatches);
  return dl;
}

if (isTestDb) {
  runRepoContract('postgres', makeEmpty);
  runMasterRepoContract('postgres', makeWith);
  runWorkflowRepoContract('postgres', makeEmpty);
  runVendorRepoContract('postgres', makeEmpty);
  runPurchaseRepoContract('postgres', makeEmpty);
  runStoresRepoContract('postgres', makeEmpty);
  runStockRepoContract('postgres', makeEmpty);
  runProductionRepoContract('postgres', makeEmpty);
  runSalesRepoContract('postgres', makeEmpty);
  runCrmRepoContract('postgres', makeEmpty);
  runTransportRepoContract('postgres', makeEmpty);
  runMaintenanceRepoContract('postgres', makeEmpty);
  runElectricityRepoContract('postgres', makeEmpty);
  runComplaintsRepoContract('postgres', makeEmpty);
  runDwpasRepoContract('postgres', makeEmpty);
}
else if (url) console.warn('repo-contract.pg: TEST_DATABASE_URL must name a database containing "test"; skipped.');
