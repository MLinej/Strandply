import { z } from 'zod';
import { policy, requireAuthContext } from '../../../auth/guards';
import type { SecureRouter } from '../../../auth/secure-router';
import { parseJson } from '../../../lib/validate';
import { idParam } from './params';
import { permissionSetBody } from './role-permissions';

const teamBody = z.object({
  name: z.string().trim().min(2).max(60).transform((s) => s.replace(/\s+/g, ' ')),
  managerId: z.string().max(64).nullish().transform((v) => v || null),
  memberIds: z.array(z.string().max(64)).max(500).default([]),
});
const teamPatch = z.object({
  name: teamBody.shape.name.optional(),
  managerId: z.string().max(64).nullable().optional(),
  memberIds: z.array(z.string().max(64)).max(500).optional(),
});
const permissionsBody = z.object({ permissions: permissionSetBody.nullable() });

/** Teams, and permissions per user. A team's manager reaches the first and the last two for their own team (checked in the service). */
export function teamRoutes(r: SecureRouter) {
  r.get('/teams', policy.authenticated(), async (c) => c.json(await c.var.services.teams.list(requireAuthContext(c))));

  r.post('/teams', policy.page('users', 'edit'), async (c) => c.json(await c.var.services.teams.create(requireAuthContext(c), await parseJson(c, teamBody)), 201));

  r.patch('/teams/:id', policy.page('users', 'edit'), async (c) => c.json(await c.var.services.teams.update(requireAuthContext(c), idParam(c), await parseJson(c, teamPatch))));

  r.delete('/teams/:id', policy.page('users', 'delete'), async (c) => {
    await c.var.services.teams.remove(requireAuthContext(c), idParam(c));
    return c.body(null, 204);
  });

  r.get('/users/:id/permissions', policy.authenticated(), async (c) => c.json(await c.var.services.teams.getPermissions(requireAuthContext(c), idParam(c))));

  r.put('/users/:id/permissions', policy.authenticated(), async (c) => {
    const { permissions } = await parseJson(c, permissionsBody);
    return c.json(await c.var.services.teams.setPermissions(requireAuthContext(c), idParam(c), permissions));
  });
}
