// Shared by the db:* scripts: read api/.env, open a connection, find db/migrations.
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSql, type Sql } from '../src/repos/pg/client';

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = resolve(here, '../../db/migrations');

export function connect(): { sql: Sql; url: string } {
  const envFile = resolve(here, '../.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set. Put it in api/.env (see api/.env.example).');
    process.exit(1);
  }
  return { sql: createSql(url, { max: 1, prepare: process.env.PG_PREPARE !== 'false' }), url };
}

/** The host and database, without the password, for log lines. */
export const describeUrl = (url: string) => {
  const u = new URL(url);
  return `${u.hostname}:${u.port || 5432}${u.pathname}`;
};
