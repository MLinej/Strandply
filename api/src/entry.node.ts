import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app';
import { loadConfig } from './config';
import { createDataLayer } from './container';
import { withMissingTables, type MemoryData } from './repos/memory';
import { buildSeed } from './seed';
import { upgradeSnapshot } from './seed/upgrades';
import type { BlobStore } from './lib/blob-store';
import { FsBlobStore } from './lib/blob-store.fs';
import { SupabaseBlobStore } from './lib/blob-store.supabase';

// Local settings (DATABASE_URL, DATA_BACKEND…) from api/.env when it exists; see api/.env.example.
const envFile = resolve(dirname(fileURLToPath(import.meta.url)), '../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
const env = process.env;
const isProd = env.NODE_ENV === 'production';

// Memory backend only: optional JSON snapshot so dev data survives a restart.
// Turn it off with DATA_SNAPSHOT=0.
const snapshotPath = resolve(dirname(fileURLToPath(import.meta.url)), '../.data/dev.json');
const useSnapshot = !isProd && env.DATA_SNAPSHOT !== '0';

function loadSnapshot(): Partial<MemoryData> | null {
  if (!useSnapshot) return null;
  try {
    return JSON.parse(readFileSync(snapshotPath, 'utf8')) as Partial<MemoryData>;
  } catch {
    return null;
  }
}

let writeTimer: NodeJS.Timeout | undefined;
function saveSnapshot(data: MemoryData) {
  if (!useSnapshot) return;
  clearTimeout(writeTimer);
  writeTimer = setTimeout(() => {
    mkdirSync(dirname(snapshotPath), { recursive: true });
    const tmp = `${snapshotPath}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 1));
    renameSync(tmp, snapshotPath);
  }, 200);
}

const seed = buildSeed({ devUsers: !isProd }); // DEV ONLY users/demo data are never seeded in production
const snapshot = loadSnapshot();
const data = createDataLayer(env, {
  // An older snapshot is upgraded first; tables it predates then come from the seed.
  memoryData: snapshot ? withMissingTables(upgradeSnapshot(snapshot, seed, new Date().toISOString()), seed) : seed,
  onMemoryChange: saveSnapshot,
});

// Uploaded documents: a private Supabase Storage bucket when configured (production: the server's disk is wiped
// on every deploy), else api/.data/files. Production refuses to start on the local disk unless told to.
function blobStore(): BlobStore {
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) return new SupabaseBlobStore(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, env.STORAGE_BUCKET ?? 'strandply-files');
  if (isProd && env.FILE_STORAGE !== 'local') throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for file storage (or FILE_STORAGE=local to keep files on this disk)');
  return new FsBlobStore(resolve(dirname(snapshotPath), 'files'));
}
const { app } = createApp({ data, config: loadConfig(env), blobs: blobStore() });

// Health check for the host (no database call, so a slow database doesn't restart the server).
app.get('/healthz', (c) => c.json({ ok: true }));

// The built website (web/dist, from `npm run build`), served by this same server: one address, so the login
// cookie works as in development. Hashed files under /assets are cached for a year; any other path that isn't a
// file or under /api gets index.html, where the app's router takes over.
const webDist = resolve(dirname(fileURLToPath(import.meta.url)), '../../web/dist');
if (existsSync(resolve(webDist, 'index.html'))) {
  const root = relative(process.cwd(), webDist) || '.';
  const indexHtml = readFileSync(resolve(webDist, 'index.html'), 'utf8');
  const files = serveStatic({
    root,
    onFound: (path, c) => c.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'),
  });
  app.use('*', (c, next) => (c.req.path.startsWith('/api/') ? next() : files(c, next)));
  app.get('*', (c, next) => (c.req.path.startsWith('/api/') ? next() : c.html(indexHtml, 200, { 'cache-control': 'no-cache' })));
}

// Render (and most hosts) give the port in PORT; API_PORT is the local default.
const port = Number(env.PORT ?? env.API_PORT ?? 8787);
serve({ fetch: app.fetch, port }, () => {
  console.log(`api listening on http://localhost:${port} (DATA_BACKEND=${env.DATA_BACKEND ?? 'memory'}${existsSync(webDist) ? ', serving web/dist' : ''})`);
});
