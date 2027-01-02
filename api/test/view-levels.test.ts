// View levels, teams and per-user permissions: whose Samples, CRM, Sales and Complaints records each user sees, and who
// may set what for whom.
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import type { TeamsView, UserPermissionsView } from '../src/contracts/admin';
import { REPORT_DEFS } from '../src/contracts/sales';
import { REPORT_KEYS } from '../src/contracts/sampletrack';
import { FULL_PERMISSIONS, type PermissionSet, type Role } from '../src/domain/access';
import type { ViewLevel } from '../src/repos';
import { METHODS, SCOPED_REPOS, type ScopedRepo } from '../src/repos/scoped';
import { makeTestApp, passwordFor, type TestAppOptions } from './helpers';

const ST = '/api/sampletrack';

/**
 * Marketing team: Suresh Kumar and Kaushik Kothari (salesmen, own records only), managed by Meena (team level).
 * Suresh is the salesperson of crc-a, crl-a, crl-b, op-1, qt-1, l-1, cmp-a and cmp-c in the fixtures; Kaushik of the rest.
 */
async function world(opts: TestAppOptions = {}) {
  const t = await makeTestApp(opts);
  const su = await t.login('superadmin');
  const user = async (username: string, name: string, viewLevel: ViewLevel, teamId: string | null, role: Role = 'marketing') => {
    const res = await t.request('POST', `${ST}/users`, { cookie: su, body: { username, name, role, password: passwordFor(username), viewLevel, teamId } });
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const teamRes = await t.request('POST', `${ST}/teams`, { cookie: su, body: { name: 'Marketing' } });
  const teamId = ((await teamRes.json()) as { id: string }).id;
  const ids = {
    suresh: await user('suresh', 'Suresh Kumar', 'user', teamId),
    kaushik: await user('kaushik', 'Kaushik Kothari', 'user', teamId),
    meena: await user('meena', 'Meena Manager', 'team', teamId),
    outsider: await user('outsider', 'Olive Outside', 'user', null),
  };
  expect((await t.request('PATCH', `${ST}/teams/${teamId}`, { cookie: su, body: { managerId: ids.meena } })).status).toBe(200);
  const as = Object.fromEntries(await Promise.all(Object.keys(ids).map(async (u) => [u, await t.login(u)]))) as Record<keyof typeof ids, string>;
  const get = async <T = any>(cookie: string, path: string): Promise<T> => {
    const res = await t.request('GET', path, { cookie });
    if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    return (await res.json()) as T;
  };
  const rowIds = async (cookie: string, path: string) => (await get<{ rows: { id: string }[] }>(cookie, path)).rows.map((r) => r.id).sort();
  return { ...t, su, ids, teamId, as, get, rowIds, user };
}

/** Everyone in the test may open everything, so only the view level hides records. */
async function fullAccess(w: Awaited<ReturnType<typeof world>>, id: string) {
  expect((await w.request('PUT', `${ST}/users/${id}/permissions`, { cookie: w.su, body: { permissions: FULL_PERMISSIONS } })).status).toBe(200);
}

describe('scoped data layer', () => {
  it('knows what every method of every limited repo does', async () => {
    const t = await makeTestApp();
    const known = new Set<string>(Object.values(METHODS).flat());
    for (const k of Object.keys(SCOPED_REPOS) as ScopedRepo[]) {
      const names = new Set<string>();
      for (let o: object | null = t.data.repos[k]; o && o !== Object.prototype; o = Object.getPrototypeOf(o) as object | null) {
        for (const [n, d] of Object.entries(Object.getOwnPropertyDescriptors(o))) if (n !== 'constructor' && typeof d.value === 'function') names.add(n);
      }
      // Methods the classes use themselves (not on the repo interface).
      const inner = ['db', 'live', 'assertUnique', 'liveItems', 'join', 'strip', 'matching', 'spec', 'withItems', 'selectList', 'encode', 'writeChildren', 'flat', 'nest', 'assertNoUnique', 'toRow', 'fromRow'];
      expect([...names].filter((n) => !known.has(n) && !inner.includes(n)), k).toEqual([]);
    }
  });
});

describe('user level: only their own records', () => {
  it('lists and record pages of CRM', async () => {
    const w = await world();
    expect(await w.rowIds(w.as.suresh, '/api/crm/leads')).toEqual(['crl-a', 'crl-b']);
    // l-1 (a lost order of crc-b) is Suresh's, so its customer shows; the customer's other records don't.
    expect(await w.rowIds(w.as.suresh, '/api/crm/customers')).toEqual(['crc-a', 'crc-b']);
    expect(await w.rowIds(w.as.suresh, '/api/crm/opportunities')).toEqual(['op-1']);
    expect(await w.rowIds(w.as.suresh, '/api/crm/followups')).toEqual(['fu-1', 'fu-2']);
    expect(await w.rowIds(w.as.kaushik, '/api/crm/leads')).toEqual([]);
    // Kaushik's customer comes with everything about it, also what Suresh logged.
    expect(await w.rowIds(w.as.kaushik, '/api/crm/customers')).toEqual(['crc-b']);
    expect(await w.rowIds(w.as.kaushik, '/api/crm/lost')).toEqual(['l-1']);
    expect(await w.rowIds(w.as.outsider, '/api/crm/customers')).toEqual([]);
    expect((await w.request('GET', '/api/crm/customers/crc-a/360', { cookie: w.as.kaushik })).status).toBe(404);
    expect((await w.request('GET', '/api/crm/customers/crc-a/360', { cookie: w.as.suresh })).status).toBe(200);
    expect((await w.request('PATCH', '/api/crm/leads/crl-a', { cookie: w.as.kaushik, body: { remarks: 'mine now' } })).status).toBe(404);
    // A hidden customer can't be picked either.
    expect((await w.request('POST', '/api/crm/followups', { cookie: w.as.kaushik, body: { customerId: 'crc-a', type: 'Call', status: 'Pending' } })).status).toBe(422);
  });

  it('samples: entered by them or requested by them, with the dispatch of their request', async () => {
    const w = await world();
    await w.data.repos.requests.update('r1', { requestedByUserId: w.ids.suresh, updatedAt: '2026-10-01T09:00:00.000Z' });
    const dispatches = (await w.data.repos.dispatches.owners()).map((d) => d.id);
    await w.data.repos.dispatches.update(dispatches[0]!, { linkedRequestId: 'r1', updatedAt: '2026-10-01T09:00:00.000Z' });
    expect(await w.rowIds(w.as.suresh, `${ST}/requests`)).toEqual(['r1']);
    expect(await w.rowIds(w.as.kaushik, `${ST}/requests`)).toEqual([]);
    expect(await w.get(w.as.suresh, `${ST}/requests/pending-count`)).toEqual({ count: 1 });
    expect((await w.get(w.as.kaushik, `${ST}/badges`)).pendingRequests).toBe(0);
    expect(await w.rowIds(w.as.suresh, `${ST}/tracking`)).toEqual(dispatches);
    expect(await w.rowIds(w.as.kaushik, `${ST}/tracking`)).toEqual([]);
    expect((await w.request('GET', `${ST}/tracking/${dispatches[0]}`, { cookie: w.as.kaushik })).status).toBe(404);
    // The party of that request is visible because of it, and only that one.
    expect(await w.rowIds(w.as.suresh, `${ST}/parties`)).toEqual(['p-used']);
    expect(await w.rowIds(w.as.kaushik, `${ST}/parties`)).toEqual([]);
  });

  it('parties: those entered by them or assigned to them; the manager sees every party', async () => {
    const w = await world();
    expect(await w.rowIds(w.as.suresh, `${ST}/parties`)).toEqual([]);
    expect((await w.request('GET', `${ST}/parties/p-free`, { cookie: w.as.suresh })).status).toBe(404);
    expect((await w.request('GET', `${ST}/parties/p-free/profile`, { cookie: w.as.suresh })).status).toBe(404);
    expect((await w.get<unknown[]>(w.as.suresh, `${ST}/dispatches/party-options?q=PTY-0001`).then((r: any) => r.rows ?? r)).length).toBe(0);
    expect(await w.rowIds(w.as.meena, `${ST}/parties`)).toEqual(['p-free', 'p-used']);
    expect((await w.request('PATCH', `${ST}/parties/p-free`, { cookie: w.as.meena, body: { assignedUserId: w.ids.suresh } })).status).toBe(200);
    expect(await w.rowIds(w.as.suresh, `${ST}/parties`)).toEqual(['p-free']);
    expect(await w.rowIds(w.as.kaushik, `${ST}/parties`)).toEqual([]);
    const made = await w.request('POST', `${ST}/parties`, { cookie: w.as.kaushik, body: { name: 'Kaushik New Party', city: 'Surat', state: 'Gujarat', category: 'Dealer' } });
    expect(made.status).toBe(201);
    expect(await w.rowIds(w.as.kaushik, `${ST}/parties`)).toEqual([((await made.json()) as { id: string }).id]);
    // Handing a party on still answers with it, once.
    const gone = await w.request('PATCH', `${ST}/parties/p-free`, { cookie: w.as.suresh, body: { assignedUserId: w.ids.kaushik } });
    expect(gone.status).toBe(200);
    expect(await w.rowIds(w.as.suresh, `${ST}/parties`)).toEqual([]);
  });

  it('a duplicate of a hidden party is refused without naming it', async () => {
    const w = await world();
    const body = { name: 'Free Party', city: 'Rajkot', state: 'Gujarat', category: 'Dealer' };
    const exact = await w.request('POST', `${ST}/parties`, { cookie: w.as.suresh, body });
    expect(exact.status).toBe(409);
    const err = ((await exact.json()) as any).error;
    expect(err.code).toBe('duplicate_party');
    expect(err.message).toContain('PTY-0001');
    expect(err.message).toContain('Ask your manager');
    expect(err.details.exact[0]).toMatchObject({ code: 'PTY-0001', hidden: true, name: 'A party not assigned to you', city: null, gst: null, mobile: null });
    const check = await w.get(w.as.suresh, `${ST}/parties/check?name=Used%20Party&city=Rajkot&state=Gujarat`);
    expect(check.similar[0]).toMatchObject({ code: 'PTY-0002', hidden: true, city: null });
    expect(JSON.stringify(check)).not.toContain('Halvad');
    // The manager is told which one it is.
    const named = ((await (await w.request('POST', `${ST}/parties`, { cookie: w.as.meena, body })).json()) as any).error;
    expect(named.details.exact[0].name).toBe('Free Party');
    // The same through Sales, which would otherwise pick the hidden party up by its name.
    await fullAccess(w, w.ids.suresh);
    const sales = await w.request('POST', '/api/sales/customers', { cookie: w.as.suresh, body: { ...body, dealerType: 'Dealer', group: 'SUNDRY DEBTORS', creditDays: 0, creditLimitPaise: 0 } });
    expect(sales.status, await sales.clone().text()).toBe(409);
    expect(((await sales.json()) as any).error.code).toBe('party_hidden');
  });

  it('sales: their orders with the proforma and invoices; order balances still count every invoice', async () => {
    const w = await world();
    await fullAccess(w, w.ids.suresh);
    expect(await w.rowIds(w.as.suresh, '/api/sales/orders')).toEqual([]);
    await w.data.repos.salesOrders.update('so-1', { salesPerson: ' suresh  KUMAR', updatedAt: '2026-10-01T09:00:00.000Z' });
    expect(await w.rowIds(w.as.suresh, '/api/sales/orders')).toEqual(['so-1']);
    expect(await w.rowIds(w.as.suresh, '/api/sales/invoices')).toEqual(['inv-1', 'inv-2']);
    expect(await w.rowIds(w.as.suresh, '/api/sales/customers')).toEqual(['slc-g']);
    expect(await w.rowIds(w.as.suresh, '/api/sales/proformas')).toEqual([]);
    const list = await w.get(w.as.suresh, '/api/sales/orders');
    expect(list.total).toBe(1);
    expect(list.summary.count).toBe(1);
    expect(list.rows[0].progress[0].invoicedPcs).toBe(40);
    const fgAll = await w.get(w.su, '/api/sales/fg');
    expect(await w.get(w.as.suresh, '/api/sales/fg')).toEqual(fgAll);
    // An order for a party they can't see is refused.
    const res = await w.request('POST', '/api/sales/orders', { cookie: w.as.suresh, body: { firm: 'llp', date: '2026-10-01', billToId: 'slc-m', lines: [{ itemId: 'sli-1', pcs: 1, qtySqm: 2.9768, ratePaise: 1000 }] } });
    expect(res.status).toBe(422);
  });

  it('complaints: entered by them or with them as the salesman', async () => {
    const w = await world();
    expect(await w.rowIds(w.as.suresh, '/api/complaints/complaints')).toEqual(['cmp-a', 'cmp-c']);
    expect(await w.rowIds(w.as.kaushik, '/api/complaints/complaints')).toEqual(['cmp-b', 'cmp-d']);
    expect((await w.request('POST', '/api/complaints/complaints/cmp-b/status', { cookie: w.as.suresh, body: { status: 'Closed' } })).status).toBe(404);
    const meta = await w.get(w.as.outsider, '/api/complaints/meta');
    expect(meta.parties).toEqual([]);
    // Everyone who sees only their own or their team's records can be picked, exactly as their name is written.
    expect(meta.salesmen).toEqual(expect.arrayContaining(['Suresh Kumar', 'Olive Outside']));
  });

  it('notifications and logs are only about records they see', async () => {
    const w = await world();
    const made = await w.request('POST', `${ST}/requests`, { cookie: w.su, body: { partyId: 'p-free', items: [{ productName: 'OSB' }], requestedByUserId: w.ids.suresh } });
    expect(made.status, await made.clone().text()).toBe(201);
    const feed = async (c: string) => (await w.get<{ rows: { message: string }[] }>(c, `${ST}/notifications`)).rows.filter((n) => n.message.includes('Free Party')).length;
    expect(await feed(w.as.suresh)).toBe(1);
    expect(await feed(w.as.meena)).toBe(1);
    expect(await feed(w.as.kaushik)).toBe(0);
    expect(await w.get(w.as.kaushik, `${ST}/notifications/unread-count`)).toEqual({ count: 0 });
    expect(((await w.get(w.as.suresh, `${ST}/notifications/unread-count`)) as { count: number }).count).toBeGreaterThan(0);

    expect((await w.request('PATCH', '/api/crm/leads/crl-a', { cookie: w.su, body: { remarks: 'log me' } })).status).toBe(200);
    const log = async (c: string) => (await w.get<{ rows: { entityId: string | null }[] }>(c, '/api/crm/audit')).rows.map((r) => r.entityId);
    expect(await log(w.as.suresh)).toEqual(['crl-a']);
    expect(await log(w.as.kaushik)).toEqual([]);
  });

  /**
   * Every page that needs no id, opened with full permissions by someone who owns nothing: none of the fixtures'
   * customers, parties or document numbers may be anywhere in the answers, Excel files included.
   */
  it('no list, dashboard, report or export gives away a record that is not theirs', async () => {
    const w = await world();
    await fullAccess(w, w.ids.outsider);
    const secrets = ['Free Party', 'Used Party', 'GUJARAT TRADERS', 'MAHARASHTRA BOARDS', 'UNUSED PARTY', 'Alpha Ply', 'Beta Boards', 'Gamma Interiors', 'Patel Plywood', 'REQ-0001', 'REQ-0002', 'DSP-0001', 'SO/1/26-27', 'SO/2/26-27', 'PI/001/26-27', 'QT/26-27/0001', 'ORD/26-27/0001', 'CMP/26-27/', 'Rates shared'];
    const text = async (res: Response) => {
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return new TextDecoder().decode(bytes);
      const wb = XLSX.read(bytes, { type: 'array' });
      return wb.SheetNames.map((n) => XLSX.utils.sheet_to_csv(wb.Sheets[n]!)).join('\n');
    };
    const query: Record<string, string> = { '/api/sampletrack/dispatches/party-options': 'q=party', '/api/sampletrack/parties/check': 'name=Used%20Party&city=Halvad&state=Gujarat', '/api/crm/leads/duplicates': 'companyName=Alpha%20Ply&mobile=9825011111&city=Ahmedabad', '/api/complaints/party-invoices': 'customerId=slc-g' };
    const paths = w.routePolicies.filter((r) => r.method === 'GET' && !r.path.includes(':')).map((r) => r.path);
    for (const { id } of REPORT_DEFS) paths.push(`/api/sales/reports/${id}`, `/api/sales/reports/${id}/export`);
    for (const key of REPORT_KEYS) paths.push(`${ST}/reports/${key}`, `${ST}/reports/${key}/export`, `${ST}/reports/${key}/print`);
    const leaks: string[] = [];
    const refused: string[] = [];
    /** Customer pages the test failed to open (the other modules don't follow the view level). */
    const unchecked: string[] = [];
    let secretsSeenByAdmin = 0;
    for (const path of paths) {
      const url = `${path}?${query[path] ?? 'from=2026-04-01&to=2027-03-31&dateFrom=2026-01-01&dateTo=2027-01-01'}`;
      const [mine, admin] = [await w.request('GET', url, { cookie: w.as.outsider }), await w.request('GET', url, { cookie: w.su })];
      const [a, b] = [await text(mine), await text(admin)];
      if (mine.status !== admin.status) refused.push(`${path} ${mine.status}`);
      if (admin.status !== 200 && !/^\/api\/(vendors|purchase|stores|stock|production|electricity)\/|\/couriers\//.test(path)) unchecked.push(`${path} ${admin.status} ${b.slice(0, 200)}`);
      for (const s of secrets) {
        if (b.includes(s)) secretsSeenByAdmin++;
        if (a.includes(s)) leaks.push(`${path}: ${s}`);
      }
    }
    // Managing users, teams and numbers needs organisation level; every other page opened, so was really checked.
    expect(refused).toEqual(['users', 'users/stats', 'teams', 'role-permissions', 'activity', 'settings/numbering'].map((x) => `${ST}/${x} 403`));
    expect(unchecked).toEqual([]);
    expect(leaks).toEqual([]);
    expect(secretsSeenByAdmin).toBeGreaterThan(60); // the same pages do show them to an admin
  }, 60_000);
});

describe('team level', () => {
  it('sees what everyone in the team entered or is assigned, and nobody else’s', async () => {
    const w = await world();
    await w.data.repos.crmLeads.update('crl-b', { salesperson: 'Olive Outside', customerId: null, updatedAt: '2026-10-01T09:00:00.000Z' });
    expect(await w.rowIds(w.as.meena, '/api/crm/leads')).toEqual(['crl-a']);
    expect(await w.rowIds(w.as.meena, '/api/crm/customers')).toEqual(['crc-a', 'crc-b']);
    expect(await w.rowIds(w.as.meena, '/api/complaints/complaints')).toEqual(['cmp-a', 'cmp-b', 'cmp-c', 'cmp-d']);
    expect(await w.rowIds(w.as.meena, `${ST}/requests`)).toEqual([]); // ownerless and another user's
    // What a member who left entered stays the team's.
    const r = await w.request('POST', `${ST}/parties`, { cookie: w.as.suresh, body: { name: 'Suresh Party', city: 'Surat', state: 'Gujarat', category: 'Dealer' } });
    const partyId = ((await r.json()) as { id: string }).id;
    const req = await w.request('POST', `${ST}/requests`, { cookie: w.as.suresh, body: { partyId, items: [{ productName: 'OSB' }] } });
    const reqId = ((await req.json()) as { id: string }).id;
    expect((await w.request('DELETE', `${ST}/users/${w.ids.suresh}`, { cookie: w.su })).status).toBe(204);
    expect(await w.rowIds(w.as.meena, `${ST}/requests`)).toEqual([reqId]);
  });

  it('an organisation-level user keeps seeing everything', async () => {
    const w = await world();
    const m = await w.login('marketing');
    expect(await w.rowIds(m, `${ST}/requests`)).toEqual(['r1', 'r2']);
    expect(await w.rowIds(m, `${ST}/parties`)).toEqual(['p-free', 'p-used']);
    expect((await w.get(m, '/api/me')).viewLevel).toBe('organisation');
  });
});

describe('teams', () => {
  it('admins add, change and delete them; a user is in one team', async () => {
    const w = await world();
    const res = await w.request('POST', `${ST}/teams`, { cookie: w.su, body: { name: 'marketing', memberIds: [] } });
    expect(res.status).toBe(422); // the name is taken, whatever its case
    const two = (await (await w.request('POST', `${ST}/teams`, { cookie: w.su, body: { name: 'Exports', managerId: w.ids.outsider, memberIds: [w.ids.kaushik] } })).json()) as { id: string };
    const { rows, canManage } = await w.get<TeamsView>(w.su, `${ST}/teams`);
    expect(canManage).toBe(true);
    expect(rows.map((r) => [r.name, r.managerName, r.members.map((m) => m.username)])).toEqual([
      ['Exports', 'Olive Outside', ['kaushik']],
      ['Marketing', 'Meena Manager', ['meena', 'suresh']],
    ]);
    expect((await w.request('DELETE', `${ST}/teams/${two.id}`, { cookie: w.su })).status).toBe(204);
    expect((await w.data.repos.users.getById(w.ids.kaushik))?.teamId).toBeNull();
  });

  it('a manager sees only their own team, and others none', async () => {
    const w = await world();
    const mine = await w.get<TeamsView>(w.as.meena, `${ST}/teams`);
    expect(mine.canManage).toBe(false);
    expect(mine.rows.map((r) => r.name)).toEqual(['Marketing']);
    expect((await w.get(w.as.meena, '/api/me')).erp.permissions).toContain('admin.teams');
    expect((await w.get(w.as.suresh, '/api/me')).erp.permissions).not.toContain('admin.teams');
    expect((await w.request('GET', `${ST}/teams`, { cookie: w.as.suresh })).status).toBe(403);
    expect((await w.request('PATCH', `${ST}/teams/${w.teamId}`, { cookie: w.as.meena, body: { name: 'X team' } })).status).toBe(403);
    expect((await w.request('PATCH', `${ST}/users/${w.ids.suresh}`, { cookie: w.as.meena, body: { viewLevel: 'organisation' } })).status).toBe(403);
  });

  it('team level needs a team, and nobody changes their own level', async () => {
    const w = await world();
    const body = { username: 'noteam', name: 'No Team', role: 'marketing', password: 'long-enough-pw', viewLevel: 'team' };
    expect((await w.request('POST', `${ST}/users`, { cookie: w.su, body })).status).toBe(422);
    expect((await w.request('POST', `${ST}/users`, { cookie: w.su, body: { ...body, teamId: 'nope' } })).status).toBe(422);
    const a = await w.login('admin');
    expect((await w.request('PATCH', `${ST}/users/u-admin`, { cookie: a, body: { viewLevel: 'user' } })).status).toBe(409);
  });
});

describe('permissions per user', () => {
  const perms = (over: Partial<PermissionSet>): PermissionSet => ({ pages: [], actions: [], widgets: [], ...over });
  const put = (w: Awaited<ReturnType<typeof world>>, cookie: string, id: string, permissions: PermissionSet | null) => w.request('PUT', `${ST}/users/${id}/permissions`, { cookie, body: { permissions } });

  it('two users with the same role can do different things, from their next request', async () => {
    const w = await world();
    expect((await put(w, w.su, w.ids.suresh, perms({ pages: ['crm_leads', 'sales_orders'], actions: ['edit'] }))).status).toBe(200);
    expect((await w.request('GET', '/api/sales/orders', { cookie: w.as.suresh })).status).toBe(200);
    expect((await w.request('GET', `${ST}/requests`, { cookie: w.as.suresh })).status).toBe(403);
    expect((await w.request('GET', '/api/sales/orders', { cookie: w.as.kaushik })).status).toBe(403);
    expect((await w.request('GET', `${ST}/requests`, { cookie: w.as.kaushik })).status).toBe(200);
    // Back to the role's.
    const back = (await (await put(w, w.su, w.ids.suresh, null)).json()) as UserPermissionsView;
    expect(back.own).toBe(false);
    expect(back.permissions).toEqual(back.role);
    expect((await w.request('GET', `${ST}/requests`, { cookie: w.as.suresh })).status).toBe(200);
  });

  it('a manager gives and takes only what they have, and only in their team', async () => {
    const w = await world();
    const role = (await w.get<UserPermissionsView>(w.as.meena, `${ST}/users/${w.ids.suresh}/permissions`)).role as PermissionSet;
    // Suresh has a page Meena doesn't: it stays whatever she sends, and she can't add another like it.
    await put(w, w.su, w.ids.suresh, { ...role, pages: [...role.pages, 'purchase_orders'] });
    const res = await put(w, w.as.meena, w.ids.suresh, perms({ pages: ['requests', 'sales_orders', 'stock_ledger'], actions: ['edit', 'delete'] }));
    const v = (await res.json()) as UserPermissionsView;
    expect(v.permissions).toEqual({ pages: ['requests', 'purchase_orders'], actions: ['edit'], widgets: [] });
    expect(v.grantable.pages).not.toContain('sales_orders');
    expect((await put(w, w.as.meena, w.ids.outsider, perms({}))).status).toBe(403);
    expect((await put(w, w.as.meena, w.ids.meena, perms({}))).status).toBe(409);
    expect((await put(w, w.as.suresh, w.ids.kaushik, perms({}))).status).toBe(403);
    expect((await w.request('GET', `${ST}/users/${w.ids.kaushik}/permissions`, { cookie: w.as.suresh })).status).toBe(403);
    // Putting an admin in the team doesn't hand them to its manager.
    await w.request('PATCH', `${ST}/users/u-admin`, { cookie: w.su, body: { teamId: w.teamId } });
    expect((await put(w, w.as.meena, 'u-admin', perms({}))).status).toBe(409);
  });

  it('nobody changes a Super Admin’s, their own, or gives what they lack', async () => {
    const w = await world();
    const a = await w.login('admin');
    expect((await put(w, a, 'u-superadmin', perms({}))).status).toBe(409);
    expect((await put(w, a, 'u-admin', FULL_PERMISSIONS)).status).toBe(409);
    await put(w, w.su, 'u-admin', { ...FULL_PERMISSIONS, pages: FULL_PERMISSIONS.pages.filter((p) => p !== 'settings') });
    const v = (await (await put(w, a, w.ids.suresh, FULL_PERMISSIONS)).json()) as UserPermissionsView;
    expect(v.permissions.pages).not.toContain('settings');
    // Managing users is for people who see the whole organisation.
    expect(v.permissions.pages).not.toContain('users');
    expect((await w.get(a, '/api/me')).erp.permissions).not.toContain('*');
  });

  it('a user added to a team has their role’s permissions; the admin also sets the manager’s', async () => {
    const w = await world();
    const a = await w.login('admin');
    const view = (id: string) => w.get<UserPermissionsView>(a, `${ST}/users/${id}/permissions`);
    const teams = (await w.get<TeamsView>(a, `${ST}/teams`)).rows;
    expect(teams[0]!.manager).toMatchObject({ id: w.ids.meena, ownPermissions: false });
    // Different roles in one team: each has what their own role gives.
    const disha = await w.user('disha', 'Disha Dispatch', 'user', null, 'dispatch');
    expect((await w.request('PATCH', `${ST}/teams/${w.teamId}`, { cookie: a, body: { memberIds: [w.ids.suresh, disha] } })).status).toBe(200);
    for (const id of [w.ids.suresh, disha]) expect(await view(id)).toMatchObject({ own: false, permissions: (await view(id)).role });
    expect((await view(disha)).permissions).not.toEqual((await view(w.ids.suresh)).permissions);
    // The manager gets a page from the admin, and can then give it to a member.
    const give = async (cookie: string, id: string) => {
      const p = (await view(id)).permissions as PermissionSet;
      return (await (await put(w, cookie, id, { ...p, pages: [...p.pages, 'sales_orders'] })).json()) as UserPermissionsView;
    };
    expect((await give(w.as.meena, w.ids.suresh)).permissions.pages).not.toContain('sales_orders');
    expect((await give(a, w.ids.meena)).own).toBe(true);
    expect((await w.get<TeamsView>(a, `${ST}/teams`)).rows[0]!.manager!.ownPermissions).toBe(true);
    expect((await give(w.as.meena, w.ids.suresh)).permissions.pages).toContain('sales_orders');
    expect((await give(a, disha)).own).toBe(true);
  });

  it('a new role starts from what it gives', async () => {
    const w = await world();
    await put(w, w.su, w.ids.suresh, perms({ pages: ['settings'] }));
    const u = (await (await w.request('PATCH', `${ST}/users/${w.ids.suresh}`, { cookie: w.su, body: { role: 'dispatch' } })).json()) as { ownPermissions: boolean };
    expect(u.ownPermissions).toBe(false);
    expect((await w.request('GET', `${ST}/dispatches`, { cookie: w.as.suresh })).status).toBe(200);
  });
});
