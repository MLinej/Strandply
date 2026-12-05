# SQLite (Cloudflare D1) migrations: archive

These 19 files were written for Cloudflare D1 and were **never applied to any database**. They are kept for
reference only: comments in the code and the module specs point at them (for example "same as 0018").

The live schema is PostgreSQL, in `db/migrations/`. Its baseline (`0001_baseline.sql`) and reference data
(`0002_reference_data.sql`) were generated from the final state of these 19 files, applied in order.
See `docs/SUPABASE-PLAN.md`.
