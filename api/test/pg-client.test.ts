// Value formats between PostgreSQL and the repos. Needs a migrated database:
//   TEST_DATABASE_URL=postgres://postgres:localdev@127.0.0.1:54329/postgres npx vitest run test/pg-client.test.ts
// Skipped when TEST_DATABASE_URL is not set. Everything runs in a transaction that is rolled back, and it doesn't
// rely on the reference data (repo-contract.pg.test.ts empties the same database).
import { afterAll, describe, expect, it } from 'vitest';
import { createSql } from '../src/repos/pg/client';

const url = process.env.TEST_DATABASE_URL;
const sql = url ? createSql(url, { max: 1 }) : null;
afterAll(() => sql?.end());

class Rollback extends Error {}
async function inRollback(fn: (tx: NonNullable<typeof sql>) => Promise<void>) {
  await sql!
    .begin(async (tx) => {
      await fn(tx as unknown as NonNullable<typeof sql>);
      throw new Rollback();
    })
    .catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
}

describe.skipIf(!url)('PostgreSQL client', () => {
  it('reads timestamptz as UTC ISO strings, date as YYYY-MM-DD, bigint as numbers, booleans and jsonb natively', async () => {
    await inRollback(async (tx) => {
      await tx`INSERT INTO sl_items (id, name, brand, grade, thic, width, length, sqm_factor, default_rate_paise, weight_kg, active, created_at, updated_at)
               VALUES ('t-1', 'Test board', 'Strandply', 'OSB', 12, 1220, 2440, 2.9768, ${9_000_000_000}, 25.5, false, ${'2026-12-05T10:00:00.123Z'}, ${'2026-12-05T10:00:00.123Z'})`;
      const [row] = await tx`SELECT default_rate_paise, weight_kg, active, created_at FROM sl_items WHERE id = 't-1'`;
      expect(row).toEqual({ defaultRatePaise: 9_000_000_000, weightKg: 25.5, active: false, createdAt: '2026-12-05T10:00:00.123Z' });
      const [d] = await tx`SELECT ${'2026-04-01'}::date AS d, now() AS t, count(*) AS n FROM (VALUES (1), (2), (3)) v`;
      expect(d!.d).toBe('2026-04-01');
      expect(d!.t).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      expect(d!.n).toBe(3);
      await tx`INSERT INTO st_role_permissions (role, permissions, locked) VALUES ('marketing', ${tx.json({ pages: ['dashboard'] })}, true)
               ON CONFLICT (role) DO UPDATE SET permissions = EXCLUDED.permissions, locked = EXCLUDED.locked`;
      const [p] = await tx`SELECT permissions, locked FROM st_role_permissions WHERE role = 'marketing'`;
      expect(Array.isArray(p!.permissions.pages)).toBe(true);
      expect(p!.locked).toBe(true);
    });
  });

  it('names and numbers are unique case-insensitively among live rows only', async () => {
    await inRollback(async (tx) => {
      await tx`INSERT INTO users (id, username, name, role) VALUES ('u-1', 'Rahul', 'Rahul', 'admin')`;
      await expect(tx`SAVEPOINT s; INSERT INTO users (id, username, name, role) VALUES ('u-2', 'RAHUL', 'Other', 'admin')`.simple()).rejects.toMatchObject({ code: '23505' });
      await tx`ROLLBACK TO SAVEPOINT s`;
      await tx`UPDATE users SET deleted_at = now() WHERE id = 'u-1'`;
      await tx`INSERT INTO users (id, username, name, role) VALUES ('u-3', 'rahul', 'Rahul again', 'admin')`;
      const [{ n }] = await tx`SELECT count(*) AS n FROM users WHERE username = 'RAHUL' AND deleted_at IS NULL`;
      expect(n).toBe(1);
    });
  });
});
