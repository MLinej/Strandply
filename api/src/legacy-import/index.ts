// One-time import of the old Cloudflare site's data (strand-portal-db) into the new ERP, through the repos, in one
// unit of work: on PostgreSQL either everything is written or nothing is. See scripts/db-import-legacy.ts.
import type { DataLayer } from '../repos';
import { ImportReport, type ImportContext } from './context';
import type { LegacySource } from './source';
import { importSamples } from './samples';
import { importUsers } from './users';
import { importVendors } from './vendors';
import { importPurchase } from './purchase';
import { importOperations } from './operations';
import { importRecords } from './records';

export { LegacySource } from './source';
export { ImportReport } from './context';

export interface ImportOptions {
  now?: string;
  /** Password hashing; tests pass a fast fake. */
  hash?: (pw: string) => Promise<string>;
  /** Called as each module starts, for progress output. */
  onStep?: (step: string) => void;
}

export async function importLegacy(src: LegacySource, data: DataLayer, opts: ImportOptions = {}): Promise<ImportReport> {
  const report = new ImportReport();
  const now = opts.now ?? new Date().toISOString();
  await data.uow.run(async (tx) => {
    const ctx: ImportContext = { src, tx, now, report, userIds: new Map() };
    const step = async (name: string, fn: () => Promise<void>) => {
      opts.onStep?.(name);
      await fn();
    };
    await step('users', () => importUsers(ctx, opts.hash));
    await step('samples', () => importSamples(ctx));
    await step('vendors', () => importVendors(ctx));
    await step('purchase', () => importPurchase(ctx));
    await step('electricity, DWPAS, maintenance', () => importOperations(ctx));
    await step('transport, CRM, stock opening', () => importRecords(ctx));
  });
  return report;
}
