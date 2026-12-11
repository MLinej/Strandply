import type { Context } from 'hono';
import { z } from 'zod';
import { validationFailed } from './errors';

function fail(err: z.ZodError): never {
  throw validationFailed(
    'Invalid input',
    err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  );
}

export async function parseJson<S extends z.ZodType>(c: Context, schema: S): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw validationFailed('Request body must be JSON');
  }
  const r = schema.safeParse(body);
  if (!r.success) fail(r.error);
  return r.data;
}

/** Query keys never split on commas: free text (a vendor or ship-to name may hold a comma) and one-value keys. */
const SINGLE_KEYS = new Set(['q', 'sort', 'page', 'pageSize', 'format', 'table', 'vendor', 'vendorName', 'shipTo', 'invoiceNo', 'sku']);

/**
 * Validates the query string. A filter given several values as a comma list (status=Open,Closed) is checked part by
 * part against that field's own schema and comes out as an array; the repos match rows with any of the values.
 * A single value comes out exactly as the schema makes it.
 */
export function parseQuery<S extends z.ZodType>(c: Context, schema: S): z.output<S> {
  const raw: Record<string, string> = { ...c.req.query() };
  const lists: Record<string, unknown[]> = {};
  if (schema instanceof z.ZodObject) {
    const shape = schema.shape as Record<string, z.ZodType>;
    for (const [key, value] of Object.entries(raw)) {
      const field = shape[key];
      if (!field || SINGLE_KEYS.has(key) || !value.includes(',')) continue;
      const parts = [...new Set(value.split(',').map((p) => p.trim()).filter(Boolean))];
      const parsed: unknown[] = [];
      for (const part of parts) {
        const r = field.safeParse(part);
        if (!r.success) fail(new z.ZodError(r.error.issues.map((i) => ({ ...i, path: [key, ...i.path] }))));
        if (r.data !== undefined && r.data !== null && r.data !== '') parsed.push(r.data);
      }
      // The first part stands in for the field while the whole object is checked (a required field stays present).
      if (parts.length) raw[key] = parts[0]!;
      else delete raw[key];
      if (parsed.length > 1) lists[key] = parsed;
    }
  }
  const r = schema.safeParse(raw);
  if (!r.success) fail(r.error);
  return Object.keys(lists).length ? ({ ...(r.data as object), ...lists } as z.output<S>) : r.data;
}

/** A query value that may hold several (already split by parseQuery, or a raw comma list) as a list. */
export const queryList = (v: string | string[] | undefined | null): string[] =>
  v ? [...new Set((Array.isArray(v) ? v : v.split(',')).map((x) => x.trim()).filter(Boolean))] : [];

/** True when a row's value passes a filter given one value or several (any of them). No filter passes everything. */
export function matches<T>(filter: T | T[] | undefined | null, value: T | null | undefined): boolean {
  if (filter === undefined || filter === null || filter === '') return true;
  return Array.isArray(filter) ? filter.length === 0 || filter.includes(value as T) : filter === value;
}

/** Optional free text: trimmed, and '' becomes null. */
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

export const paging = {
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  q: z.string().trim().max(200).optional(),
};
