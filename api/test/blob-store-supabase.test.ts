import { describe, expect, it } from 'vitest';
import { SupabaseBlobStore } from '../src/lib/blob-store.supabase';

/** A fake Storage API that keeps objects in a map and records each request. */
function fakeStorage() {
  const objects = new Map<string, { bytes: Uint8Array; mime: string }>();
  const calls: { method: string; url: string; auth: string | null }[] = [];
  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    calls.push({ method, url, auth: headers.get('authorization') });
    const key = decodeURIComponent(url.replace(/^.*\/storage\/v1\/object\/(authenticated\/)?files\//, ''));
    if (method === 'POST') {
      objects.set(key, { bytes: new Uint8Array(await (init.body as Blob).arrayBuffer()), mime: headers.get('content-type')! });
      return new Response('{}', { status: 200 });
    }
    if (method === 'DELETE') {
      for (const k of (JSON.parse(String(init.body)) as { prefixes: string[] }).prefixes) objects.delete(k);
      return new Response('[]', { status: 200 });
    }
    const o = objects.get(key);
    return o ? new Response(o.bytes, { status: 200, headers: { 'content-type': o.mime } }) : new Response('{"error":"not_found"}', { status: 404 });
  }) as typeof fetch;
  return { objects, calls, fetchFn };
}

describe('SupabaseBlobStore', () => {
  it('uploads, downloads with the type, and deletes through the Storage API with the service key', async () => {
    const s = fakeStorage();
    const store = new SupabaseBlobStore('https://proj.supabase.co/', 'eyJ.service.key', 'files', s.fetchFn);
    await store.put('vendors/v1/doc 1', new Uint8Array([1, 2, 3]), 'application/pdf');
    expect(s.calls[0]).toEqual({ method: 'POST', url: 'https://proj.supabase.co/storage/v1/object/files/vendors/v1/doc%201', auth: 'Bearer eyJ.service.key' });
    expect(await store.get('vendors/v1/doc 1')).toEqual({ bytes: new Uint8Array([1, 2, 3]), mime: 'application/pdf' });
    expect(s.calls[1]!.url).toBe('https://proj.supabase.co/storage/v1/object/authenticated/files/vendors/v1/doc%201');
    await store.delete('vendors/v1/doc 1');
    expect(await store.get('vendors/v1/doc 1')).toBeNull();
  });

  it('sends a newer secret key (sb_secret_…) as apikey only, since it is not a JWT', async () => {
    const s = fakeStorage();
    await new SupabaseBlobStore('https://proj.supabase.co', 'sb_secret_abc', 'files', s.fetchFn).put('a/b', new Uint8Array([1]), 'text/plain');
    expect(s.calls[0]!.auth).toBeNull();
  });

  it('refuses keys that could climb out of the bucket', async () => {
    const store = new SupabaseBlobStore('https://proj.supabase.co', 'k', 'files', fakeStorage().fetchFn);
    await expect(store.put('../secret', new Uint8Array(), 'text/plain')).rejects.toThrow('Invalid blob key');
    await expect(store.get('a//b')).rejects.toThrow('Invalid blob key');
  });
});
