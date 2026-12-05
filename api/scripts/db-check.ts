// npm run db:check: can the API reach the database, and what does it hold?
import { connect, describeUrl } from './db-env';

const { sql, url } = connect();

try {
  const [info] = await sql<{ version: string; db: string; usr: string; now: string }[]>`
    SELECT split_part(version(), ' ', 2) AS version, current_database() AS db, current_user AS usr, now() AS now`;
  console.log(`Connected to ${describeUrl(url)}: PostgreSQL ${info!.version}, database "${info!.db}" as "${info!.usr}", server time ${info!.now}`);
  const [{ n }] = await sql<{ n: number }[]>`SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
  const hasLog = n > 0 && (await sql`SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'schema_migrations'`).length > 0;
  const applied = hasLog ? (await sql<{ name: string }[]>`SELECT name FROM schema_migrations ORDER BY name`).map((r) => r.name) : [];
  console.log(`Tables: ${n}. Migrations applied: ${applied.length ? applied.join(', ') : 'none (run npm run db:migrate)'}`);
  if (applied.length) {
    const counts = await sql<{ t: string; n: number }[]>`
      SELECT 'states' AS t, count(*) AS n FROM st_states UNION ALL
      SELECT 'cities', count(*) FROM st_city_master UNION ALL
      SELECT 'sales items', count(*) FROM sl_items UNION ALL
      SELECT 'users', count(*) FROM users`;
    console.log(counts.map((c) => `${c.t} ${c.n}`).join(', '));
  }
} catch (err) {
  console.error(`Database check failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
