// npm run db:migrate: applies the files in db/migrations that this database hasn't had yet, in name order,
// each in its own transaction, and records them in schema_migrations. An applied file that has since been
// edited stops the run: change the schema with a new numbered file instead.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { connect, describeUrl, MIGRATIONS_DIR } from './db-env';

const { sql, url } = connect();
console.log(`Migrating ${describeUrl(url)}`);

try {
  await sql`CREATE TABLE IF NOT EXISTS schema_migrations (
    name       text PRIMARY KEY,
    checksum   text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`;
  await sql`ALTER TABLE schema_migrations ENABLE ROW LEVEL SECURITY`;
  const applied = new Map((await sql<{ name: string; checksum: string }[]>`SELECT name, checksum FROM schema_migrations`).map((r) => [r.name, r.checksum]));
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  let ran = 0;
  for (const name of files) {
    const text = readFileSync(resolve(MIGRATIONS_DIR, name), 'utf8');
    const checksum = createHash('sha256').update(text).digest('hex');
    const before = applied.get(name);
    if (before) {
      if (before !== checksum) throw new Error(`${name} was edited after it was applied. Put the change in a new migration file.`);
      continue;
    }
    const t = Date.now();
    await sql.begin(async (tx) => {
      await tx.unsafe(text).simple();
      await tx`INSERT INTO schema_migrations (name, checksum) VALUES (${name}, ${checksum})`;
    });
    console.log(`  applied ${name} (${Date.now() - t} ms)`);
    ran++;
  }
  console.log(ran ? `Done: ${ran} migration(s) applied.` : 'Up to date: nothing to apply.');
} catch (err) {
  console.error(`Migration failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
