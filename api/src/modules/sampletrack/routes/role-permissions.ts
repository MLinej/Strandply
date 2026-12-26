import { z } from 'zod';
import { ACTION_KEYS, PAGE_KEYS, ROLE_KEY_RE, WIDGET_KEYS } from '../../../domain/access';
import { policy, requireAuthContext } from '../../../auth/guards';
import { SecureRouter } from '../../../auth/secure-router';
import { notFound } from '../../../lib/errors';
import { parseJson } from '../../../lib/validate';
import { actorOf } from '../actor';

export const permissionSetBody = z.object({
  pages: z.array(z.enum(PAGE_KEYS)),
  actions: z.array(z.enum(ACTION_KEYS)),
  widgets: z.array(z.enum(WIDGET_KEYS)),
});

const newRoleBody = z.object({
  label: z.string().trim().min(2).max(40),
  copyFrom: z.string().regex(ROLE_KEY_RE).nullish(),
});
const renameBody = z.object({ label: z.string().trim().min(2).max(40) });

function roleParam(role: string | undefined) {
  if (!role || !ROLE_KEY_RE.test(role)) throw notFound('Role');
  return role;
}

/** The roles and the role × permission matrix. Viewable with the Users page; only a superadmin can change them. */
export function rolePermissionRoutes(r: SecureRouter) {
  r.get('/role-permissions', policy.page('users'), async (c) => {
    return c.json({ rows: await c.var.services.permissions.listAll() });
  });

  r.put('/role-permissions/:role', policy.superadmin(), async (c) => {
    const role = roleParam(c.req.param('role'));
    const body = await parseJson(c, permissionSetBody);
    const actor = actorOf(requireAuthContext(c).user);
    return c.json(await c.var.services.permissions.update(actor, role, body));
  });

  r.post('/roles', policy.superadmin(), async (c) => {
    const body = await parseJson(c, newRoleBody);
    const actor = actorOf(requireAuthContext(c).user);
    return c.json(await c.var.services.permissions.create(actor, body), 201);
  });

  r.patch('/roles/:role', policy.superadmin(), async (c) => {
    const role = roleParam(c.req.param('role'));
    const { label } = await parseJson(c, renameBody);
    const actor = actorOf(requireAuthContext(c).user);
    return c.json(await c.var.services.permissions.rename(actor, role, label));
  });

  r.delete('/roles/:role', policy.superadmin(), async (c) => {
    const role = roleParam(c.req.param('role'));
    await c.var.services.permissions.remove(actorOf(requireAuthContext(c).user), role);
    return c.body(null, 204);
  });

  r.post('/role-permissions/reset', policy.superadmin(), async (c) => {
    const actor = actorOf(requireAuthContext(c).user);
    return c.json({ rows: await c.var.services.permissions.resetToDefaults(actor) });
  });
}
