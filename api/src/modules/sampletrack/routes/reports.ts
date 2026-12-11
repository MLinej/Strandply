import type { Context } from 'hono';
import { z } from 'zod';
import { DISPATCH_MODES, DISPATCH_STATUSES, REPORT_KEYS, REPORT_ROW_TYPES } from '../../../contracts/sampletrack';
import { policy, requireAuthContext } from '../../../auth/guards';
import { SecureRouter } from '../../../auth/secure-router';
import { notFound } from '../../../lib/errors';
import { parseQuery } from '../../../lib/validate';
import { actorOf } from '../actor';
import { isoDate } from '../requests/validation';

const filterQuery = z.object({
  dateFrom: isoDate.optional(),
  dateTo: isoDate.optional(),
  partyId: z.string().max(64).optional(),
  courierId: z.string().max(64).optional(),
  type: z.enum(REPORT_ROW_TYPES).optional(),
  // Request statuses are a subset of the dispatch ones; the service checks which fit the report.
  // Several as a comma list (parseQuery splits it); the handlers always pass a list on.
  status: z.enum(DISPATCH_STATUSES).optional(),
  mode: z.enum(DISPATCH_MODES).optional(),
  overdue: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === 'true' || v === '1' ? true : undefined)),
});

const exportQuery = filterQuery.extend({
  format: z.enum(['xlsx', 'csv']).default('xlsx'),
  table: z.string().max(40).optional(),
});

const listOf = <T>(v: T | T[] | undefined) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]);

/** Status, courier and mode always reach the service as lists (one value or several). */
function filtersOf<T extends { status?: unknown; courierId?: unknown; mode?: unknown }>(f: T) {
  const { status, courierId, mode, ...rest } = f;
  return {
    ...rest,
    status: listOf(status as (typeof DISPATCH_STATUSES)[number] | (typeof DISPATCH_STATUSES)[number][] | undefined),
    courierId: listOf(courierId as string | string[] | undefined),
    mode: listOf(mode as (typeof DISPATCH_MODES)[number] | (typeof DISPATCH_MODES)[number][] | undefined),
  };
}

const actor = (c: Context) => actorOf(requireAuthContext(c as never).user);

function reportKey(c: Context) {
  const key = c.req.param('key');
  const parsed = z.enum(REPORT_KEYS).safeParse(key);
  if (!parsed.success) throw notFound('Report');
  return parsed.data;
}

export function reportRoutes(r: SecureRouter) {
  r.get('/dashboard', policy.page('dashboard'), async (c) =>
    c.json(await c.var.services.dashboard.get(requireAuthContext(c as never).permissions)),
  );

  r.get('/reports/:key', policy.page('reports'), async (c) =>
    c.json(await c.var.services.reports.build(reportKey(c), filtersOf(parseQuery(c, filterQuery)))),
  );

  r.get('/reports/:key/export', policy.page('reports', 'export'), async (c) => {
    const key = reportKey(c);
    const { format, table, ...rest } = parseQuery(c, exportQuery);
    const filters = filtersOf(rest);
    const file = await c.var.services.reports.export(actor(c), key, filters, format, table);
    return c.body(file.bytes as Uint8Array<ArrayBuffer>, 200, {
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.fileName}"`,
      'Cache-Control': 'no-store',
    });
  });

  r.get('/reports/:key/print', policy.page('reports', 'print'), async (c) =>
    c.json(await c.var.services.reports.printPayload(actor(c), reportKey(c), filtersOf(parseQuery(c, filterQuery)))),
  );
}
