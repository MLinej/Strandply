import type { DataLayer } from './repos';
import { memoryDataLayerFrom, type MemoryData } from './repos/memory';
import { createPgDataLayer, createSql } from './repos/pg';

export type DataBackend = 'memory' | 'postgres';

export interface ContainerOptions {
  /** Initial data for the memory backend (seed, or a dev.json snapshot). */
  memoryData: MemoryData;
  /** Called with the full dump after each committed change (memory backend only). */
  onMemoryChange?: (data: MemoryData) => void;
}

/** The only place that picks a repo implementation. */
export function createDataLayer(env: Record<string, string | undefined>, opts: ContainerOptions): DataLayer {
  const backend = (env.DATA_BACKEND ?? 'memory') as DataBackend;
  switch (backend) {
    case 'memory':
      return memoryDataLayerFrom(opts.memoryData, opts.onMemoryChange);
    case 'postgres': {
      if (!env.DATABASE_URL) throw new Error('DATA_BACKEND=postgres needs DATABASE_URL (see api/.env.example)');
      return createPgDataLayer(createSql(env.DATABASE_URL, { prepare: env.PG_PREPARE !== 'false' }));
    }
    default:
      throw new Error(`Unknown DATA_BACKEND "${backend}" (expected memory | postgres)`);
  }
}
