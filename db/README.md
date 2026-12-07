# Database (PostgreSQL / Supabase)

- `migrations/`: the PostgreSQL schema. `0001_baseline.sql` is the whole schema, `0002_reference_data.sql` the
  reference data every database starts with. New changes go in new numbered files; never edit a file that has
  been applied to the Supabase projects.
- `sqlite-archive/`: the original Cloudflare D1 files, kept for reference only.

Plan and progress: `docs/SUPABASE-PLAN.md`.

## Commands (from the repo root)

```bash
npm run db:check          # can the API reach DATABASE_URL, which migrations are applied, a few row counts
npm run db:migrate        # apply the migrations this database doesn't have yet
npm run db:create-admin   # create a Super Admin (asks for username, name and password; a new database has no users)
```

Run the API on PostgreSQL with `DATA_BACKEND=postgres` in `api/.env`. Every module's data is stored there;
uploaded files still go to `api/.data/files` until phase 4 of the plan.

Both read `DATABASE_URL` from `api/.env` (copy `api/.env.example`).

## Local database for development and tests

Supabase's own PostgreSQL image, so local behaves like Supabase:

```bash
docker run -d --name strandply-pg -e POSTGRES_PASSWORD=localdev -p 127.0.0.1:54329:5432 public.ecr.aws/supabase/postgres:17.11.0.004
```

Then `DATABASE_URL=postgres://postgres:localdev@127.0.0.1:54329/postgres` and `npm run db:migrate`.
The first start takes a few minutes. Start it again later with `docker start strandply-pg`.

Tests that need PostgreSQL run only when `TEST_DATABASE_URL` is set. The repo contract empties every table
before each test, so it only runs against a database whose name contains `test`:

```bash
docker exec strandply-pg psql -U postgres -h localhost -c "CREATE DATABASE strandply_test"
DATABASE_URL=postgres://postgres:localdev@127.0.0.1:54329/strandply_test npm run db:migrate
TEST_DATABASE_URL=postgres://postgres:localdev@127.0.0.1:54329/strandply_test npm run test -w api
```

Never point `TEST_DATABASE_URL` at a Supabase project.

## Importing the old Cloudflare site's data

The old site's D1 database (`strand-portal-db`) is exported once with wrangler into `legacy-export/`, which git
ignores (it is client data: never commit it or paste it anywhere). The importer is `api/src/legacy-import/`.

```bash
npx wrangler d1 export strand-portal-db --remote --output=legacy-export/strand-portal-db.sql
npm run db:import-legacy -- ../legacy-export/strand-portal-db.sql --dry-run
```

- `--dry-run` imports into an in-memory copy and writes only the report (`legacy-export/*.import-report.dry-run.json`).
- Without it, the import goes to `DATABASE_URL`, after you type the host name to confirm. It is one transaction.
- `--clear-business-data` first empties every transaction table (keeps users, settings and reference lists): use it
  for the go-live import into prod, which then holds only the old site's data.
- Old passwords are kept, hashed. Generic shared accounts are skipped; old roles with no new equivalent come in as
  Management, inactive. Every row left out, and every value changed on the way, is listed in the report.
