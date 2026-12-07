import type { ListQuery, ListResult } from '../contracts/common';
import type { Repos } from '../repos';
import { nameKey } from './util';
import type { LegacySource } from './source';

/** What happened to one module: rows written, rows matched to existing records, and rows left out (with why). */
export interface ModuleReport {
  imported: number;
  matched: number;
  skipped: { ref: string; reason: string }[];
  notes: string[];
}

export class ImportReport {
  readonly modules: Record<string, ModuleReport> = {};

  for(module: string): ModuleReport {
    return (this.modules[module] ??= { imported: 0, matched: 0, skipped: [], notes: [] });
  }

  summary(): string {
    return Object.entries(this.modules)
      .map(([m, r]) => `${m.padEnd(28)} imported ${String(r.imported).padStart(5)}  matched ${String(r.matched).padStart(4)}  skipped ${String(r.skipped.length).padStart(4)}`)
      .join('\n');
  }
}

export interface ImportContext {
  src: LegacySource;
  tx: Repos;
  /** UTC ISO; used when a legacy row has no usable timestamp. */
  now: string;
  report: ImportReport;
  /** Imported or existing users by lower-case name and username, for created-by / assigned-to links. */
  userIds: Map<string, string>;
}

/** The user id for a legacy free-text name ("Jimit Bhai", "tanvir"), or null when nobody matches. */
export function userIdFor(ctx: ImportContext, name: unknown): string | null {
  const k = nameKey(name);
  return k ? (ctx.userIds.get(k) ?? null) : null;
}

/** Every row of a paged repo list (pages of 100). */
export async function listAll<T, F extends object>(list: (q: ListQuery<F>) => Promise<ListResult<T>>): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; ; page++) {
    const r = await list({ page, pageSize: 100 });
    out.push(...r.rows);
    if (r.rows.length < 100) return out;
  }
}

/** Advances a document counter (REQ, DSP…) so numbers handed out after the import continue past `upTo`. */
export async function raiseCounter(tx: Repos, name: string, upTo: number, at: string) {
  let current = await tx.counters.current(name);
  while (current < upTo) current = await tx.counters.next(name, at);
}
