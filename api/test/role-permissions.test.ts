import { readFileSync } from 'node:fs';
import { buildSeed } from '../src/seed';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, FULL_PERMISSIONS, LOCKED_ROLES, normalizePermissionSet, BUILTIN_ROLES, type PermissionSet } from '../src/domain/access';
import { makeTestApp, passwordFor, testClock } from './helpers';

const RP = '/api/sampletrack/role-permissions';

describe('role permissions', () => {
  it('lists every role; superadmin is locked with full permissions', async () => {
    const t = await makeTestApp();
    const { rows } = await (await t.request('GET', RP, { cookie: await t.login('admin') })).json();
    expect(rows.map((r: { role: string }) => r.role)).toEqual(['superadmin', 'admin', 'dispatch', 'marketing', 'management']);
    expect(rows[0]).toMatchObject({ locked: true, permissions: FULL_PERMISSIONS });
    expect(rows[2].permissions).toEqual(DEFAULT_ROLE_PERMISSIONS.dispatch);
  });

  it('the superadmin row cannot be edited', async () => {
    const t = await makeTestApp();
    const res = await t.request('PUT', `${RP}/superadmin`, {
      cookie: await t.login('superadmin'),
      body: { pages: [], actions: [], widgets: [] },
    });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe('role_locked');
  });

  it('admin can view but not edit or reset', async () => {
    const t = await makeTestApp();
    const admin = await t.login('admin');
    expect((await t.request('PUT', `${RP}/dispatch`, { cookie: admin, body: { pages: [], actions: [], widgets: [] } })).status).toBe(403);
    expect((await t.request('POST', `${RP}/reset`, { cookie: admin })).status).toBe(403);
  });

  it('a change applies on the user’s very next request', async () => {
    const t = await makeTestApp();
    const su = await t.login('superadmin');
    const marketing = await t.login('marketing');
    expect((await t.request('GET', '/api/sampletrack/users', { cookie: marketing })).status).toBe(403);

    await t.request('PUT', `${RP}/marketing`, { cookie: su, body: { pages: ['users'], actions: [], widgets: [] } });
    expect((await t.request('GET', '/api/sampletrack/users', { cookie: marketing })).status).toBe(200);
    const me = await (await t.request('GET', '/api/me', { cookie: marketing })).json();
    expect(me.permissions).toEqual({ pages: ['users'], actions: [], widgets: [] });
  });

  it('other instances pick up a change once their short cache expires', async () => {
    const clock = testClock();
    const a = await makeTestApp({ clock, config: { permissionCacheMs: 5000 } });
    const b = await makeTestApp({ clock, data: a.data, config: { permissionCacheMs: 5000 } });
    const marketingOnB = await b.login('marketing');
    expect((await b.request('GET', '/api/sampletrack/users', { cookie: marketingOnB })).status).toBe(403); // B caches now

    await a.request('PUT', `${RP}/marketing`, { cookie: await a.login('superadmin'), body: { pages: ['users'], actions: [], widgets: [] } });
    expect((await b.request('GET', '/api/sampletrack/users', { cookie: marketingOnB })).status).toBe(403); // stale cache
    clock.advance(5000);
    expect((await b.request('GET', '/api/sampletrack/users', { cookie: marketingOnB })).status).toBe(200);
  });

  it('validates keys and normalises order and duplicates', async () => {
    const t = await makeTestApp();
    const su = await t.login('superadmin');
    const bad = await t.request('PUT', `${RP}/dispatch`, { cookie: su, body: { pages: ['nope'], actions: [], widgets: [] } });
    expect(bad.status).toBe(422);
    const unknownRole = await t.request('PUT', `${RP}/janitor`, { cookie: su, body: { pages: [], actions: [], widgets: [] } });
    expect(unknownRole.status).toBe(404);
    const ok = await (
      await t.request('PUT', `${RP}/dispatch`, {
        cookie: su,
        body: { pages: ['users', 'dashboard', 'users'], actions: ['print', 'edit'], widgets: [] },
      })
    ).json();
    expect(ok.permissions).toEqual({ pages: ['dashboard', 'users'], actions: ['edit', 'print'], widgets: [] });
  });

  it('reset restores the defaults', async () => {
    const t = await makeTestApp();
    const su = await t.login('superadmin');
    await t.request('PUT', `${RP}/dispatch`, { cookie: su, body: { pages: [], actions: [], widgets: [] } });
    const { rows } = await (await t.request('POST', `${RP}/reset`, { cookie: su })).json();
    expect(rows.find((r: { role: string }) => r.role === 'dispatch').permissions).toEqual(DEFAULT_ROLE_PERMISSIONS.dispatch);
  });

  it('every change and reset is logged with a readable diff', async () => {
    const t = await makeTestApp();
    const su = await t.login('superadmin');
    await t.request('PUT', `${RP}/dispatch`, {
      cookie: su,
      body: { pages: ['dashboard', 'dispatch', 'tracking', 'couriers', 'notifications', 'reports', 'transport_dashboard', 'transport_freight'], actions: ['edit'], widgets: ['total'] },
    });
    await t.request('POST', `${RP}/reset`, { cookie: su });
    const { rows } = await t.data.repos.activity.list({ filters: { action: 'PermissionChange' }, sort: 'createdAt' });
    expect(rows.map((r) => r.details)).toEqual([
      'Updated Dispatch Dept permissions: +pages: reports; -actions: print; -widgets: delivered, delayed',
      'Reset the built-in role permissions to defaults',
    ]);
    expect(rows[0]).toMatchObject({ userName: 'Superadmin User', userRole: 'Super Admin', entityId: 'dispatch' });
  });
});

describe('custom roles', () => {
  const R = '/api/sampletrack/roles';

  it('a Super Admin adds a role (empty or copied), users can be given it, and it grants only its permissions', async () => {
    const t = await makeTestApp();
    const su = await t.login('superadmin');
    const add = await t.request('POST', R, { cookie: su, body: { label: '  Stores   Team ' } });
    expect(add.status).toBe(201);
    expect(await add.json()).toMatchObject({ role: 'stores_team', label: 'Stores Team', builtIn: false, locked: false, userCount: 0, permissions: { pages: [], actions: [], widgets: [] } });

    const copy = await (await t.request('POST', R, { cookie: su, body: { label: 'Dispatch Helpers', copyFrom: 'dispatch' } })).json();
    expect(copy.permissions).toEqual(DEFAULT_ROLE_PERMISSIONS.dispatch);

    const { rows } = await (await t.request('GET', RP, { cookie: su })).json();
    expect(rows.map((r: { role: string }) => r.role)).toEqual(['superadmin', 'admin', 'dispatch', 'marketing', 'management', 'dispatch_helpers', 'stores_team']);

    // Give it the reports page, create a user with it, and sign in as them.
    await t.request('PUT', `${RP}/stores_team`, { cookie: su, body: { pages: ['dashboard', 'reports'], actions: [], widgets: [] } });
    const user = await t.request('POST', '/api/sampletrack/users', {
      cookie: su,
      body: { username: 'storeguy', name: 'Store Guy', role: 'stores_team', password: passwordFor('storeguy') },
    });
    expect(user.status).toBe(201);
    expect((await user.json()).roleLabel).toBe('Stores Team');
    const sg = await t.login('storeguy');
    const me = await (await t.request('GET', '/api/me', { cookie: sg })).json();
    expect(me).toMatchObject({ role: 'stores_team', roleLabel: 'Stores Team', isSuperadmin: false, permissions: { pages: ['dashboard', 'reports'] } });
    expect(me.erp.permissions).not.toContain('*');
    expect((await t.request('GET', '/api/sampletrack/reports/pending', { cookie: sg })).status).toBe(200);
    expect((await t.request('GET', '/api/sampletrack/users', { cookie: sg })).status).toBe(403);
    expect((await t.request('GET', '/api/sampletrack/users/stats', { cookie: su })).status).toBe(200);
  });

  it('names must be unique (case and spaces ignored) and 2–40 characters; unknown roles are refused', async () => {
    const t = await makeTestApp();
    const su = await t.login('superadmin');
    expect((await t.request('POST', R, { cookie: su, body: { label: 'dispatch  dept' } })).status).toBe(422); // a built-in name
    expect((await t.request('POST', R, { cookie: su, body: { label: 'X' } })).status).toBe(422);
    expect((await t.request('POST', R, { cookie: su, body: { label: 'Accounts', copyFrom: 'ghost' } })).status).toBe(422);
    // A name that slugs to a built-in key gets a different key.
    const admin2 = await (await t.request('POST', R, { cookie: su, body: { label: 'Admin!' } })).json();
    expect(admin2.role).toBe('admin_2');
    const bad = await t.request('POST', '/api/sampletrack/users', { cookie: su, body: { username: 'x1', name: 'X One', role: 'ghost', password: passwordFor('x1') } });
    expect(bad.status).toBe(422);
  });

  it('rename keeps the key; built-in roles cannot be renamed or deleted; a role in use cannot be deleted', async () => {
    const t = await makeTestApp();
    const su = await t.login('superadmin');
    await t.request('POST', R, { cookie: su, body: { label: 'Accounts' } });
    const renamed = await t.request('PATCH', `${R}/accounts`, { cookie: su, body: { label: 'Accounts Team' } });
    expect(await renamed.json()).toMatchObject({ role: 'accounts', label: 'Accounts Team' });
    expect((await t.request('PATCH', `${R}/dispatch`, { cookie: su, body: { label: 'Shipping' } })).status).toBe(403);
    expect((await t.request('DELETE', `${R}/marketing`, { cookie: su })).status).toBe(403);

    await t.request('POST', '/api/sampletrack/users', { cookie: su, body: { username: 'acc1', name: 'Acc One', role: 'accounts', password: passwordFor('acc1') } });
    const inUse = await t.request('DELETE', `${R}/accounts`, { cookie: su });
    expect(inUse.status).toBe(409);
    expect((await inUse.json()).error.code).toBe('role_in_use');

    const { rows: users } = await (await t.request('GET', '/api/sampletrack/users?role=accounts', { cookie: su })).json();
    await t.request('PATCH', `/api/sampletrack/users/${users[0].id}`, { cookie: su, body: { role: 'dispatch' } });
    expect((await t.request('DELETE', `${R}/accounts`, { cookie: su })).status).toBe(204);
    const { rows } = await (await t.request('GET', RP, { cookie: su })).json();
    expect(rows.map((r: { role: string }) => r.role)).not.toContain('accounts');
    expect((await t.request('PUT', `${RP}/accounts`, { cookie: su, body: { pages: [], actions: [], widgets: [] } })).status).toBe(404);

    const log = await t.data.repos.activity.list({ filters: { entityType: 'role_permissions' }, sort: 'createdAt' });
    // Same timestamp (frozen test clock), so compare without order.
    expect(log.rows.map((r) => r.details).sort()).toEqual(['Added role Accounts', 'Deleted role Accounts Team', 'Renamed role Accounts to Accounts Team']);
  });

  it('only a Super Admin can add, rename or delete roles', async () => {
    const t = await makeTestApp();
    const admin = await t.login('admin');
    expect((await t.request('POST', R, { cookie: admin, body: { label: 'Accounts' } })).status).toBe(403);
  });
});

// The PostgreSQL reference data (db/migrations/0002_reference_data.sql) must hold exactly the code's defaults.
// The file is parsed, never executed.
const referenceSql = () => readFileSync(new URL('../../db/migrations/0002_reference_data.sql', import.meta.url), 'utf8');
const sqlString = (s: string) => s.replace(/''/g, "'");

describe('SQL seed stays in sync with the code defaults', () => {
  it('0002_reference_data.sql seeds exactly DEFAULT_ROLE_PERMISSIONS and the locked roles', () => {
    const rows = [...referenceSql().matchAll(/^\s+\('(\w+)', '(\{.*\})', (true|false), NULL, NULL, NULL\)[,;]$/gm)].map(
      (m) => [m[1]!, normalizePermissionSet(JSON.parse(sqlString(m[2]!)) as PermissionSet), m[3] === 'true'] as const,
    );
    // Later migrations grant keys added since (applied migrations can't be edited): 0014 gives admins party_master.
    const granted = rows.map(([role, set, locked]) => [role, role === 'superadmin' || role === 'admin' ? normalizePermissionSet({ ...set, actions: [...set.actions, 'party_master'] }) : set, locked] as const);
    expect(readFileSync(new URL('../../db/migrations/0014_party_master.sql', import.meta.url), 'utf8')).toMatch(/WHERE role IN \('superadmin', 'admin'\) AND NOT \(permissions -> 'actions'\) \? 'party_master'/);
    expect(granted).toEqual(BUILTIN_ROLES.map((r) => [r, DEFAULT_ROLE_PERMISSIONS[r], LOCKED_ROLES.includes(r)]));
  });
});

describe('settings seed stays in sync', () => {
  it('0002_reference_data.sql seeds exactly the production settings (no demo values)', () => {
    const rows = Object.fromEntries([...referenceSql().matchAll(/^\s+\('([a-z_.]+)', '((?:[^']|'')*)', NULL, NULL\)[,;]$/gm)].map((m) => [m[1], JSON.parse(sqlString(m[2]!))]));
    expect(rows).toEqual(Object.fromEntries(buildSeed({ devUsers: false }).settings.map((s) => [s.key, s.value])));
  });
});
