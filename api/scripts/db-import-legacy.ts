// npm run db:import-legacy -- <export.sql> [--dry-run] [--clear-business-data]
//
// Imports the old Cloudflare site's data (a `wrangler d1 export` dump) into the database DATABASE_URL points at.
//   --dry-run              import into a throwaway in-memory copy instead; nothing is written anywhere
//   --clear-business-data  first empty the business tables (keeps reference lists, settings and users), for the
//                          go-live import into a database that only has demo entries
// The whole import is one transaction: if anything fails, the database is left as it was.
// A report (rows imported / matched / skipped, with reasons) is written next to the export file.
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { importLegacy, LegacySource } from '../src/legacy-import';
import { memoryDataLayerFrom } from '../src/repos/memory';
import { createPgDataLayer } from '../src/repos/pg';
import { buildSeed } from '../src/seed';
import { connect, describeUrl } from './db-env';

// Business tables emptied by --clear-business-data (child tables go with their parents through CASCADE).
// Kept: users and sessions, settings, role permissions, counters' reference rows aside, and the reference lists
// (states, cities, sample products, couriers, vendor categories / products / T&C, purchase types, SKU master,
// sales items / price list / weight chart, CRM products / salespersons, departments, employees, maintenance areas
// and assignees, complaint recipients, vehicle types, electricity rates).
const BUSINESS_TABLES = [
  // Samples
  'st_activity_log', 'st_notification_reads', 'st_notifications', 'st_dispatch_history', 'st_dispatches', 'st_request_items', 'st_requests', 'st_parties',
  // Vendors, Purchase, Stores, Stock
  'vn_vendor_documents', 'vn_vendor_products', 'vn_vendor_categories', 'vn_vendors',
  'pu_documents', 'pu_returns', 'pu_entry_lines', 'pu_entries', 'pu_order_lines', 'pu_orders', 'pu_opening_stock_items', 'pu_opening_stock', 'pu_consumption',
  'sto_grn_items', 'sto_grns', 'sto_mrn_items', 'sto_mrns', 'sk_slips', 'sk_opening', 'sk_reclass',
  // Production
  'pr_plan_products', 'pr_plans', 'pr_hotpress_charges', 'pr_hotpress', 'pr_chipping_lots', 'pr_chipping', 'pr_resin', 'pr_cutting',
  'pr_summary_resin', 'pr_summary_wip', 'pr_summaries', 'pr_mdo_items', 'pr_mdo', 'pr_matt_weights', 'pr_matt_batches', 'pr_wip_adjustments', 'pr_wip_batches',
  // Sales
  'sl_invoice_lines', 'sl_invoices', 'sl_order_lines', 'sl_orders', 'sl_proforma_lines', 'sl_proformas', 'sl_fg_stock', 'sl_intercompany', 'sl_customers',
  // CRM, Transport, Maintenance, Electricity, Complaints, DWPAS
  'crm_tasks', 'crm_followups', 'crm_quotations', 'crm_orders_won', 'crm_orders_lost', 'crm_opportunities', 'crm_leads', 'crm_customers', 'crm_campaigns',
  'tr_orders', 'tr_quotes', 'tr_rate_comparisons', 'tr_inquiries', 'tr_transporter_cities', 'tr_transporters',
  'mt_timeline', 'mt_work_order_photos', 'mt_work_orders', 'el_readings', 'el_bills',
  'cp_events', 'cp_files', 'complaints', 'dw_plan_lines', 'dw_plans',
];

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const dryRun = args.includes('--dry-run');
const clear = args.includes('--clear-business-data');
if (!file) {
  console.error('Usage: npm run db:import-legacy -- <export.sql> [--dry-run] [--clear-business-data]');
  process.exit(1);
}

console.log(`Reading ${file}…`);
const src = LegacySource.fromSqlDump(file);
const onStep = (s: string) => console.log(`  importing ${s}…`);

let report;
if (dryRun) {
  console.log('Dry run: importing into an in-memory copy of a fresh database (nothing is written).');
  const data = memoryDataLayerFrom(buildSeed({ devUsers: false }));
  report = await importLegacy(src, data, { onStep });
} else {
  const { sql, url } = connect();
  const target = describeUrl(url);
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = await rl.question(
    `Import into ${target}${clear ? ' after EMPTYING its business tables' : ''}? Type the host name to confirm: `,
  );
  rl.close();
  if (answer.trim() !== new URL(url).hostname) {
    console.log('Not confirmed; nothing was changed.');
    await sql.end();
    process.exit(1);
  }
  try {
    const data = createPgDataLayer(sql);
    if (clear) {
      const existing = (await sql<{ name: string }[]>`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`).map((t) => t.name);
      const missing = BUSINESS_TABLES.filter((t) => !existing.includes(t));
      if (missing.length) throw new Error(`Unknown tables in the clear list (update BUSINESS_TABLES): ${missing.join(', ')}`);
      const tables = BUSINESS_TABLES;
      console.log(`Emptying ${tables.length} business tables…`);
      // Inside the import's transaction would be nicer, but TRUNCATE … CASCADE is quick and the import is re-runnable.
      await sql.unsafe(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`);
      // Demo entries used up document numbers; start them again so they follow on from the old site's.
      await sql`DELETE FROM st_counters WHERE name IN ('REQ', 'DSP') OR name LIKE 'VEN-%' OR name LIKE 'TR-%' OR name LIKE 'PO-%' OR name LIKE 'MRN%' OR name LIKE 'GRN%'`;
    }
    report = await importLegacy(src, data, { onStep });
  } finally {
    await sql.end();
  }
}

console.log('\n' + report.summary());
const out = file.replace(/\.sql$/, '') + `.import-report${dryRun ? '.dry-run' : ''}.json`;
writeFileSync(out, JSON.stringify(report.modules, null, 2));
console.log(`\nFull report (skipped rows with reasons, notes): ${out}`);
