import { z } from 'zod';
import { policy, requireAuthContext } from '../../../auth/guards';
import type { SecureRouter } from '../../../auth/secure-router';
import { parseJson, parseQuery } from '../../../lib/validate';
import { actorOf } from '../actor';

const MAX = 999_999;
const resetBody = z.object({ next: z.number('Enter a number').int('Use a whole number').min(1, 'Use 1 or more').max(MAX, 'Too large') });
const renumberBody = z.object({ changes: z.number().int().min(1, 'Nothing to change') });
const previewQuery = z.object({ from: z.coerce.number().int().min(1).max(MAX) });

/** Admin → Number series. */
export function numberingRoutes(r: SecureRouter) {
  r.get('/settings/numbering', policy.page('settings'), async (c) => c.json({ rows: await c.var.services.numbering.list() }));
  r.get('/settings/numbering/:key/preview', policy.page('settings', 'edit'), async (c) => c.json(await c.var.services.numbering.preview(c.req.param('key')!, parseQuery(c, previewQuery).from)));
  r.get('/settings/numbering/:key/renumber', policy.page('settings', 'edit'), async (c) => c.json(await c.var.services.numbering.renumberPlan(c.req.param('key')!)));
  r.post('/settings/numbering/:key/renumber', policy.page('settings', 'edit'), async (c) => {
    const { changes } = await parseJson(c, renumberBody);
    return c.json(await c.var.services.numbering.renumber(actorOf(requireAuthContext(c).user), c.req.param('key')!, changes));
  });
  r.put('/settings/numbering/:key', policy.page('settings', 'edit'), async (c) => {
    const { next } = await parseJson(c, resetBody);
    return c.json(await c.var.services.numbering.reset(actorOf(requireAuthContext(c).user), c.req.param('key')!, next));
  });
}
