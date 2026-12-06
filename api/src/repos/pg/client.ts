// PostgreSQL connection (Supabase in production, a local container in development).
// Runs on Node and on Cloudflare Workers (through Hyperdrive), so nothing here may use Node-only modules.
import postgres from 'postgres';

export type Sql = postgres.Sql;

export interface SqlOptions {
  /** Pool size. Supabase Free allows few connections; 5 is plenty for one API process. */
  max?: number;
  /** Prepared statements. Off for Supabase's transaction pooler (port 6543); on for the session pooler. */
  prepare?: boolean;
  /** Seconds before an idle connection is closed (default: kept open). */
  idleTimeout?: number;
}

const isLocal = (url: string) => /@(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(url);

/**
 * The repos work with the same values as the memory backend, so the wire formats are fixed here:
 * timestamptz ↔ UTC ISO strings ("2026-12-05T12:42:58.227Z"), date ↔ "YYYY-MM-DD", bigint (paise, counts) ↔ number.
 */
export function createSql(url: string, opts: SqlOptions = {}): Sql {
  return postgres(url, {
    max: opts.max ?? 5,
    prepare: opts.prepare ?? true,
    ...(opts.idleTimeout ? { idle_timeout: opts.idleTimeout } : {}),
    ssl: isLocal(url) ? false : 'require',
    // Every session in UTC, so timestamptz text always ends in +00.
    connection: { TimeZone: 'UTC' },
    onnotice: () => {},
    // Column names only: created_at ↔ createdAt. (postgres.camel would also rewrite keys inside jsonb values.)
    transform: { column: { from: postgres.toCamel, to: postgres.fromCamel } },
    types: {
      bigint: { to: 20, from: [20], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
      date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x },
      timestamptz: { to: 1184, from: [1184, 1114], serialize: (x: string) => x, parse: (x: string) => new Date(x.replace(' ', 'T').replace(/\+00$/, 'Z')).toISOString() },
    },
  });
}
