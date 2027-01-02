import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PublicUser, RolePermissionsView, TeamView, UserPermissionsView } from '@contracts/admin';
import { SessionProvider, type SessionUser } from '@/app/session';
import { ToastProvider } from '@/components/ui';
import { routes } from '@/router';

const ALL = { actions: ['edit', 'delete', 'approve', 'print', 'export', 'dashboard_full'], widgets: [] };
const admin: SessionUser = {
  id: 'u-admin',
  code: 'admin',
  name: 'Rahul Admin',
  role: 'Admin',
  scopeNote: 'All modules',
  firms: ['llp'],
  permissions: ['*'],
  st: { pages: [], ...ALL },
};
const superadmin: SessionUser = { ...admin, id: 'u-super', name: 'Super Admin', isSuperadmin: true };
const management: SessionUser = {
  ...admin,
  id: 'u-mgmt',
  role: 'Management',
  permissions: ['samples.view', 'samples.dashboard', 'samples.reports'],
  st: { pages: ['dashboard', 'reports'], actions: ['print', 'export'], widgets: ['total', 'pending'] },
};

const user = (over: Partial<PublicUser>): PublicUser => ({
  id: 'u1',
  username: 'marketing',
  name: 'Ankit Marketing',
  email: null,
  phone: null,
  department: null,
  role: 'marketing',
  roleLabel: 'Marketing',
  status: 'Active',
  viewLevel: 'organisation',
  teamId: null,
  ownPermissions: false,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
  ...over,
});
const perms = (role: RolePermissionsView['role'], pages: string[], locked = false): RolePermissionsView => ({
  role,
  label: role,
  locked,
  builtIn: true,
  userCount: 0,
  permissions: { pages, actions: [], widgets: [] },
  updatedAt: null,
  updatedBy: null,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const team: TeamView = { id: 't1', name: 'Marketing', managerId: 'u-mgr', managerName: 'Meena Manager', manager: user({ id: 'u-mgr', username: 'meena', name: 'Meena Manager', viewLevel: 'team', ownPermissions: false }), members: [user({ viewLevel: 'user', teamId: 't1' })], updatedAt: '2026-10-01T00:00:00Z' };
/** Meena may give requests, parties and edit; Ankit also has the settings page, which she can't touch. */
const ankit: UserPermissionsView = {
  user: team.members[0]!,
  permissions: { pages: ['requests', 'settings'], actions: ['edit'], widgets: [] },
  role: { pages: ['requests', 'parties'], actions: ['edit'], widgets: [] },
  own: true,
  grantable: { pages: ['requests', 'parties'], actions: ['edit'], widgets: [] },
  locked: null,
};

function fakeApi({ canManage = true } = {}) {
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.startsWith('/api/sampletrack/users/stats')) return json({ total: 1, active: 1, inactive: 0, byRole: { superadmin: 0, admin: 0, dispatch: 0, marketing: 1, management: 0 } });
    if (url.startsWith('/api/sampletrack/users?')) return json({ rows: [user({})], total: 1 });
    if (url === '/api/sampletrack/users/u1/toggle-status') return json(user({ status: 'Inactive' }));
    if (url === '/api/sampletrack/teams' && method === 'GET') return json({ rows: [team], canManage });
    if (url === '/api/sampletrack/users/u1/permissions') return json(method === 'PUT' ? { ...ankit, permissions: JSON.parse(String(init!.body)).permissions } : ankit);
    if (url === '/api/sampletrack/users' && method === 'POST') return json(user({ id: 'u1', name: 'New Person' }), 201);
    if (url === '/api/sampletrack/role-permissions' && method === 'GET')
      return json({ rows: [perms('superadmin', [], true), perms('marketing', ['dashboard'])] });
    if (url.startsWith('/api/sampletrack/role-permissions/')) return json(perms('marketing', JSON.parse(String(init!.body)).pages));
    if (url === '/api/sampletrack/dashboard')
      return json({
        asOf: '2026-10-02', full: false, widgets: {}, visibleWidgets: [],
        recentDispatches: [{ id: 'd1', dspNo: 'DSP-0001', partyName: 'Gujarat Furniture Works', partyCity: 'Rajkot', status: 'Delivered' }],
        pendingRequests: [{ id: 'r1', reqNo: 'REQ-0001', partyName: 'Pune Traders', date: '2026-10-01', priority: 'Normal' }],
      });
    if (url.startsWith('/api/sampletrack/settings/numbering')) {
      const row = { key: 'chipping', module: 'Production', label: 'Chipping report', next: 17, nextNo: 'CHR-0017', restarts: null, period: null, keepsDeleted: false, canRenumber: true };
      if (url.endsWith('/renumber')) return json({ total: 3, changes: [{ id: 'c2', date: '2026-04-10', oldNo: 'CHR-0026', newNo: 'CHR-0002' }, { id: 'c3', date: '2026-04-12', oldNo: 'CHR-0027', newNo: 'CHR-0003' }], nextNo: 'CHR-0004' });
      if (init?.method === 'PUT') return json({ ...row, next: 3, nextNo: 'CHR-0003' });
      return json(url.includes('/preview') ? { askedNo: 'CHR-0001', nextNo: 'CHR-0003', next: 3 } : { rows: [row] });
    }
    if (url === '/api/sampletrack/badges') return json({});
    return json({ rows: [], total: 0 });
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}
const calls = (fn: ReturnType<typeof fakeApi>, method: string) =>
  fn.mock.calls.filter((c) => ((c as unknown[])[1] as RequestInit | undefined)?.method === method).map((c) => ({ url: String(c[0]), body: (c as unknown[])[1] as RequestInit }));

function renderAt(path: string, who: SessionUser) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <SessionProvider user={who}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </SessionProvider>
    </QueryClientProvider>,
  );
  return router;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Users page', () => {
  it('checks the password before calling the API, and only a Super Admin can hand out Super Admin', async () => {
    const fetchFn = fakeApi();
    renderAt('/admin/users', admin);
    fireEvent.click(await screen.findByRole('button', { name: 'Add user' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add user' });
    fireEvent.change(within(dialog).getByLabelText('Full name'), { target: { value: 'New Person' } });
    fireEvent.change(within(dialog).getByLabelText('Username'), { target: { value: 'newp' } });
    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add user' }));
    expect(await within(dialog).findByText('At least 8 characters')).toBeTruthy();
    expect(calls(fetchFn, 'POST')).toHaveLength(0);
    const roles = [...(within(dialog).getByLabelText('Role') as HTMLSelectElement).options].map((o) => o.value);
    expect(roles).not.toContain('superadmin');
  });

  it('a row-menu action doesn’t also open the row', async () => {
    const fetchFn = fakeApi();
    renderAt('/admin/users', admin);
    fireEvent.click(await screen.findByRole('button', { name: 'Actions for Ankit Marketing' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Deactivate' }));
    await waitFor(() => expect(calls(fetchFn, 'POST').map((c) => c.url)).toContain('/api/sampletrack/users/u1/toggle-status'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('View levels, teams and own permissions', () => {
  it('a new user gets a view level and a team, then their permissions', async () => {
    const fetchFn = fakeApi();
    renderAt('/admin/users', admin);
    fireEvent.click(await screen.findByRole('button', { name: 'Add user' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add user' });
    fireEvent.change(within(dialog).getByLabelText('Full name'), { target: { value: 'New Person' } });
    fireEvent.change(within(dialog).getByLabelText('Username'), { target: { value: 'newp' } });
    fireEvent.change(within(dialog).getByLabelText('Password'), { target: { value: 'long-enough' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Team' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add and set permissions' }));
    expect(await within(dialog).findByText('Pick the team whose records they see')).toBeTruthy();
    expect(calls(fetchFn, 'POST')).toHaveLength(0);
    fireEvent.change(within(dialog).getByLabelText('Team', { selector: 'select' }), { target: { value: 't1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add and set permissions' }));
    await waitFor(() => expect(calls(fetchFn, 'POST')).toHaveLength(1));
    expect(JSON.parse(String(calls(fetchFn, 'POST')[0]!.body.body))).toMatchObject({ viewLevel: 'team', teamId: 't1' });
    expect(await screen.findByRole('dialog', { name: 'Ankit Marketing’s permissions' })).toBeTruthy();
  });

  it('an admin opens the manager’s permissions from the team; the manager has no button for their own', async () => {
    const fetchFn = fakeApi();
    renderAt('/admin/teams', admin);
    fireEvent.click(await screen.findByRole('button', { name: 'Permissions of Meena Manager' }));
    await waitFor(() => expect(fetchFn.mock.calls.some(([u]) => String(u) === '/api/sampletrack/users/u-mgr/permissions')).toBe(true));
    cleanup();
    renderAt('/admin/teams', { ...admin, id: 'u-mgr' });
    await screen.findByText('(you)');
    expect(screen.queryByRole('button', { name: 'Permissions of Meena Manager' })).toBeNull();
  });

  it('a manager sees their team and changes only what they have themselves', async () => {
    const fetchFn = fakeApi({ canManage: false });
    renderAt('/admin/teams', { ...management, id: 'u-mgr', permissions: ['admin.view', 'admin.teams'] });
    fireEvent.click(await screen.findByRole('button', { name: 'Permissions of Ankit Marketing' }));
    expect(screen.queryByRole('button', { name: 'Add team' })).toBeNull();
    const dialog = await screen.findByRole('dialog', { name: 'Ankit Marketing’s permissions' });
    const box = (name: string) => within(dialog).getByRole('checkbox', { name }) as HTMLInputElement;
    await within(dialog).findByRole('checkbox', { name: 'Settings' });
    expect([box('Settings').checked, box('Settings').disabled]).toEqual([true, true]);
    fireEvent.click(box('Sample requests'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Same as Marketing' }));
    expect([box('Sample requests').checked, box('Parties').checked, box('Settings').checked]).toEqual([true, true, true]);
    fireEvent.click(box('Add and edit'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save permissions' }));
    await waitFor(() => expect(calls(fetchFn, 'PUT')).toHaveLength(1));
    const sent = JSON.parse(String(calls(fetchFn, 'PUT')[0]!.body.body)).permissions;
    expect([...sent.pages].sort()).toEqual(['parties', 'requests', 'settings']);
    expect(sent.actions).toEqual([]);
  });
});

describe('Number series page', () => {
  it('resets a number, saying first when the asked one is in use', async () => {
    const fetchFn = fakeApi();
    renderAt('/admin/numbers', admin);
    fireEvent.click(await screen.findByRole('button', { name: 'Reset Chipping report number' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reset Chipping report number' });
    expect((await within(dialog).findByRole('status')).textContent).toContain('CHR-0001 is already in use, so the next one will be CHR-0003');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset number' }));
    await waitFor(() => expect(calls(fetchFn, 'PUT')).toHaveLength(1));
    const put = calls(fetchFn, 'PUT')[0]!;
    expect([put.url, JSON.parse(String(put.body.body))]).toEqual(['/api/sampletrack/settings/numbering/chipping', { next: 1 }]);
  });

  it('renumbers saved records only after showing every change', async () => {
    const fetchFn = fakeApi();
    renderAt('/admin/numbers', admin);
    fireEvent.click(await screen.findByRole('button', { name: 'Renumber Chipping report by date' }));
    const dialog = await screen.findByRole('dialog', { name: 'Renumber Chipping report by date' });
    expect((await within(dialog).findByText('CHR-0026')).closest('tr')!.textContent).toContain('CHR-0002');
    expect(calls(fetchFn, 'POST')).toHaveLength(0);
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Change 2 numbers' }));
    await waitFor(() => expect(calls(fetchFn, 'POST')).toHaveLength(1));
    const post = calls(fetchFn, 'POST')[0]!;
    expect([post.url, JSON.parse(String(post.body.body))]).toEqual(['/api/sampletrack/settings/numbering/chipping/renumber', { changes: 2 }]);
  });
});

describe('Roles & permissions page', () => {
  it('is read-only for an Admin', async () => {
    fakeApi();
    renderAt('/admin/roles', admin);
    const box = await screen.findByRole('checkbox', { name: 'marketing: Reports' });
    expect((box as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull();
  });

  it('a Super Admin saves only the changed role; the Super Admin column stays locked', async () => {
    const fetchFn = fakeApi();
    renderAt('/admin/roles', superadmin);
    const locked = (await screen.findByRole('checkbox', { name: 'superadmin: Reports' })) as HTMLInputElement;
    expect(locked.checked && locked.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'marketing: Reports' }));
    const save = screen.getByRole('button', { name: 'Save (1)' });
    fireEvent.click(save);
    await waitFor(() => expect(calls(fetchFn, 'PUT')).toHaveLength(1));
    const put = calls(fetchFn, 'PUT')[0]!;
    expect(put.url).toBe('/api/sampletrack/role-permissions/marketing');
    expect(JSON.parse(String(put.body.body)).pages).toEqual(['dashboard', 'reports']);
  });
});

describe('Samples dashboard', () => {
  it('lists rows as plain text for a role that can’t open the target pages', async () => {
    fakeApi();
    renderAt('/samples/dashboard', management);
    const dsp = await screen.findByText('DSP-0001');
    expect(dsp.closest('a')).toBeNull();
    expect(screen.getByText('REQ-0001').closest('a')).toBeNull();
  });
});
