// Uploaded files (purchase and vendor documents, photos, bill invoices) in a private Supabase Storage bucket.
// Used in production (Render's disk is wiped on every deploy). Only the API talks to Storage, with the service-role
// key; browsers keep downloading through the API, so file permissions stay the API's.
import type { BlobStore, StoredBlob } from './blob-store';

export class SupabaseBlobStore implements BlobStore {
  private readonly base: string;

  constructor(
    url: string,
    private readonly serviceKey: string,
    private readonly bucket: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.base = `${url.replace(/\/+$/, '')}/storage/v1/object`;
  }

  /**
   * A legacy service_role key is a JWT and goes in both headers. A newer secret key (sb_secret_…) is not a JWT:
   * it goes in `apikey` only, and Supabase's gateway authorises the request from it.
   */
  private headers(extra: Record<string, string> = {}) {
    const jwt = this.serviceKey.startsWith('eyJ');
    return { ...(jwt ? { authorization: `Bearer ${this.serviceKey}` } : {}), apikey: this.serviceKey, ...extra };
  }

  /** bucket/a/b/c with each part encoded (keys look like vendors/<id>/<id>). */
  private path(key: string) {
    if (!key || key.split('/').some((p) => !p || p === '.' || p === '..')) throw new Error('Invalid blob key');
    return `${encodeURIComponent(this.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
  }

  async put(key: string, bytes: Uint8Array, mime: string) {
    const res = await this.fetchFn(`${this.base}/${this.path(key)}`, {
      method: 'POST',
      headers: this.headers({ 'content-type': mime, 'x-upsert': 'true' }),
      body: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }),
    });
    if (!res.ok) throw new Error(`Storage upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }

  async get(key: string): Promise<StoredBlob | null> {
    const res = await this.fetchFn(`${this.base}/authenticated/${this.path(key)}`, { headers: this.headers() });
    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) throw new Error(`Storage download failed (${res.status})`);
    return { bytes: new Uint8Array(await res.arrayBuffer()), mime: res.headers.get('content-type') ?? 'application/octet-stream' };
  }

  async delete(key: string) {
    const res = await this.fetchFn(`${this.base}/${encodeURIComponent(this.bucket)}`, {
      method: 'DELETE',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify({ prefixes: [key] }),
    });
    if (!res.ok && res.status !== 404) throw new Error(`Storage delete failed (${res.status})`);
  }
}
