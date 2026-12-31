// Shared repo contract. Any DataLayer implementation must pass it.
// Implementations: memory (repo-contract.memory.test.ts) and PostgreSQL (repo-contract.pg.test.ts).
import { describe, expect, it } from 'vitest';
import type { Courier, Dispatch, Party, Product, SampleRequest, SampleRequestItem, State } from '../src/contracts/sampletrack';
import type { TncClause, Vendor, VendorCategory, VendorProduct } from '../src/contracts/vendors';
import type { PurchaseDocument, PurchaseOrder } from '../src/contracts/purchase';
import { grn, mrn, productionFixtures, salesFixtures, crmFixtures, purchaseEntry, stockFixtures, transportFixtures, maintenanceFixtures, electricityFixtures, complaintFixtures, dwpasFixtures } from './helpers';
import { NUMBER_SERIES, type NumberSeries } from '../src/domain/numbering';
import { DEFAULT_ROLE_PERMISSIONS } from '../src/domain/access';
import { REF_SALES_ITEMS } from '../src/seed/sales-items';
import { UniqueViolationError, type ActivityEntry, type DataLayer, type NewUser, type Session } from '../src/repos';

/** Returns an EMPTY data layer (no users, sessions, permissions or activity). */
export type DataLayerFactory = () => Promise<DataLayer>;

const at = (n: number) => new Date(Date.UTC(2026, 9, 1, 0, 0, n)).toISOString();

const user = (id: string, over: Partial<NewUser> = {}): NewUser => ({
  id,
  username: id,
  name: `Name ${id}`,
  email: null,
  phone: null,
  department: null,
  role: 'dispatch',
  status: 'Active',
  passwordHash: null,
  createdBy: null,
  createdAt: at(0),
  updatedAt: at(0),
  ...over,
});

const session = (id: string, userId: string, over: Partial<Session> = {}): Session => ({
  id,
  userId,
  tokenHash: `hash-${id}`,
  createdAt: at(0),
  lastSeenAt: at(0),
  expiresAt: at(9999),
  ip: null,
  userAgent: null,
  ...over,
});

const entry = (id: string, createdAt: string, over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id,
  userId: null,
  userName: null,
  userRole: null,
  action: 'Login',
  entityType: null,
  entityId: null,
  details: `entry ${id}`,
  createdAt,
  ...over,
});

export function runRepoContract(name: string, makeEmpty: DataLayerFactory) {
  describe(`repo contract: ${name}`, () => {
    describe('users', () => {
      it('creates and reads back by id and by username (case-insensitive)', async () => {
        const { repos } = await makeEmpty();
        await repos.users.create(user('a', { username: 'Alice', email: 'a@x' }));
        expect(await repos.users.getById('a')).toMatchObject({ username: 'Alice', email: 'a@x', deletedAt: null });
        expect((await repos.users.getByUsername('aLiCe'))?.id).toBe('a');
        expect(await repos.users.getById('missing')).toBeNull();
      });

      it('enforces a unique username among live users, case-insensitively', async () => {
        const { repos } = await makeEmpty();
        await repos.users.create(user('a', { username: 'alice' }));
        await expect(repos.users.create(user('b', { username: 'ALICE' }))).rejects.toBeInstanceOf(UniqueViolationError);
        await repos.users.create(user('c', { username: 'carol' }));
        await expect(repos.users.update('c', { username: 'Alice', updatedAt: at(1) })).rejects.toBeInstanceOf(UniqueViolationError);
      });

      it('update merges fields and returns null for missing users', async () => {
        const { repos } = await makeEmpty();
        await repos.users.create(user('a'));
        const u = await repos.users.update('a', { name: 'New', status: 'Inactive', updatedAt: at(5) });
        expect(u).toMatchObject({ name: 'New', status: 'Inactive', username: 'a', updatedAt: at(5) });
        expect(await repos.users.update('nope', { name: 'x', updatedAt: at(5) })).toBeNull();
      });

      it('soft delete hides the user and frees the username', async () => {
        const { repos } = await makeEmpty();
        await repos.users.create(user('a', { username: 'alice' }));
        expect(await repos.users.softDelete('a', at(3))).toBe(true);
        expect(await repos.users.softDelete('a', at(4))).toBe(false);
        expect(await repos.users.getById('a')).toBeNull();
        expect(await repos.users.getByUsername('alice')).toBeNull();
        expect((await repos.users.list({})).total).toBe(0);
        await expect(repos.users.create(user('b', { username: 'alice' }))).resolves.toBeTruthy();
      });

      it('list: search, filters, sort and pagination', async () => {
        const { repos } = await makeEmpty();
        await repos.users.create(user('u1', { username: 'zed', name: 'Zed', role: 'admin', department: 'Ops' }));
        await repos.users.create(user('u2', { username: 'amy', name: 'Amy', role: 'marketing', email: 'amy@ops.in' }));
        await repos.users.create(user('u3', { username: 'bob', name: 'Bob', role: 'marketing', status: 'Inactive' }));

        expect((await repos.users.list({})).rows.map((u) => u.username)).toEqual(['amy', 'bob', 'zed']); // default: name
        expect((await repos.users.list({ q: 'OPS' })).rows.map((u) => u.id).sort()).toEqual(['u1', 'u2']);
        expect((await repos.users.list({ filters: { role: 'marketing', status: 'Active' } })).rows.map((u) => u.id)).toEqual(['u2']);
        expect((await repos.users.list({ sort: '-username' })).rows.map((u) => u.username)).toEqual(['zed', 'bob', 'amy']);
        expect((await repos.users.list({ sort: 'passwordHash' })).rows.map((u) => u.username)).toEqual(['amy', 'bob', 'zed']);
        const p2 = await repos.users.list({ page: 2, pageSize: 2 });
        expect(p2).toMatchObject({ total: 3 });
        expect(p2.rows.map((u) => u.username)).toEqual(['zed']);
      });

      it('returned rows are copies (callers cannot mutate storage)', async () => {
        const { repos } = await makeEmpty();
        const created = await repos.users.create(user('a'));
        created.name = 'mutated';
        (await repos.users.list({})).rows[0]!.name = 'mutated';
        expect((await repos.users.getById('a'))?.name).toBe('Name a');
      });

      it('counts by role and status, ignoring deleted users', async () => {
        const { repos } = await makeEmpty();
        await repos.users.create(user('a', { role: 'admin' }));
        await repos.users.create(user('b', { role: 'admin', status: 'Inactive' }));
        await repos.users.create(user('c', { role: 'admin' }));
        await repos.users.softDelete('c', at(1));
        const counts = await repos.users.countByRoleAndStatus();
        expect(counts.sort((x, y) => x.status.localeCompare(y.status))).toEqual([
          { role: 'admin', status: 'Active', count: 1 },
          { role: 'admin', status: 'Inactive', count: 1 },
        ]);
      });
    });

    describe('teams and view levels', () => {
      it('users keep their view level, team and own permissions', async () => {
        const { repos } = await makeEmpty();
        await repos.teams.create({ id: 't1', name: 'Marketing', managerId: null, createdBy: null, createdAt: at(0), updatedAt: at(0) });
        expect(await repos.users.create(user('a'))).toMatchObject({ viewLevel: 'organisation', teamId: null, permissions: null });
        const own = { pages: ['requests' as const], actions: ['edit' as const], widgets: [] };
        await repos.users.create(user('b', { viewLevel: 'team', teamId: 't1', permissions: own }));
        expect(await repos.users.getById('b')).toMatchObject({ viewLevel: 'team', teamId: 't1', permissions: own });
        expect(await repos.users.update('a', { viewLevel: 'user', teamId: 't1', permissions: own, updatedAt: at(1) })).toMatchObject({ viewLevel: 'user', teamId: 't1', permissions: own });
        expect((await repos.users.update('a', { permissions: null, updatedAt: at(2) }))?.permissions).toBeNull();
        expect((await repos.users.list({ filters: { teamId: 't1', viewLevel: 'user' } })).rows.map((u) => u.id)).toEqual(['a']);

        await repos.users.create(user('c', { teamId: 't1', status: 'Inactive' }));
        await repos.users.create(user('d', { teamId: 't1' }));
        await repos.users.softDelete('d', at(3));
        expect((await repos.users.listByTeams(['t1'], { everyone: true })).map((u) => u.id).sort()).toEqual(['a', 'b', 'c', 'd']);
        expect((await repos.users.listByTeams(['t1'])).map((u) => u.id)).not.toContain('d');
        expect(await repos.users.listByTeams([])).toEqual([]);
        expect((await repos.users.listActive()).map((u) => u.id).sort()).toEqual(['a', 'b']);
      });

      it('teams: unique names among live ones whatever the case, by name', async () => {
        const { repos } = await makeEmpty();
        await repos.users.create(user('m'));
        const t = (id: string, name: string) => ({ id, name, managerId: null, createdBy: null, createdAt: at(0), updatedAt: at(0) });
        await repos.teams.create(t('t1', 'Marketing'));
        await repos.teams.create(t('t2', 'Exports'));
        await expect(repos.teams.create(t('t3', 'MARKETING'))).rejects.toBeInstanceOf(UniqueViolationError);
        await expect(repos.teams.update('t2', { name: 'marketing', updatedAt: at(1) })).rejects.toBeInstanceOf(UniqueViolationError);
        expect(await repos.teams.update('t1', { managerId: 'm', updatedAt: at(1) })).toMatchObject({ managerId: 'm', name: 'Marketing' });
        expect((await repos.teams.listAll()).map((x) => x.id)).toEqual(['t2', 't1']);
        expect(await repos.teams.softDelete('t1', at(2))).toBe(true);
        expect(await repos.teams.getById('t1')).toBeNull();
        await repos.teams.create(t('t4', 'Marketing'));
      });
    });

    describe('sessions', () => {
      it('create, get by hash, touch, delete, deleteByUser', async () => {
        const { repos } = await makeEmpty();
        // Sessions belong to real users (a foreign key in SQL).
        await repos.users.create(user('u1'));
        await repos.users.create(user('u2'));
        await repos.sessions.create(session('s1', 'u1'));
        await repos.sessions.create(session('s2', 'u1'));
        await repos.sessions.create(session('s3', 'u2'));
        await expect(repos.sessions.create(session('s4', 'u2', { tokenHash: 'hash-s1' }))).rejects.toBeInstanceOf(UniqueViolationError);

        await repos.sessions.touch('s1', at(50));
        expect((await repos.sessions.getByTokenHash('hash-s1'))?.lastSeenAt).toBe(at(50));
        await repos.sessions.delete('s1');
        expect(await repos.sessions.getByTokenHash('hash-s1')).toBeNull();
        expect(await repos.sessions.deleteByUser('u1')).toBe(1);
        expect(await repos.sessions.getByTokenHash('hash-s3')).not.toBeNull();
      });
    });

    describe('role permissions', () => {
      it('upsert inserts, replaces (keeping createdAt), and listAll returns ROLES order', async () => {
        const { repos } = await makeEmpty();
        const row = (role: 'admin' | 'dispatch', ts: string) => ({
          role,
          label: null,
          permissions: DEFAULT_ROLE_PERMISSIONS[role],
          locked: false,
          createdAt: ts,
          updatedAt: ts,
          updatedBy: null,
        });
        await repos.users.create(user('u1')); // updatedBy points at a real user
        await repos.rolePermissions.upsert(row('dispatch', at(1)));
        await repos.rolePermissions.upsert(row('admin', at(1)));
        await repos.rolePermissions.upsert({
          ...row('dispatch', at(9)),
          permissions: { pages: ['dashboard'], actions: [], widgets: [] },
          updatedBy: 'u1',
        });
        expect((await repos.rolePermissions.listAll()).map((r) => r.role)).toEqual(['admin', 'dispatch']);
        expect(await repos.rolePermissions.get('dispatch')).toMatchObject({
          createdAt: at(1),
          updatedAt: at(9),
          updatedBy: 'u1',
          permissions: { pages: ['dashboard'], actions: [], widgets: [] },
        });
        expect(await repos.rolePermissions.get('marketing')).toBeNull();

        // Added roles come after the built-in ones, by name, and can be removed.
        await repos.rolePermissions.upsert({ ...row('admin', at(2)), role: 'stores_team', label: 'Stores Team' });
        await repos.rolePermissions.upsert({ ...row('admin', at(2)), role: 'accounts', label: 'Accounts' });
        expect((await repos.rolePermissions.listAll()).map((r) => [r.role, r.label])).toEqual([
          ['admin', null],
          ['dispatch', null],
          ['accounts', 'Accounts'],
          ['stores_team', 'Stores Team'],
        ]);
        expect(await repos.rolePermissions.remove('accounts', at(3))).toBe(true);
        expect(await repos.rolePermissions.remove('accounts', at(4))).toBe(false);
        expect(await repos.rolePermissions.get('accounts')).toBeNull();
        // Re-adding a removed key brings it back.
        await repos.rolePermissions.upsert({ ...row('admin', at(5)), role: 'accounts', label: 'Accounts' });
        expect((await repos.rolePermissions.get('accounts'))?.label).toBe('Accounts');
      });
    });

    describe('activity', () => {
      it('lists newest first with filters and a [from, to) range', async () => {
        const { repos } = await makeEmpty();
        await repos.users.create(user('u1'));
        await repos.activity.append(entry('e1', '2026-10-01T10:00:00.000Z', { userId: 'u1', userName: 'Asha' }));
        await repos.activity.append(entry('e2', '2026-10-02T10:00:00.000Z', { action: 'Edit', entityType: 'user' }));
        await repos.activity.append(entry('e3', '2026-10-03T10:00:00.000Z', { details: 'special thing' }));

        expect((await repos.activity.list({})).rows.map((e) => e.id)).toEqual(['e3', 'e2', 'e1']);
        expect((await repos.activity.list({ filters: { action: 'Edit' } })).rows.map((e) => e.id)).toEqual(['e2']);
        expect((await repos.activity.list({ filters: { userId: 'u1' } })).rows.map((e) => e.id)).toEqual(['e1']);
        expect((await repos.activity.list({ filters: { entityType: 'user' } })).rows.map((e) => e.id)).toEqual(['e2']);
        expect((await repos.activity.list({ filters: { from: '2026-10-02', to: '2026-10-03' } })).rows.map((e) => e.id)).toEqual(['e2']);
        expect((await repos.activity.list({ q: 'SPECIAL' })).rows.map((e) => e.id)).toEqual(['e3']);
        expect((await repos.activity.list({ q: 'asha' })).rows.map((e) => e.id)).toEqual(['e1']);
      });

      it('visible: entries of limited types only for the given records, or by the given people', async () => {
        const { repos } = await makeEmpty();
        await repos.users.create(user('u1'));
        const e = (id: string, n: number, over: Partial<ActivityEntry>) => repos.activity.append(entry(id, at(n), over));
        await e('login', 1, {});
        await e('mine', 2, { entityType: 'request', entityId: 'r1' });
        await e('other', 3, { entityType: 'request', entityId: 'r2' });
        await e('bulk', 4, { entityType: 'request', entityId: null });
        await e('gone', 5, { entityType: 'request', entityId: 'r9', userId: 'u1' });
        await e('vendor', 6, { entityType: 'vendor', entityId: 'v1' });
        const ids = async (visible: { types: string[]; ids: string[]; userIds: string[] }) => (await repos.activity.list({ filters: { visible } })).rows.map((x) => x.id);
        expect(await ids({ types: ['request'], ids: ['r1'], userIds: ['u1'] })).toEqual(['vendor', 'gone', 'mine', 'login']);
        expect(await ids({ types: ['request'], ids: [], userIds: [] })).toEqual(['vendor', 'login']);
      });

      it('purgeBefore removes strictly older entries and reports the count', async () => {
        const { repos } = await makeEmpty();
        await repos.activity.append(entry('old', at(1)));
        await repos.activity.append(entry('edge', at(2)));
        await repos.activity.append(entry('new', at(3)));
        expect(await repos.activity.purgeBefore(at(2))).toBe(1);
        expect((await repos.activity.list({})).rows.map((e) => e.id)).toEqual(['new', 'edge']);
      });
    });

    describe('settings and counters', () => {
      it('counters: next increments from 0, per name; rolled back with the unit of work', async () => {
        const { repos, uow } = await makeEmpty();
        expect(await repos.counters.current('REQ')).toBe(0);
        expect(await repos.counters.next('REQ', at(1))).toBe(1);
        expect(await repos.counters.next('REQ', at(2))).toBe(2);
        expect(await repos.counters.next('DSP', at(2))).toBe(1);
        await expect(
          uow.run(async (tx) => {
            await tx.counters.next('REQ', at(3));
            throw new Error('insert failed');
          }),
        ).rejects.toThrow();
        expect(await repos.counters.current('REQ')).toBe(2);
      });

      it('counters: set moves the counter either way; used finds numbers of live records, any case', async () => {
        const { repos } = await makeEmpty();
        await repos.counters.set('PR-CHR', 40, at(1));
        expect(await repos.counters.next('PR-CHR', at(2))).toBe(41);
        await repos.counters.set('PR-CHR', 0, at(3));
        expect(await repos.counters.next('PR-CHR', at(4))).toBe(1);
        // Every series points at a real table and column.
        for (const s of NUMBER_SERIES) expect(await repos.counters.used(s.column, [s.format(1, '2026-27')]), s.key).toEqual([]);
        // Renumbering needs a date and an id as well.
        for (const s of NUMBER_SERIES.filter((x: NumberSeries) => x.renumber)) {
          expect(await repos.counters.numbered(s.column), s.key).toEqual([]);
          await repos.counters.renumber(s.column, [{ id: 'none', no: s.format(1, '') }].slice(1));
        }
      });

      it('settings: getMany returns only existing keys; set inserts then replaces, keeping created*', async () => {
        const { repos } = await makeEmpty();
        await repos.users.create(user('u1')); // createdBy points at a real user
        await repos.settings.set('company.name', 'Acme', 'u1', at(1));
        await repos.settings.set('sheets.interval_min', 15, null, at(1));
        const replaced = await repos.settings.set('company.name', 'Acme LLP', 'u2', at(2));
        expect(replaced).toMatchObject({ value: 'Acme LLP', createdBy: 'u1', createdAt: at(1), updatedAt: at(2) });
        expect(await repos.settings.getMany(['company.name', 'sheets.interval_min', 'missing'])).toEqual({
          'company.name': 'Acme LLP',
          'sheets.interval_min': 15,
        });
      });
    });

    describe('unit of work', () => {
      it('commits every write across repos', async () => {
        const { repos, uow } = await makeEmpty();
        await uow.run(async (tx) => {
          await tx.users.create(user('a'));
          await tx.activity.append(entry('e1', at(1)));
        });
        expect(await repos.users.getById('a')).not.toBeNull();
        expect((await repos.activity.list({})).total).toBe(1);
      });

      it('rolls back every write when the work throws', async () => {
        const { repos, uow } = await makeEmpty();
        await repos.users.create(user('keep'));
        await expect(
          uow.run(async (tx) => {
            await tx.users.create(user('a'));
            await tx.users.update('keep', { name: 'changed', updatedAt: at(1) });
            await tx.sessions.create(session('s1', 'a'));
            await tx.activity.append(entry('e1', at(1)));
            throw new Error('boom');
          }),
        ).rejects.toThrow('boom');
        expect(await repos.users.getById('a')).toBeNull();
        expect((await repos.users.getById('keep'))?.name).toBe('Name keep');
        expect(await repos.sessions.getByTokenHash('hash-s1')).toBeNull();
        expect((await repos.activity.list({})).total).toBe(0);
      });

      it('a unique violation inside the work rolls back the earlier writes', async () => {
        const { repos, uow } = await makeEmpty();
        await repos.users.create(user('a', { username: 'taken' }));
        await expect(
          uow.run(async (tx) => {
            await tx.activity.append(entry('e1', at(1)));
            await tx.users.create(user('b', { username: 'taken' }));
          }),
        ).rejects.toBeInstanceOf(UniqueViolationError);
        expect((await repos.activity.list({})).total).toBe(0);
      });

      it('returns the work’s result, and a nested run joins the outer one', async () => {
        const { repos, uow } = await makeEmpty();
        await expect(
          uow.run(async (tx) => {
            await tx.users.create(user('outer'));
            await uow.run(async (tx2) => tx2.users.create(user('inner')));
            throw new Error('outer fails');
          }),
        ).rejects.toThrow();
        expect(await repos.users.getById('inner')).toBeNull();
        expect(await uow.run(async () => 42)).toBe(42);
      });

      it('runs started at the same time each commit or roll back on their own', async () => {
        const { repos, uow } = await makeEmpty();
        const slow = uow.run(async (tx) => {
          await tx.users.create(user('slow'));
          await new Promise((r) => setTimeout(r, 5));
          throw new Error('slow fails');
        });
        const fast = uow.run(async (tx) => tx.users.create(user('fast')));
        await expect(slow).rejects.toThrow();
        await fast;
        expect(await repos.users.getById('fast')).not.toBeNull();
        expect(await repos.users.getById('slow')).toBeNull();
      });
    });
  });
}

/**
 * Contract for the master repos. `makeEmpty` must return an empty data layer.
 * States are seeded through the factory's `states` argument, because there is no StateRepo.create
 * (states come only from the migration).
 */
export interface MasterSeed {
  states: State[];
  /** Rows the requests and dispatches point at (foreign keys in SQL). */
  parties?: Party[];
  products?: Product[];
  couriers?: Courier[];
  requests?: SampleRequest[];
  requestItems?: SampleRequestItem[];
  dispatches?: Dispatch[];
}

export function runMasterRepoContract(name: string, makeWith: (seed: MasterSeed) => Promise<DataLayer>) {
  const audit = { createdBy: null, createdAt: at(0), updatedAt: at(0) };
  const party = (id: string, over: Partial<Party> = {}): Omit<Party, 'deletedAt'> => ({
    id,
    code: `PTY-${id}`,
    mobile2: null,
    name: `Party ${id}`,
    contact: null,
    mobile: null,
    email: null,
    gst: null,
    address: null,
    city: null,
    state: null,
    pin: null,
    industry: null,
    type: 'Existing Customer',
    category: null,
    status: 'Active',
    mergedIntoId: null,
    dupOverride: false,
    assignedUserId: null,
    remarks: null,
    ...audit,
    ...over,
  });
  const product = (id: string, over: Partial<Product> = {}): Omit<Product, 'deletedAt'> => ({
    id,
    code: id.toUpperCase(),
    name: `Product ${id}`,
    boardType: 'OSB',
    thicknessMm: null,
    size: null,
    category: null,
    unitPricePaise: 0,
    stockStatus: 'Available',
    description: null,
    ...audit,
    ...over,
  });
  const courier = (id: string, over: Partial<Courier> = {}): Omit<Courier, 'deletedAt'> => ({
    id,
    name: `Courier ${id}`,
    type: 'Courier',
    contact: null,
    mobile: null,
    email: null,
    coverage: null,
    trackingUrlTemplate: null,
    rating: null,
    status: 'Active',
    remarks: null,
    ...audit,
    ...over,
  });
  const states: State[] = [
    { id: 'st-gj', name: 'Gujarat', gstCode: '24', kind: 'State' },
    { id: 'st-mh', name: 'Maharashtra', gstCode: '27', kind: 'State' },
  ];
  const make = () => makeWith({ states });

  describe(`repo contract (masters): ${name}`, () => {
    it('parties: findByName ignores case/extra spaces and soft-deleted rows; filters by city/state ignore case', async () => {
      const { repos } = await make();
      await repos.parties.create(party('a', { name: 'Shree  Ganesh Ply', city: 'Rajkot', state: 'Gujarat', type: 'New Lead' }));
      await repos.parties.create(party('b', { name: 'Other', city: 'Pune', state: 'Maharashtra' }));
      expect((await repos.parties.findByName(' shree ganesh PLY')).map((p) => p.id)).toEqual(['a']);
      expect(await repos.parties.findByName('shree ganesh ply', 'a')).toEqual([]);
      expect((await repos.parties.list({ filters: { city: 'RAJKOT' } })).rows.map((p) => p.id)).toEqual(['a']);
      expect((await repos.parties.list({ filters: { type: 'New Lead' } })).total).toBe(1);
      expect((await repos.parties.list({ q: 'pune' })).rows.map((p) => p.id)).toEqual(['b']);
      await repos.parties.softDelete('a', at(1));
      expect(await repos.parties.findByName('shree ganesh ply')).toEqual([]);
    });

    it('parties: usedCities is distinct per (city, state), skips blanks and deleted rows', async () => {
      const { repos } = await make();
      await repos.parties.create(party('a', { city: 'Rajkot', state: 'Gujarat' }));
      await repos.parties.create(party('b', { city: ' rajkot ', state: 'gujarat' }));
      await repos.parties.create(party('c', { city: 'Rajkot', state: null }));
      await repos.parties.create(party('d', { city: '  ' }));
      await repos.parties.create(party('e', { city: 'Gone', state: 'Gujarat' }));
      await repos.parties.softDelete('e', at(1));
      const used = (await repos.parties.usedCities()).map((u) => `${u.city}|${u.state}`).sort();
      expect(used).toEqual(['Rajkot|Gujarat', 'Rajkot|null']);
    });

    it('couriers: listActive by type, sorted by name', async () => {
      const { repos } = await make();
      await repos.couriers.create(courier('z', { name: 'Zed', type: 'Transport' }));
      await repos.couriers.create(courier('a', { name: 'alpha', type: 'Transport' }));
      await repos.couriers.create(courier('x', { name: 'Off', type: 'Transport', status: 'Inactive' }));
      await repos.couriers.create(courier('b', { name: 'Bus', type: 'Bus' }));
      expect((await repos.couriers.listActive('Transport')).map((c) => c.id)).toEqual(['a', 'z']);
      expect((await repos.couriers.listActive()).map((c) => c.id)).toEqual(['a', 'b', 'z']);
    });

    it('products: unique code (case-insensitive, live only), getByCode, keys and board counts', async () => {
      const { repos } = await make();
      await repos.products.create(product('p1', { code: 'OSB-1', boardType: 'OSB' }));
      await repos.products.create(product('p2', { code: 'MDO-1', boardType: 'MDO' }));
      await expect(repos.products.create(product('p3', { code: 'osb-1' }))).rejects.toBeInstanceOf(UniqueViolationError);
      await expect(repos.products.update('p2', { code: 'OSB-1', updatedAt: at(1) })).rejects.toBeInstanceOf(UniqueViolationError);
      expect((await repos.products.getByCode('mdo-1'))?.id).toBe('p2');
      expect((await repos.products.countByBoardType()).sort((a, b) => a.boardType.localeCompare(b.boardType))).toEqual([
        { boardType: 'MDO', count: 1 },
        { boardType: 'OSB', count: 1 },
      ]);
      await repos.products.softDelete('p1', at(2));
      expect((await repos.products.listKeys()).map((k) => k.code)).toEqual(['MDO-1']);
      await expect(repos.products.create(product('p4', { code: 'OSB-1' }))).resolves.toBeTruthy();
      await repos.products.update('p2', { size: '6x3 ft', boardType: 'Plywood', updatedAt: at(3) });
      const used = await repos.products.usedSizesAndBoards();
      expect(used.sizes).toEqual(['6x3 ft']);
      expect([...used.boardTypes].sort()).toEqual(['OSB', 'Plywood']);
    });

    it('states: listAll by name, lookup by id and case-insensitive name', async () => {
      const { repos } = await make();
      expect((await repos.states.listAll()).map((s) => s.name)).toEqual(['Gujarat', 'Maharashtra']);
      expect((await repos.states.getByName('GUJARAT'))?.id).toBe('st-gj');
      expect(await repos.states.getById('nope')).toBeNull();
    });

    it('cities: unique per (city, state) ignoring case; soft delete frees the name', async () => {
      const { repos } = await make();
      const city = (id: string, name: string, stateId: string) => ({ id, city: name, stateId, isCustom: true, pincodes: [] as string[], ...audit });
      await repos.cities.create(city('c1', 'Morbi', 'st-gj'));
      await expect(repos.cities.create(city('c2', 'MORBI', 'st-gj'))).rejects.toBeInstanceOf(UniqueViolationError);
      await repos.cities.create(city('c3', 'Morbi', 'st-mh'));
      expect((await repos.cities.find('morbi', 'st-gj'))?.id).toBe('c1');
      expect((await repos.cities.list({ filters: { stateId: 'st-mh' } })).rows.map((c) => c.id)).toEqual(['c3']);
      await repos.cities.softDelete('c1', at(1));
      expect((await repos.cities.listAll()).map((c) => c.id)).toEqual(['c3']);
      await expect(repos.cities.create(city('c4', 'Morbi', 'st-gj'))).resolves.toBeTruthy();
    });

    it('cities: pincode lookup ignores deleted cities; update keeps (city, state) unique', async () => {
      const { repos } = await make();
      const city = (id: string, name: string, pincodes: string[]) => ({ id, city: name, stateId: 'st-gj', isCustom: true, pincodes, ...audit });
      await repos.cities.create(city('c1', 'Morbi', ['363641']));
      await repos.cities.create(city('c2', 'Rajkot', ['360001']));
      expect((await repos.cities.findByPincode('363641'))?.id).toBe('c1');
      expect((await repos.cities.list({ q: '3600' })).rows.map((c) => c.id)).toEqual(['c2']);
      await expect(repos.cities.update('c2', { city: 'morbi', updatedAt: at(1) })).rejects.toBeInstanceOf(UniqueViolationError);
      expect((await repos.cities.update('c2', { pincodes: ['360001', '360002'], updatedAt: at(1) }))?.pincodes).toEqual(['360001', '360002']);
      await repos.cities.softDelete('c1', at(2));
      expect(await repos.cities.findByPincode('363641')).toBeNull();
    });

    it('usage: counts only live requests/dispatches (and live request items for products)', async () => {
      const del = at(5);
      const request = (id: string, partyId: string, deletedAt: string | null = null): SampleRequest => ({
        id,
        reqNo: id.toUpperCase(),
        date: '2026-10-01',
        partyId,
        purpose: null,
        priority: 'Normal',
        requiredDispatchDate: null,
        requestedByUserId: null,
        remarks: null,
        status: 'Pending',
        approvedBy: null,
        approvedAt: null,
        ...audit,
        deletedAt,
      });
      const line = (id: string, requestId: string, productId: string, deletedAt: string | null = null): SampleRequestItem => ({
        id,
        requestId,
        lineNo: Number(id.slice(-1)),
        productId,
        productName: 'x',
        board: null,
        thickness: null,
        size: null,
        qtyValue: null,
        qtyUnit: null,
        qtyRaw: null,
        ...audit,
        deletedAt,
      });
      const dispatch = (id: string, partyId: string, courierId: string | null, deletedAt: string | null = null): Dispatch => ({
        id,
        dspNo: id.toUpperCase(),
        date: '2026-10-01',
        partyId,
        mode: 'Courier',
        courierId,
        courierNameManual: null,
        trackingNo: null,
        vehicleNo: null,
        driverDetails: null,
        expectedDeliveryDate: null,
        freightPaise: 0,
        weightKg: null,
        dimensions: null,
        productDescription: null,
        linkedRequestId: null,
        remarks: null,
        status: 'Pending',
        deliveredDate: null,
        ...audit,
        deletedAt,
      });
      const { repos } = await makeWith({
        states,
        parties: [{ ...party('pa'), deletedAt: null }, { ...party('pb'), deletedAt: null }],
        products: [{ ...product('prod'), deletedAt: null }],
        couriers: [{ ...courier('cx'), deletedAt: null }],
        requests: [request('r1', 'pa'), request('r2', 'pa'), request('r3', 'pa', del), request('r4', 'pb')],
        requestItems: [
          line('r1-1', 'r1', 'prod'),
          line('r1-2', 'r1', 'prod'), // same request twice: counts once
          line('r3-1', 'r3', 'prod'), // request deleted
          line('r4-1', 'r4', 'prod', del), // line deleted
        ],
        dispatches: [dispatch('d1', 'pa', 'cx'), dispatch('d2', 'pb', 'cx', del), dispatch('d3', 'pb', null)],
      });
      expect(await repos.usage.party('pa')).toEqual({ requests: 2, dispatches: 1 });
      expect(await repos.usage.party('pb')).toEqual({ requests: 1, dispatches: 1 });
      expect(await repos.usage.courier('cx')).toEqual({ requests: 0, dispatches: 1 });
      expect(await repos.usage.product('prod')).toEqual({ requests: 1, dispatches: 0 });
      expect(await repos.usage.party('none')).toEqual({ requests: 0, dispatches: 0 });
    });
  });
}

/** Contract for counters, requests and notifications. `makeEmpty` must return an empty data layer. */
export function runWorkflowRepoContract(name: string, makeEmpty: DataLayerFactory) {
  const audit = { createdBy: null, createdAt: at(0), updatedAt: at(0) };
  const party = (id: string, partyName: string): Omit<Party, 'deletedAt'> => ({
    id,
    code: `PTY-${id}`,
    mobile2: null,
    name: partyName,
    contact: null,
    mobile: null,
    email: null,
    gst: null,
    address: null,
    city: null,
    state: null,
    pin: null,
    industry: null,
    type: 'Existing Customer',
    category: null,
    status: 'Active',
    mergedIntoId: null,
    dupOverride: false,
    assignedUserId: null,
    remarks: null,
    ...audit,
  });
  const req = (id: string, reqNo: string, partyId: string, over: Partial<SampleRequest> = {}): Omit<SampleRequest, 'deletedAt'> => ({
    id,
    reqNo,
    date: '2026-10-01',
    partyId,
    purpose: null,
    priority: 'Normal',
    requiredDispatchDate: null,
    requestedByUserId: null,
    remarks: null,
    status: 'Pending',
    approvedBy: null,
    approvedAt: null,
    ...audit,
    ...over,
  });
  const item = (id: string, requestId: string, lineNo: number, productName: string): Omit<SampleRequestItem, 'deletedAt'> => ({
    id,
    requestId,
    lineNo,
    productId: null,
    productName,
    board: null,
    thickness: null,
    size: null,
    qtyValue: null,
    qtyUnit: null,
    qtyRaw: null,
    ...audit,
  });

  async function seeded() {
    const dl = await makeEmpty();
    const { repos } = dl;
    await repos.users.create(user('u1', { name: 'Asha Marketing', role: 'marketing' }));
    await repos.parties.create(party('pa', 'Alpha Ply'));
    await repos.parties.create(party('pb', 'Beta Boards'));
    await repos.requests.create(req('r1', 'REQ-0001', 'pa', { requestedByUserId: 'u1', createdAt: at(1) }), [
      item('i1', 'r1', 2, 'Teak'),
      item('i2', 'r1', 1, 'OSB 12'),
    ]);
    await repos.requests.create(req('r2', 'REQ-0002', 'pb', { status: 'Approved', date: '2026-10-05', createdAt: at(2) }), [
      item('i3', 'r2', 1, 'MDO'),
    ]);
    await repos.requests.create(req('r3', 'REQ-0010', 'pb', { createdAt: at(3) }), [item('i4', 'r3', 1, 'Teak')]);
    return dl;
  }

  describe(`repo contract (workflow): ${name}`, () => {
    it('requests: views join party, requester and ordered live lines', async () => {
      const { repos } = await seeded();
      const v = await repos.requests.getView('r1');
      expect(v).toMatchObject({ reqNo: 'REQ-0001', partyName: 'Alpha Ply', requestedByName: 'Asha Marketing' });
      expect(v!.items.map((i) => i.productName)).toEqual(['OSB 12', 'Teak']);
      await expect(repos.requests.create(req('rx', 'REQ-0001', 'pa'), [])).rejects.toBeInstanceOf(UniqueViolationError);
    });

    it('requests: search over number, party, products and requester; filters; numeric reqNo sort', async () => {
      const { repos } = await seeded();
      const ids = async (q: Parameters<typeof repos.requests.list>[0]) => (await repos.requests.list(q)).rows.map((r) => r.id);
      expect(await ids({})).toEqual(['r3', 'r2', 'r1']); // -createdAt
      expect(await ids({ q: 'req-0002' })).toEqual(['r2']);
      expect(await ids({ q: 'beta', sort: 'reqNo' })).toEqual(['r2', 'r3']);
      expect(await ids({ q: 'teak', sort: 'reqNo' })).toEqual(['r1', 'r3']);
      expect(await ids({ q: 'asha' })).toEqual(['r1']);
      expect(await ids({ sort: '-reqNo' })).toEqual(['r3', 'r2', 'r1']); // REQ-0010 > REQ-0002
      expect(await ids({ filters: { status: 'Approved' } })).toEqual(['r2']);
      expect(await ids({ filters: { dateFrom: '2026-10-02', dateTo: '2026-10-05' } })).toEqual(['r2']);
      expect(await repos.requests.countByStatus({ q: 'beta', filters: { status: 'Pending' } })).toEqual({
        Pending: 1,
        Approved: 1,
        Dispatched: 0,
        Delivered: 0,
      });
    });

    it('requests: owners, and lists limited to some ids', async () => {
      const { repos } = await seeded();
      expect((await repos.requests.owners()).map((r) => r.id).sort()).toEqual(['r1', 'r2', 'r3']);
      expect((await repos.requests.owners()).find((r) => r.id === 'r1')).toMatchObject({ partyId: 'pa', requestedByUserId: 'u1' });
      const some = await repos.requests.list({ only: ['r1', 'r3'], q: 'req', pageSize: 1 });
      expect([some.total, some.rows.map((r) => r.id)]).toEqual([2, ['r3']]);
      expect((await repos.requests.list({ only: [] })).total).toBe(0);
      const by = await repos.requests.countByStatus({ only: ['r2'] });
      expect([by.Pending, by.Approved]).toEqual([0, 1]);
      expect((await repos.parties.list({ only: ['pb'] })).rows.map((p) => p.id)).toEqual(['pb']);
    });

    it('requests: distinct sizes and boards on live lines of live requests', async () => {
      const { repos } = await seeded();
      await repos.requests.replaceItems('r2', [{ ...item('i5', 'r2', 1, 'MDO'), board: 'Teak', size: '2x2 ft' }, { ...item('i6', 'r2', 2, 'X'), board: 'Teak', size: '  ' }], at(5));
      await repos.requests.replaceItems('r3', [{ ...item('i7', 'r3', 1, 'Y'), board: 'Ash', size: '9x9' }], at(5));
      await repos.requests.softDelete('r3', at(6));
      expect(await repos.requests.usedSizesAndBoards()).toEqual({ sizes: ['2x2 ft'], boardTypes: ['Teak'] });
    });

    it('requests: update, replaceItems, guarded setStatus, soft delete', async () => {
      const { repos } = await seeded();
      expect(await repos.requests.update('r1', { purpose: 'Expo', updatedAt: at(9) })).toMatchObject({ purpose: 'Expo', status: 'Pending' });
      await repos.requests.replaceItems('r1', [item('i9', 'r1', 1, 'Hybrid')], at(9));
      expect((await repos.requests.getView('r1'))!.items.map((i) => i.productName)).toEqual(['Hybrid']);
      expect((await repos.requests.list({ q: 'teak' })).rows.map((r) => r.id)).toEqual(['r3']); // replaced lines no longer match

      expect(await repos.requests.setStatus('r1', ['Pending'], 'Approved', at(10))).toBe(true);
      expect(await repos.requests.setStatus('r1', ['Pending'], 'Approved', at(11))).toBe(false);
      expect((await repos.requests.getById('r1'))?.status).toBe('Approved');

      expect(await repos.requests.softDelete('r1', at(12))).toBe(true);
      expect(await repos.requests.getView('r1')).toBeNull();
      expect(await repos.requests.setStatus('r1', ['Approved'], 'Dispatched', at(13))).toBe(false);
      expect((await repos.requests.countByStatus({})).Approved).toBe(1);
    });

    it('dispatches: joined row, search, overdue filter, guarded setStatus, history order', async () => {
      const { repos } = await seeded();
      const d = (id: string, dspNo: string, over: Partial<Dispatch> = {}): Omit<Dispatch, 'deletedAt'> => ({
        id,
        dspNo,
        date: '2026-10-01',
        partyId: 'pa',
        mode: 'Courier',
        courierId: null,
        courierNameManual: 'Manual Co',
        trackingNo: null,
        vehicleNo: null,
        driverDetails: null,
        expectedDeliveryDate: null,
        freightPaise: 0,
        weightKg: 1,
        dimensions: null,
        productDescription: null,
        linkedRequestId: null,
        remarks: null,
        status: 'Pending',
        deliveredDate: null,
        ...audit,
        ...over,
      });
      await repos.dispatches.create(d('d1', 'DSP-0001', { trackingNo: 'BD-77', linkedRequestId: 'r1', expectedDeliveryDate: '2026-10-03' }));
      await repos.dispatches.create(d('d2', 'DSP-0010', { partyId: 'pb', expectedDeliveryDate: '2026-10-03', status: 'Delivered', deliveredDate: '2026-10-03' }));
      await expect(repos.dispatches.create(d('dx', 'DSP-0001'))).rejects.toBeInstanceOf(UniqueViolationError);

      expect(await repos.dispatches.getRow('d1')).toMatchObject({ partyName: 'Alpha Ply', courierName: 'Manual Co', courierTemplate: null, linkedRequestNo: 'REQ-0001' });
      const ids = async (q: Parameters<typeof repos.dispatches.list>[0]) => (await repos.dispatches.list(q)).rows.map((r) => r.id);
      expect(await ids({ q: 'bd-77' })).toEqual(['d1']);
      expect(await ids({ q: 'beta' })).toEqual(['d2']);
      expect(await ids({ sort: '-dspNo' })).toEqual(['d2', 'd1']);
      expect(await ids({ filters: { overdueBefore: '2026-10-04' } })).toEqual(['d1']); // d2 is Delivered
      expect(await ids({ filters: { overdueBefore: '2026-10-03' } })).toEqual([]);

      expect(await repos.dispatches.setStatus('d1', 'Packed', 'Dispatched', at(5))).toBe(false);
      expect(await repos.dispatches.setStatus('d1', 'Pending', 'Dispatched', at(5))).toBe(true);
      const h = (id: string, status: Dispatch['status'], changedAt: string) => ({
        id,
        dispatchId: 'd1',
        status,
        changedBy: 'u1',
        changedAt,
        note: null,
        ...audit,
      });
      await repos.dispatches.appendHistory(h('h2', 'Dispatched', at(5)));
      await repos.dispatches.appendHistory(h('h1', 'Pending', at(1)));
      expect((await repos.dispatches.history('d1')).map((x) => [x.id, x.changedByName])).toEqual([
        ['h1', 'Asha Marketing'],
        ['h2', 'Asha Marketing'],
      ]);
      expect(await repos.usage.requestDispatches('r1')).toBe(1);

      expect(await repos.dispatches.countByStatus({ filters: { status: 'Pending', partyId: 'pa' } })).toMatchObject({
        Pending: 0,
        Dispatched: 1,
        Delivered: 0,
      });
      expect((await repos.dispatches.countByStatus({})).Delivered).toBe(1);
      await repos.dispatches.appendHistory(h('h3', 'Dispatched', at(2)));
      expect(await repos.dispatches.latestStatusAt('Dispatched', ['d1', 'd2'])).toEqual({ d1: at(5) });
      expect(await repos.dispatches.latestStatusAt('Delivered', ['d1'])).toEqual({});

      await repos.dispatches.softDelete('d1', at(9));
      expect(await repos.dispatches.getRow('d1')).toBeNull();
      expect(await repos.usage.requestDispatches('r1')).toBe(0);
    });

    it('notifications: create and list newest first with filters', async () => {
      const { repos } = await makeEmpty();
      const n = (id: string, createdAt: string, entityId: string | null) => ({
        id,
        type: 'info' as const,
        title: 'T',
        message: `m ${id}`,
        entityType: entityId ? ('request' as const) : null,
        entityId,
        targetUserId: null,
        createdBy: null,
        createdAt,
        updatedAt: createdAt,
      });
      await repos.users.create(user('u1')); // read state and targets belong to real users
      await repos.users.create(user('u2'));
      await repos.notifications.create(n('n1', at(1), 'r1'));
      await repos.notifications.create(n('n2', at(2), null));
      expect((await repos.notifications.list({})).rows.map((x) => x.id)).toEqual(['n2', 'n1']);
      expect((await repos.notifications.list({ filters: { entityId: 'r1' } })).rows.map((x) => x.id)).toEqual(['n1']);

      // Per-user state.
      await repos.notifications.create({ ...n('n3', at(3), null), targetUserId: 'u2' });
      const ids = async (u: string, q = {}) => (await repos.notifications.listForUser(u, q)).rows.map((x) => [x.id, x.read]);
      expect(await ids('u1')).toEqual([['n2', false], ['n1', false]]);
      expect(await ids('u2')).toEqual([['n3', false], ['n2', false], ['n1', false]]);
      expect(await repos.notifications.markRead('u1', ['n1', 'n3'], at(5))).toBe(1); // n3 isn't visible to u1
      expect(await ids('u1')).toEqual([['n2', false], ['n1', true]]);
      expect(await repos.notifications.unreadCount('u1')).toBe(1);
      expect(await repos.notifications.unreadCount('u2')).toBe(3);
      expect(await ids('u1', { filters: { unread: true } })).toEqual([['n2', false]]);

      expect(await repos.notifications.markAllRead('u2', at(6), at(2))).toBe(2); // n1, n2; n3 is newer
      expect(await repos.notifications.unreadCount('u2')).toBe(1);

      expect(await repos.notifications.dismiss('u2', at(7), { ids: ['n3'] })).toBe(1);
      expect(await ids('u2')).toEqual([['n2', true], ['n1', true]]);
      expect(await repos.notifications.unreadCount('u2')).toBe(0);
      expect(await repos.notifications.dismiss('u1', at(8), {})).toBe(2);
      expect(await ids('u1')).toEqual([]);
      expect(await ids('u2')).toHaveLength(2); // u1's clear doesn't touch u2
      expect((await repos.notifications.list({})).total).toBe(3);
    });
  });
}

/** Vendors module repos. `make` returns an EMPTY data layer. */
export function runVendorRepoContract(name: string, make: DataLayerFactory) {
  const audit = { createdBy: null, createdAt: at(0), updatedAt: at(0) };
  const cat = (id: string, name: string, sortOrder: number): Omit<VendorCategory, 'deletedAt'> => ({
    id, name, icon: null, color: 'grey', description: null, sortOrder, status: 'active', notes: null, ...audit,
  });
  const product = (id: string, code: string, name: string, categoryId: string): Omit<VendorProduct, 'deletedAt'> => ({
    id, code, name, categoryId, unit: 'MT', altUnit: null, convFactor: null, hsn: null, gstRate: null, moq: null, leadTimeDays: null,
    description: null, notes: null, ...audit,
  });
  const vendor = (id: string, over: Partial<Vendor> = {}): Omit<Vendor, 'deletedAt'> => ({
    id, code: id.toUpperCase(), name: `Vendor ${id}`, type: null, yearEstablished: null, categoryIds: [], productIds: [],
    contact: null, designation: null, phone: null, email: null, address: null, pincode: null, city: null, state: null,
    website: null, gst: null, pan: null, msme: null, paymentTerms: null, bank: null, branch: null, accountNo: null, ifsc: null, documents: [], rating: null,
    notes: null, status: 'pending', submittedAt: null, approvedAt: null, approvedBy: null, activatedAt: null, activatedBy: null,
    blacklistReason: null, blacklistedAt: null, blacklistedBy: null, ...audit, ...over,
  });

  describe(`repo contract (vendors): ${name}`, () => {
    it('categories: listAll by sortOrder then name; names unique ignoring case among live rows', async () => {
      const { repos } = await make();
      await repos.vendorCategories.create(cat('b', 'Resin', 2));
      await repos.vendorCategories.create(cat('a', 'Timber', 1));
      await repos.vendorCategories.create(cat('c', 'Packaging', 2));
      expect((await repos.vendorCategories.listAll()).map((c) => c.id)).toEqual(['a', 'c', 'b']);
      await expect(repos.vendorCategories.create(cat('d', 'TIMBER', 3))).rejects.toBeInstanceOf(UniqueViolationError);
      expect((await repos.vendorCategories.getByName(' resin '))?.id).toBe('b');
      await repos.vendorCategories.softDelete('a', at(1));
      await expect(repos.vendorCategories.create(cat('e', 'Timber', 3))).resolves.toBeTruthy();
    });

    it('products: code and name unique; filter by category; count per category', async () => {
      const { repos } = await make();
      await repos.vendorCategories.create(cat('c1', 'Resin', 1)); // products belong to real categories
      await repos.vendorCategories.create(cat('c2', 'Timber', 2));
      await repos.vendorProducts.create(product('p1', 'P-1', 'MDI Resin', 'c1'));
      await repos.vendorProducts.create(product('p2', 'P-2', 'Dry Strands', 'c2'));
      await expect(repos.vendorProducts.create(product('p3', 'p-1', 'Other', 'c1'))).rejects.toBeInstanceOf(UniqueViolationError);
      await expect(repos.vendorProducts.create(product('p4', 'P-4', 'mdi resin', 'c1'))).rejects.toBeInstanceOf(UniqueViolationError);
      expect((await repos.vendorProducts.list({ filters: { categoryId: 'c2' } })).rows.map((p) => p.id)).toEqual(['p2']);
      expect((await repos.vendorProducts.listAll()).map((p) => p.id)).toEqual(['p2', 'p1']);
      expect(Object.fromEntries(await repos.vendorProducts.countByCategory())).toEqual({ c1: 1, c2: 1 });
    });

    it('vendors: filters (status, categoryId, state ignoring case), code unique, counts', async () => {
      const { repos } = await make();
      // Linked categories and products exist.
      await repos.vendorCategories.create(cat('c1', 'Resin', 1));
      await repos.vendorCategories.create(cat('c2', 'Timber', 2));
      await repos.vendorProducts.create(product('p1', 'P-1', 'MDI Resin', 'c1'));
      await repos.vendorProducts.create(product('p2', 'P-2', 'Dry Strands', 'c2'));
      await repos.vendors.create(vendor('v1', { status: 'active', categoryIds: ['c1'], productIds: ['p1'], state: 'Gujarat', rating: 4 }));
      await repos.vendors.create(vendor('v2', { categoryIds: ['c1', 'c2'], productIds: ['p1', 'p2'], state: 'Maharashtra', rating: 5 }));
      await repos.vendors.create(vendor('v3', { status: 'blacklisted', blacklistReason: 'Quality', categoryIds: ['c2'] }));
      await expect(repos.vendors.create(vendor('v4', { code: 'v1' }))).rejects.toBeInstanceOf(UniqueViolationError);
      const ids = async (filters: object, sort?: string) => (await repos.vendors.list({ filters, sort })).rows.map((v) => v.id);
      expect(await ids({ status: 'active' })).toEqual(['v1']);
      expect(await ids({ categoryId: 'c1' }, '-rating')).toEqual(['v2', 'v1']);
      expect(await ids({ state: 'gujarat' })).toEqual(['v1']);
      expect(await repos.vendors.countByStatus()).toEqual({ pending: 1, approved: 0, active: 1, inactive: 0, blacklisted: 1 });
      expect(await repos.vendors.countUsingCategory('c2')).toBe(2);
      expect(await repos.vendors.countUsingProduct('p1')).toBe(2);
      expect((await repos.vendors.findByName('VENDOR  v2')).map((v) => v.id)).toEqual(['v2']);
      // Link lists round-trip in the order given.
      expect((await repos.vendors.update('v2', { productIds: ['p2', 'p1'], updatedAt: at(1) }))?.productIds).toEqual(['p2', 'p1']);
      await repos.vendors.softDelete('v2', at(2));
      expect(await repos.vendors.countUsingProduct('p1')).toBe(1);
      expect((await repos.vendors.listAll()).map((v) => v.id).sort()).toEqual(['v1', 'v3']);
    });

    it('tnc: search title and body; filter category', async () => {
      const { repos } = await make();
      const tnc = (id: string, title: string, category: TncClause['category'], body: string): Omit<TncClause, 'deletedAt'> => ({
        id, title, category, version: '1.0', body, summary: null, status: 'active', appliesTo: 'all', notes: null, ...audit,
      });
      await repos.tnc.create(tnc('t1', 'Payment', 'Payment', 'Pay in 30 days'));
      await repos.tnc.create(tnc('t2', 'Warranty', 'Warranty', 'Twelve months'));
      expect((await repos.tnc.list({ q: 'twelve' })).rows.map((t) => t.id)).toEqual(['t2']);
      expect((await repos.tnc.list({ filters: { category: 'Payment' } })).rows.map((t) => t.id)).toEqual(['t1']);
    });
  });
}

/** Purchase module repos. `make` returns an EMPTY data layer. */
export function runPurchaseRepoContract(name: string, make: DataLayerFactory) {
  const audit = { createdBy: null, createdAt: at(0), updatedAt: at(0) };
  const { deletedAt: _d, ...e } = purchaseEntry('x');
  const entry = (id: string, over: Partial<typeof e> = {}) => ({ ...e, id, ...over });

  describe(`repo contract (purchase): ${name}`, () => {
    it('entries: FY and month filters, date range oldest first, invoice lookup ignoring case and spaces, lot numbers', async () => {
      const { repos } = await make();
      await repos.purchaseEntries.create(entry('a', { date: '2026-03-31', lotNo: 'N09' }));
      await repos.purchaseEntries.create(entry('b', { date: '2026-04-01', lotNo: 'N01', invoiceNo: 'GT/1/26-27' }));
      await repos.purchaseEntries.create(entry('c', { date: '2026-05-10', lotNo: 'N02', material: 'resin' }));
      const ids = async (filters: object) => (await repos.purchaseEntries.list({ filters })).rows.map((r) => r.id);
      expect(await ids({ fy: '2026-27' })).toEqual(['c', 'b']);
      expect(await ids({ month: '2026-03' })).toEqual(['a']);
      expect((await repos.purchaseEntries.listBetween('2026-03-01', '2026-04-30')).map((r) => r.id)).toEqual(['a', 'b']);
      // Services ask for everything as 0000-01-01 … 9999-12-31.
      expect((await repos.purchaseEntries.listBetween('0000-01-01', '9999-12-31')).map((r) => r.id)).toEqual(['a', 'b', 'c']);
      expect(await repos.purchaseReturns.listBetween('0000-01-01', '9999-12-31')).toEqual([]);
      expect((await repos.purchaseEntries.findByInvoice('TM  nilgiri supplier', 'gt/1/ 26-27')).map((r) => r.id)).toEqual(['b']);
      expect(await repos.purchaseEntries.lotNos('nilgiri', '2026-04-01', '2027-03-31')).toEqual(['N01']);
      await repos.purchaseEntries.softDelete('b', at(1));
      expect(await ids({ fy: '2026-27' })).toEqual(['c']);
    });

    it('orders: PO number unique ignoring case; listAll newest first by material', async () => {
      const { repos } = await make();
      const po = (id: string, poNo: string, date: string, material: PurchaseOrder['material'] = 'nilgiri'): Omit<PurchaseOrder, 'deletedAt'> => ({
        id, poNo, date, material, vendorId: null, vendorName: 'V', qty: 1, ratePaise: 1, lines: [], taxType: 'SG+CG', gstPct: 18, freightPaise: 0, paymentTerms: null, deliveryTerms: null, deliveryDate: null, quotationRef: null, reviewedBy: null, reviewedAt: null, remarks: null, tncIds: [], status: 'pending', approvedBy: null, approvedAt: null, ...audit,
      });
      await repos.purchaseOrders.create(po('p1', 'PO-1', '2026-04-01'));
      await repos.purchaseOrders.create(po('p2', 'PO-2', '2026-05-01'));
      await repos.purchaseOrders.create(po('p3', 'PO-3', '2026-06-01', 'resin'));
      await expect(repos.purchaseOrders.create(po('p4', 'po-1', '2026-04-01'))).rejects.toBeInstanceOf(UniqueViolationError);
      expect((await repos.purchaseOrders.listAll({ material: 'nilgiri' })).map((p) => p.id)).toEqual(['p2', 'p1']);
      expect((await repos.purchaseOrders.getByPoNo('po-3'))?.id).toBe('p3');
    });

    it('opening stock put keeps createdAt; dated consumption between two dates', async () => {
      const { repos } = await make();
      const os = { fy: '2026-27', asOnDate: '2026-03-31', items: [], status: 'draft' as const, approvedBy: null, approvedAt: null, ...audit };
      await repos.openingStock.put(os);
      const again = await repos.openingStock.put({ ...os, status: 'pending', createdAt: at(5), updatedAt: at(5) });
      expect(again).toMatchObject({ status: 'pending', createdAt: at(0), updatedAt: at(5) });
      const use = (id: string, date: string, key: string, qty: number) => repos.consumption.create({ id, date, key, qty, remarks: null, ...audit });
      await use('c1', '2026-05-02', 'resin', 10);
      await use('c2', '2026-04-01', 'nilgiri::Eucalyptus logs', 12.5);
      await use('c3', '2026-03-31', 'resin', 99);
      await use('c4', '2026-06-01', 'resin', 7);
      await repos.consumption.softDelete('c4', at(3));
      expect((await repos.consumption.listBetween('2026-04-01', '2026-06-30')).map((c) => [c.id, c.date, c.qty])).toEqual([
        ['c2', '2026-04-01', 12.5],
        ['c1', '2026-05-02', 10],
      ]);
      expect((await repos.consumption.getById('c1'))?.key).toBe('resin');
    });

    it('documents: counts per entry and type ignore deleted rows', async () => {
      const { repos } = await make();
      const doc = (id: string, entryId: string | null, type: PurchaseDocument['type']): Omit<PurchaseDocument, 'deletedAt'> => ({
        id, name: `${id}.pdf`, type, mime: 'application/pdf', sizeBytes: 1, blobKey: id, entryId, ...audit,
      });
      await repos.purchaseEntries.create(entry('e1')); // documents attach to a real entry
      await repos.purchaseDocuments.create(doc('d1', 'e1', 'Invoice'));
      await repos.purchaseDocuments.create(doc('d2', 'e1', 'Photo'));
      await repos.purchaseDocuments.create(doc('d3', null, 'Invoice'));
      await repos.purchaseDocuments.softDelete('d2', at(1));
      expect(Object.fromEntries(await repos.purchaseDocuments.countByEntry(['e1', 'e2']))).toEqual({ e1: 1 });
      expect(await repos.purchaseDocuments.countByType()).toEqual({ Invoice: 2 });
    });

    it('types: unique per kind ignoring case', async () => {
      const { repos } = await make();
      const t = (id: string, kind: 'nilgiri_species' | 'face_veneer', n: string) => ({ id, kind, name: n, sortOrder: 1, ...audit });
      await repos.purchaseTypes.create(t('t1', 'face_veneer', 'Other'));
      await repos.purchaseTypes.create(t('t2', 'nilgiri_species', 'Other'));
      await expect(repos.purchaseTypes.create(t('t3', 'face_veneer', 'OTHER'))).rejects.toBeInstanceOf(UniqueViolationError);
      expect((await repos.purchaseTypes.listAll('face_veneer')).map((x) => x.id)).toEqual(['t1']);
    });
  });
}

export function runStoresRepoContract(name: string, make: DataLayerFactory) {
  const row = <T extends { deletedAt: string | null }>(r: T) => {
    const { deletedAt: _d, ...rest } = r;
    return rest;
  };

  describe(`repo contract (stores): ${name}`, () => {
    it('MRNs: number unique ignoring case; material / status / date / FY filters; pending oldest first; per-day count', async () => {
      const { repos } = await make();
      await repos.mrns.create(row(mrn('a', 1, { date: '2026-03-30', createdAt: at(0), items: [{ id: 'a1', itemId: null, itemName: null, material: 'kraft', approxQty: 1, challanQty: null, unit: 'Nos', packages: null, condition: null, remarks: null }] })));
      await repos.mrns.create(row(mrn('b', 2, { date: '2026-04-02', time: '09:00', createdAt: at(1) })));
      await repos.mrns.create(row(mrn('c', 3, { date: '2026-04-01', status: 'grn_created', createdAt: at(2) })));
      await expect(repos.mrns.create(row(mrn('d', 1)))).rejects.toBeInstanceOf(UniqueViolationError);
      const ids = async (filters: object, q?: string) => (await repos.mrns.list({ filters, q })).rows.map((r) => r.id);
      expect(await ids({})).toEqual(['c', 'b', 'a']);
      expect(await ids({ material: 'kraft' })).toEqual(['a']);
      expect(await ids({ status: 'pending_grn' })).toEqual(['b', 'a']);
      expect(await ids({ from: '2026-04-01', to: '2026-04-01' })).toEqual(['c']);
      expect(await ids({ fy: '2026-27' })).toEqual(['c', 'b']);
      expect(await ids({}, 'mrn/26-27/0002')).toEqual(['b']);
      expect((await repos.mrns.listPending()).map((r) => r.id)).toEqual(['a', 'b']);
      expect(await repos.mrns.countByDate('2026-04-02')).toBe(1);
      expect((await repos.mrns.getByMrnNo('mrn/26-27/0003'))?.id).toBe('c');
      await repos.mrns.softDelete('b', at(3));
      expect((await repos.mrns.listPending()).map((r) => r.id)).toEqual(['a']);
    });

    it('GRNs: lookup by MRN; status / accounted filters; counts per status', async () => {
      const { repos } = await make();
      // Each GRN receives a real MRN (and its lines).
      const [m, m2, m3] = [mrn('m', 1), mrn('m2', 2), mrn('m3', 3)];
      for (const x of [m, m2, m3]) await repos.mrns.create(row(x));
      await repos.grns.create(row(grn('g1', 1, m)));
      await repos.grns.create(row(grn('g2', 2, m2, { status: 'approved', createdAt: at(1) })));
      await repos.grns.create(row(grn('g3', 3, m3, { status: 'approved', accounted: true, voucherNo: 'V1', createdAt: at(2) })));
      await expect(repos.grns.create(row(grn('g4', 1, m)))).rejects.toBeInstanceOf(UniqueViolationError);
      expect((await repos.grns.getByMrn('m2'))?.id).toBe('g2');
      expect((await repos.grns.getByGrnNo('grn/26-27/0003'))?.id).toBe('g3');
      const ids = async (filters: object) => (await repos.grns.list({ filters })).rows.map((r) => r.id);
      expect(await ids({ status: 'approved', accounted: false })).toEqual(['g2']);
      expect(await ids({ accounted: true })).toEqual(['g3']);
      expect(await repos.grns.countByStatus()).toEqual({ draft: 1, reviewed: 0, approved: 2, unaccounted: 1 });
      await repos.grns.softDelete('g1', at(3));
      expect(await repos.grns.getByMrn('m')).toBeNull();
    });
  });
}

export function runStockRepoContract(name: string, make: DataLayerFactory) {
  const strip = <T extends { deletedAt: string | null }>(r: T) => {
    const { deletedAt: _d, ...rest } = r;
    return rest;
  };
  const group = (id: string, prefix: string, sortOrder: number) => ({
    id, prefix, label: prefix, family: 'OC' as const, dept: 'Stock (GRA)' as const, size: null, grade: null, unit: 'pcs', thicknesses: ['12'], sortOrder, createdBy: null, createdAt: at(0), updatedAt: at(0),
  });

  /** The fixtures' SKU groups (reference data in a real database). */
  const fixtureGroups = async (repos: DataLayer['repos']) => {
    for (const [i, prefix] of ['OC-611', 'OC-I01', 'OC-621', 'RM-05000'].entries()) await repos.skuGroups.create({ ...group(`skug-${prefix.toLowerCase()}`, prefix, i + 1) });
  };

  describe(`repo contract (stock): ${name}`, () => {
    it('groups: prefix unique ignoring case; listAll by sortOrder', async () => {
      const { repos } = await make();
      await repos.skuGroups.create(group('g2', 'OC-621', 2));
      await repos.skuGroups.create(group('g1', 'OC-611', 1));
      await expect(repos.skuGroups.create(group('g3', 'oc-611', 3))).rejects.toBeInstanceOf(UniqueViolationError);
      expect((await repos.skuGroups.listAll()).map((g) => g.id)).toEqual(['g1', 'g2']);
      expect((await repos.skuGroups.getByPrefix('oc-621'))?.id).toBe('g2');
      await repos.skuGroups.softDelete('g1', at(1));
      expect(await repos.skuGroups.getByPrefix('OC-611')).toBeNull();
    });

    it('slips: search both SKUs, type / date / sku filters; listAll oldest first; soft delete', async () => {
      const { repos } = await make();
      await fixtureGroups(repos);
      const f = stockFixtures();
      const s1 = f.skSlips[0]!;
      await repos.stockSlips.create(strip({ ...s1, id: 'b', date: '2026-09-20', slipNo: 'MRS/2026/001', type: 'SRS' as const }));
      await repos.stockSlips.create(strip(s1));
      const ids = async (q: object) => (await repos.stockSlips.list(q)).rows.map((r) => r.id);
      expect(await ids({ q: 'oc-i0112' })).toEqual(['sl-1', 'b']);
      expect(await ids({ filters: { type: 'SRS' } })).toEqual(['b']);
      expect(await ids({ filters: { from: '2026-09-15' } })).toEqual(['b']);
      expect(await ids({ filters: { sku: 'OC-61112' } })).toEqual(['sl-1', 'b']);
      expect((await repos.stockSlips.listAll()).map((r) => r.id)).toEqual(['sl-1', 'b']);
      await repos.stockSlips.softDelete('b', at(2));
      expect((await repos.stockSlips.listAll()).map((r) => r.id)).toEqual(['sl-1']);
    });

    it('opening and reclass: listAll oldest first, soft delete', async () => {
      const { repos } = await make();
      await fixtureGroups(repos);
      const f = stockFixtures();
      for (const o of [...f.skOpening].reverse()) await repos.stockOpening.create(strip(o));
      await repos.reclasses.create(strip(f.skReclass[0]!));
      expect((await repos.stockOpening.listAll()).map((o) => o.id)).toEqual(['op-1', 'op-2']);
      await repos.stockOpening.softDelete('op-1', at(1));
      expect((await repos.stockOpening.listAll()).map((o) => o.id)).toEqual(['op-2']);
      expect((await repos.reclasses.getById('rc-1'))?.strNo).toBe('STR/2026/001');
    });
  });
}

export function runProductionRepoContract(name: string, make: DataLayerFactory) {
  const strip = <T extends { deletedAt: string | null }>(r: T) => {
    const { deletedAt: _d, ...rest } = r;
    return rest;
  };

  describe(`repo contract (production): ${name}`, () => {
    it('documents: number unique; FY / date / workflow filters; search; listAll oldest first', async () => {
      const { repos } = await make();
      const hp = productionFixtures().prHotpress[0]!;
      await repos.prodHotpress.create(strip({ ...hp, id: 'b', docNo: 'HP-0002', date: '2026-03-31', operator: 'Suresh', createdAt: at(1) }));
      await repos.prodHotpress.create(strip(hp));
      await expect(repos.prodHotpress.create(strip({ ...hp, id: 'c' }))).rejects.toBeInstanceOf(UniqueViolationError);
      const ids = async (q: object) => (await repos.prodHotpress.list(q)).rows.map((r) => r.id);
      expect(await ids({})).toEqual(['hp-1', 'b']);
      expect(await ids({ filters: { fy: '2025-26' } })).toEqual(['b']);
      expect(await ids({ filters: { from: '2026-04-01' } })).toEqual(['hp-1']);
      expect(await ids({ q: 'suresh' })).toEqual(['b']);
      await repos.prodHotpress.update('hp-1', { wfState: 'review', updatedAt: at(2) });
      expect(await ids({ filters: { wfState: 'review' } })).toEqual(['hp-1']);
      expect((await repos.prodHotpress.listAll()).map((r) => r.id)).toEqual(['b', 'hp-1']);
      await repos.prodHotpress.softDelete('b', at(3));
      expect(await ids({})).toEqual(['hp-1']);
    });

    it('every report kind reads back exactly as saved, lines included', async () => {
      const { repos } = await make();
      const f = productionFixtures();
      // Lots point at purchase entries.
      for (const id of ['pe-1', 'pe-2']) await repos.purchaseEntries.create(strip(purchaseEntry(id)));
      const roundTrip = async <T extends { id: string; deletedAt: string | null }>(repo: { create(r: never): Promise<T>; getById(id: string): Promise<T | null> }, row: T) => {
        await repo.create(strip(row) as never);
        expect(await repo.getById(row.id)).toEqual({ ...row, deletedAt: null });
      };
      await roundTrip(repos.prodHotpress, f.prHotpress[0]!);
      await roundTrip(repos.prodCutting, f.prCutting[0]!);
      await roundTrip(repos.prodChipping, f.prChipping[0]!);
      await roundTrip(repos.wipBatches, f.prWip[0]!);
      await roundTrip(repos.prodResin, f.prResin[0]!);
      await roundTrip(repos.mattBatches, f.prMatt[0]!);
      await roundTrip(repos.prodPlans, f.prPlans[0]!);
      await roundTrip(repos.prodSummary, f.prSummary[0]!);
      await roundTrip(repos.prodMdo, f.prMdo[0]!);
      // Lines are replaced by an update.
      const hp = f.prHotpress[0]!;
      const charges = [{ ...hp.charges[0]!, pcs: 1 }];
      expect((await repos.prodHotpress.update(hp.id, { charges, updatedAt: at(5) }))?.charges).toEqual(charges);
    });

    it('matt batches and WIP: status filter, lookup by chipping, adjustments oldest first', async () => {
      const { repos } = await make();
      const f = productionFixtures();
      await repos.mattBatches.create(strip(f.prMatt[0]!));
      await repos.mattBatches.create(strip({ ...f.prMatt[0]!, id: 'm2', docNo: 'MWB-0002', status: 'closed' as const }));
      expect((await repos.mattBatches.list({ filters: { status: 'closed' } })).rows.map((r) => r.id)).toEqual(['m2']);
      await repos.prodChipping.create(strip({ ...f.prChipping[0]!, lots: [] })); // the WIP batch's chipping report
      await repos.wipBatches.create(strip(f.prWip[0]!));
      expect((await repos.wipBatches.getByChipping('ch-1'))?.docNo).toBe('WIP-0001');
      await repos.wipAdjustments.create({ id: 'a2', wipId: 'wip-1', date: '2026-09-25', qty: 5, reason: 'x', createdBy: null, createdAt: at(2), updatedAt: at(2) });
      await repos.wipAdjustments.create({ id: 'a1', wipId: 'wip-1', date: '2026-09-24', qty: -5, reason: 'y', createdBy: null, createdAt: at(1), updatedAt: at(1) });
      expect((await repos.wipAdjustments.listAll()).map((a) => a.id)).toEqual(['a1', 'a2']);
    });
  });
}

export function runSalesRepoContract(name: string, make: DataLayerFactory) {
  const strip = <T extends { deletedAt: string | null }>(r: T) => {
    const { deletedAt: _d, ...rest } = r;
    return rest;
  };

  /** What the documents point at: their parties, item sli-1 and the approving user. */
  const salesParents = async (repos: DataLayer['repos']) => {
    for (const c of salesFixtures().slCustomers) await repos.salesCustomers.create(strip(c));
    await repos.salesItems.create({ ...REF_SALES_ITEMS[0]!, weightKg: 0, createdBy: null, createdAt: at(0), updatedAt: at(0) });
    await repos.users.create(user('u-admin'));
  };

  describe(`repo contract (sales): ${name}`, () => {
    it('parties: name unique (case and spaces ignored); search, state filter, name order; lookup by name', async () => {
      const { repos } = await make();
      const f = salesFixtures();
      for (const c of f.slCustomers) await repos.salesCustomers.create(strip(c));
      await expect(repos.salesCustomers.create(strip({ ...f.slCustomers[0]!, id: 'dup', name: ' gujarat  traders ' }))).rejects.toBeInstanceOf(UniqueViolationError);
      expect((await repos.salesCustomers.list({})).rows.map((c) => c.id)).toEqual(['slc-g', 'slc-m', 'slc-x']);
      expect((await repos.salesCustomers.list({ filters: { state: 'GUJARAT' } })).rows.map((c) => c.id)).toEqual(['slc-g', 'slc-x']);
      expect((await repos.salesCustomers.list({ q: '27BBBBB' })).rows.map((c) => c.id)).toEqual(['slc-m']);
      expect((await repos.salesCustomers.getByName('maharashtra   boards'))?.id).toBe('slc-m');
      await repos.salesCustomers.softDelete('slc-x', at(1));
      expect((await repos.salesCustomers.listAll()).map((c) => c.id)).toEqual(['slc-g', 'slc-m']);
    });

    it('documents: number unique; firm / status / date / FY filters; numeric number sort; search by party and PO', async () => {
      const { repos } = await make();
      await salesParents(repos);
      const f = salesFixtures();
      for (const o of f.slOrders) await repos.salesOrders.create(strip(o));
      await repos.salesOrders.create(strip({ ...f.slOrders[0]!, id: 'so-10', soNo: 'SO/10/26-27', date: '2026-03-20', firm: 'osb' as const, status: 'cancelled' as const, createdAt: at(1) }));
      await expect(repos.salesOrders.create(strip({ ...f.slOrders[0]!, id: 'x', soNo: 'so/1/26-27' }))).rejects.toBeInstanceOf(UniqueViolationError);
      const ids = async (q: object) => (await repos.salesOrders.list(q)).rows.map((r) => r.id);
      expect(await ids({})).toEqual(['so-2', 'so-1', 'so-10']);
      expect(await ids({ sort: '-soNo' })).toEqual(['so-10', 'so-2', 'so-1']);
      expect(await ids({ filters: { firm: 'osb' } })).toEqual(['so-10']);
      expect(await ids({ filters: { status: 'draft' } })).toEqual(['so-2']);
      expect(await ids({ filters: { fy: '2025-26' } })).toEqual(['so-10']);
      expect(await ids({ filters: { from: '2026-09-10', to: '2026-09-30' } })).toEqual(['so-2']);
      expect(await ids({ q: 'po-77', filters: { firm: 'llp' } })).toEqual(['so-1']);
      expect(await ids({ filters: { city: 'PUNE' } })).toEqual(['so-2']);
      expect((await repos.salesOrders.getByNo('SO/2/26-27'))?.id).toBe('so-2');

      for (const i of f.slInvoices) await repos.salesInvoices.create(strip(i));
      // Documents read back exactly as saved: lines, dispatch details, every field.
      expect(await repos.salesOrders.getById('so-1')).toEqual({ ...f.slOrders[0]!, deletedAt: null });
      expect(await repos.salesInvoices.getById('inv-2')).toEqual({ ...f.slInvoices[1]!, deletedAt: null });
      await repos.proformas.create(strip(f.slProformas[0]!));
      expect(await repos.proformas.getById(f.slProformas[0]!.id)).toEqual({ ...f.slProformas[0]!, deletedAt: null });
      expect((await repos.salesInvoices.list({ filters: { status: 'approved' } })).rows.map((r) => r.id)).toEqual(['inv-2']);
      expect((await repos.salesInvoices.list({ sort: 'totalPaise' })).rows.map((r) => r.id)).toEqual(['inv-2', 'inv-1']);
    });

    it('price entries, FG stock and inter-company: create, update, soft delete; inter-company date filter', async () => {
      const { repos } = await make();
      await salesParents(repos);
      const f = salesFixtures();
      await repos.salesPrices.create(strip(f.slPrices[0]!));
      await repos.salesPrices.update('pl-1', { ratePaise: 45000, updatedAt: at(1) });
      expect((await repos.salesPrices.getById('pl-1'))?.ratePaise).toBe(45000);
      await repos.salesPrices.softDelete('pl-1', at(2));
      expect(await repos.salesPrices.listAll()).toEqual([]);
      await repos.fgStock.create(strip(f.slFgStock[0]!));
      expect((await repos.fgStock.listAll()).length).toBe(1);
      await repos.intercompany.create(strip(f.slIntercompany[0]!));
      await repos.intercompany.create(strip({ ...f.slIntercompany[0]!, id: 'ic-2', billingDoc: 'SPL/09/26-27', billingDate: '2026-08-01' }));
      await expect(repos.intercompany.create(strip({ ...f.slIntercompany[0]!, id: 'ic-3' }))).rejects.toBeInstanceOf(UniqueViolationError);
      expect((await repos.intercompany.list({ filters: { from: '2026-09-01' } })).rows.map((r) => r.id)).toEqual(['ic-1']);
      expect((await repos.intercompany.list({})).rows.map((r) => r.id)).toEqual(['ic-1', 'ic-2']);
    });
  });
}

export function runCrmRepoContract(name: string, make: DataLayerFactory) {
  const strip = <T extends { deletedAt: string | null }>(r: T) => {
    const { deletedAt: _d, ...rest } = r;
    return rest;
  };

  describe(`repo contract (crm): ${name}`, () => {
    it('leads: search, stage and converted filters, newest first; follow-ups by date range and customer', async () => {
      const { repos } = await make();
      const f = crmFixtures();
      for (const l of f.crmLeads) await repos.crmLeads.create(strip(l));
      await repos.crmLeads.create(strip({ ...f.crmLeads[0]!, id: 'crl-c', dateAdded: '2026-09-20', companyName: 'Zeta Panels', mobile: '9000000000', createdAt: at(1) }));
      const ids = async (q: object) => (await repos.crmLeads.list(q)).rows.map((r) => r.id);
      expect(await ids({})).toEqual(['crl-c', 'crl-b', 'crl-a']); // same date: later-inserted first
      expect(await ids({ filters: { converted: true } })).toEqual(['crl-b']);
      expect(await ids({ filters: { stage: 'Qualified' } })).toEqual(['crl-b']);
      expect(await ids({ q: 'zeta' })).toEqual(['crl-c']);
      for (const c of f.crmCustomers) await repos.crmCustomers.create(strip(c)); // follow-ups belong to real customers
      for (const x of f.crmFollowups) await repos.crmFollowups.create(strip(x));
      expect((await repos.crmFollowups.list({ filters: { from: '2026-09-21', customerId: 'crc-a' } })).rows.map((r) => r.id)).toEqual(['fu-2', 'fu-1']);
      expect((await repos.crmFollowups.list({ filters: { status: 'Completed' } })).rows.map((r) => r.id)).toEqual(['fu-3']);
    });

    it('unique quotation and order numbers and master names; soft delete hides rows', async () => {
      const { repos } = await make();
      const f = crmFixtures();
      // A quotation belongs to a real customer and opportunity.
      for (const c of f.crmCustomers) await repos.crmCustomers.create(strip(c));
      for (const o of f.crmOpportunities) await repos.crmOpportunities.create(strip(o));
      await repos.crmQuotations.create(strip(f.crmQuotations[0]!));
      await expect(repos.crmQuotations.create(strip({ ...f.crmQuotations[0]!, id: 'qt-2', quoteNo: 'qt/26-27/0001' }))).rejects.toBeInstanceOf(UniqueViolationError);
      await repos.crmCampaigns.create(strip(f.crmCampaigns[0]!));
      await expect(repos.crmCampaigns.create(strip({ ...f.crmCampaigns[0]!, id: 'cp-2', name: ' expo 2026 ' }))).rejects.toBeInstanceOf(UniqueViolationError);
      await repos.crmCampaigns.softDelete('cp-1', at(1));
      expect(await repos.crmCampaigns.listAll()).toEqual([]);
      await repos.crmCampaigns.create(strip({ ...f.crmCampaigns[0]!, id: 'cp-3' }));
      expect((await repos.crmCampaigns.list({})).total).toBe(1);
    });
  });
}

export function runTransportRepoContract(name: string, make: DataLayerFactory) {
  const strip = <T extends { deletedAt: string | null }>(r: T) => {
    const { deletedAt: _d, ...rest } = r;
    return rest;
  };

  describe(`repo contract (transport): ${name}`, () => {
    it('transporters: unique code and name, vehicle and operating-city filters, name order', async () => {
      const { repos } = await make();
      const f = transportFixtures();
      for (const t of f.trTransporters) await repos.trTransporters.create(strip(t));
      expect(await repos.trTransporters.getById('trt-a')).toEqual({ ...f.trTransporters[0]!, deletedAt: null });
      await repos.trTransporters.update('trt-b', { operatingCities: [{ city: 'Pune', state: null, pincode: null }], updatedAt: at(1) });
      const ids = async (q: object) => (await repos.trTransporters.list(q)).rows.map((r) => r.id);
      expect(await ids({})).toEqual(['trt-a', 'trt-b', 'trt-c']);
      expect(await ids({ filters: { vehicle: 'Open Body' } })).toEqual(['trt-c']);
      expect(await ids({ filters: { operatesIn: 'PUNE' } })).toEqual(['trt-b']);
      expect(await ids({ filters: { operatesIn: 'rajkot' } })).toEqual(['trt-c']);
      expect(await ids({ q: 'TRP-26-002' })).toEqual(['trt-b']);
      await expect(repos.trTransporters.create(strip({ ...f.trTransporters[0]!, id: 'trt-x', code: 'TRP-26-009', name: ' alpha roadways ' }))).rejects.toBeInstanceOf(UniqueViolationError);
      await expect(repos.trTransporters.create(strip({ ...f.trTransporters[0]!, id: 'trt-y', code: 'trp-26-001', name: 'Other' }))).rejects.toBeInstanceOf(UniqueViolationError);
    });

    it('inquiries, comparisons and orders: status and date filters, newest first; soft delete frees the number', async () => {
      const { repos } = await make();
      const f = transportFixtures();
      for (const t of f.trTransporters) await repos.trTransporters.create(strip(t)); // quoted and ordered transporters exist
      for (const i of f.trInquiries) await repos.trInquiries.create(strip(i));
      expect(await repos.trInquiries.getById(f.trInquiries[0]!.id)).toEqual({ ...f.trInquiries[0]!, deletedAt: null });
      const ids = async (q: object) => (await repos.trInquiries.list(q)).rows.map((r) => r.id);
      expect(await ids({ filters: { status: 'open' } })).toEqual(['inq-5', 'inq-1']);
      expect(await ids({ filters: { from: '2026-09-23', to: '2026-09-24' } })).toEqual(['inq-4', 'inq-3']);
      for (const rc of f.trRateCmps) await repos.trRateCmps.create(strip(rc));
      expect(await repos.trRateCmps.getById(f.trRateCmps[0]!.id)).toEqual({ ...f.trRateCmps[0]!, deletedAt: null });
      expect((await repos.trRateCmps.list({ filters: { inquiryId: 'inq-2' } })).rows.map((r) => r.id)).toEqual(['rc-2']);
      expect((await repos.trRateCmps.list({ filters: { status: 'approved' } })).total).toBe(2);
      await repos.trOrders.create(strip(f.trOrders[0]!));
      await expect(repos.trOrders.create(strip({ ...f.trOrders[0]!, id: 'sfo-2', orderNo: 'sfo-26-001' }))).rejects.toBeInstanceOf(UniqueViolationError);
      await repos.trOrders.softDelete('sfo-1', at(1));
      await repos.trOrders.create(strip({ ...f.trOrders[0]!, id: 'sfo-3' }));
      expect(await repos.trOrders.getById('sfo-3')).toEqual({ ...f.trOrders[0]!, id: 'sfo-3', deletedAt: null });
      expect((await repos.trOrders.list({ filters: { transporterId: 'trt-a' } })).rows.map((r) => r.id)).toEqual(['sfo-3']);
    });
  });
}

export function runMaintenanceRepoContract(name: string, make: DataLayerFactory) {
  const strip = <T extends { deletedAt: string | null }>(r: T) => {
    const { deletedAt: _d, ...rest } = r;
    return rest;
  };

  describe(`repo contract (maintenance): ${name}`, () => {
    it('work orders: unique number, newest first, status / area / overdue-as-of / raised-date filters, search', async () => {
      const { repos } = await make();
      for (const w of maintenanceFixtures().mtWorkOrders) await repos.mtWorkOrders.create(strip(w));
      for (const w of maintenanceFixtures().mtWorkOrders) expect(await repos.mtWorkOrders.getById(w.id)).toEqual({ ...w, deletedAt: null }); // timeline too
      const woPhotos = [{ id: 'wp-1', name: 'pump.jpg', mime: 'image/jpeg', sizeBytes: 5, uploadedAt: at(5), uploadedBy: null, uploadedByName: 'Ravi' }];
      expect((await repos.mtWorkOrders.update('wo-a', { photos: woPhotos, updatedAt: at(5) }))?.photos).toEqual(woPhotos);
      const ids = async (q: object) => (await repos.mtWorkOrders.list(q)).rows.map((r) => r.id);
      expect(await ids({})).toEqual(['wo-b', 'wo-a', 'wo-d', 'wo-c']);
      expect(await ids({ sort: 'dueDate' })).toEqual(['wo-c', 'wo-a', 'wo-b', 'wo-d']);
      expect(await ids({ filters: { overdueAsOf: '2026-10-06' } })).toEqual(['wo-b', 'wo-a']);
      expect(await ids({ filters: { status: 'On Hold' } })).toEqual(['wo-d']);
      expect(await ids({ filters: { area: 'Warehouse' } })).toEqual(['wo-c']);
      expect(await ids({ filters: { from: '2026-09-25' } })).toEqual(['wo-b', 'wo-a']);
      expect(await ids({ q: 'meena' })).toEqual(['wo-d']);
      await expect(repos.mtWorkOrders.create(strip({ ...maintenanceFixtures().mtWorkOrders[0]!, id: 'wo-x', woNo: 'wo-26-0001' }))).rejects.toBeInstanceOf(UniqueViolationError);
    });

    it('areas: unique names (trimmed, any case); soft delete frees the name', async () => {
      const { repos } = await make();
      const row = { id: 'a1', name: 'Press Shop', active: true, createdBy: null, createdAt: at(0), updatedAt: at(0) };
      await repos.mtAreas.create(row);
      await expect(repos.mtAreas.create({ ...row, id: 'a2', name: ' press shop ' })).rejects.toBeInstanceOf(UniqueViolationError);
      await repos.mtAreas.softDelete('a1', at(1));
      await repos.mtAreas.create({ ...row, id: 'a3' });
      expect((await repos.mtAreas.listAll()).map((a) => a.id)).toEqual(['a3']);
    });
  });
}

export function runElectricityRepoContract(name: string, make: DataLayerFactory) {
  const strip = <T extends { deletedAt: string | null }>(r: T) => {
    const { deletedAt: _d, ...rest } = r;
    return rest;
  };

  describe(`repo contract (electricity): ${name}`, () => {
    it('readings: unique date + time, newest first by date and time, shift and date filters', async () => {
      const { repos } = await make();
      for (const r of electricityFixtures().elReadings) await repos.elReadings.create(strip(r));
      const ids = async (q: object) => (await repos.elReadings.list(q)).rows.map((r) => r.id);
      expect(await ids({ pageSize: 3 })).toEqual(['elm-7', 'elm-6', 'elm-5']);
      expect(await ids({ sort: 'at', pageSize: 2 })).toEqual(['elm-1', 'elm-2']);
      expect(await ids({ filters: { shift: 'AM', from: '2026-09-30' } })).toEqual(['elm-6', 'elm-5']);
      await expect(repos.elReadings.create(strip({ ...electricityFixtures().elReadings[0]!, id: 'elm-x' }))).rejects.toBeInstanceOf(UniqueViolationError);
    });

    it('bills: unique bill date, newest first; rates list by effective date', async () => {
      const { repos } = await make();
      for (const b of electricityFixtures().elBills) await repos.elBills.create(strip(b));
      for (const b of electricityFixtures().elBills) expect(await repos.elBills.getById(b.id)).toEqual({ ...b, deletedAt: null }); // charges
      const invoice = { name: 'bill.pdf', mime: 'application/pdf', sizeBytes: 100, blobKey: 'electricity/elb-1' };
      expect((await repos.elBills.update('elb-1', { invoice, updatedAt: at(5) }))?.invoice).toEqual(invoice);
      expect((await repos.elBills.update('elb-1', { invoice: null, updatedAt: at(6) }))?.invoice).toBeNull();
      expect((await repos.elBills.list({})).rows.map((b) => b.id)).toEqual(['elb-2', 'elb-1']);
      expect((await repos.elBills.list({ filters: { from: '2026-09-01' } })).rows.map((b) => b.id)).toEqual(['elb-2']);
      await expect(repos.elBills.create(strip({ ...electricityFixtures().elBills[0]!, id: 'elb-x' }))).rejects.toBeInstanceOf(UniqueViolationError);
      const rate = { kind: 'mf' as const, value: 30, createdBy: null, createdAt: at(0), updatedAt: at(0) };
      await repos.elRates.create({ ...rate, id: 'r2', effectiveFrom: '2026-09-30' });
      await repos.elRates.create({ ...rate, id: 'r1', effectiveFrom: '2025-04-01' });
      expect((await repos.elRates.list({ filters: { kind: 'mf' } })).rows.map((r) => r.id)).toEqual(['r1', 'r2']);
    });
  });
}

export function runComplaintsRepoContract(name: string, make: DataLayerFactory) {
  const strip = <T extends { deletedAt: string | null }>(r: T) => {
    const { deletedAt: _d, ...rest } = r;
    return rest;
  };

  describe(`repo contract (complaints): ${name}`, () => {
    it('complaints: unique number, newest first, status / open / date / customer filters, search', async () => {
      const { repos } = await make();
      // Complaints point at a Sales party and invoice (and the invoice at its order and item).
      const sf = salesFixtures();
      for (const c of sf.slCustomers) await repos.salesCustomers.create(strip(c));
      await repos.salesItems.create({ ...REF_SALES_ITEMS[0]!, weightKg: 0, createdBy: null, createdAt: at(0), updatedAt: at(0) });
      await repos.salesOrders.create(strip(sf.slOrders[0]!));
      await repos.salesInvoices.create(strip(sf.slInvoices[0]!));
      for (const c of complaintFixtures().complaints) await repos.complaints.create(strip(c));
      // Photos and timeline (with its files) read back as saved.
      for (const c of complaintFixtures().complaints) expect(await repos.complaints.getById(c.id)).toEqual({ ...c, deletedAt: null });
      // Attachments: complaint photos, and files on a timeline comment; taking a photo off hides it.
      const c0 = complaintFixtures().complaints[0]!;
      const photos = [{ id: 'ph-1', kind: 'photo' as const, name: 'crack.jpg', mime: 'image/jpeg', sizeBytes: 10, blobKey: `complaints/${c0.id}/ph-1` }];
      const comment = { id: 'ev-x', type: 'comment' as const, text: 'See the video', by: null, byName: 'QA', at: '2027-01-01T00:00:00.000Z', files: [{ id: 'vd-1', kind: 'video' as const, name: 'a.mp4', mime: 'video/mp4', sizeBytes: 99, blobKey: `complaints/${c0.id}/vd-1` }] };
      const withFiles = await repos.complaints.update(c0.id, { photos, timeline: [...c0.timeline, comment], updatedAt: at(5) });
      expect(withFiles).toMatchObject({ photos, timeline: [...c0.timeline, comment] });
      expect((await repos.complaints.update(c0.id, { photos: [], updatedAt: at(6) }))?.photos).toEqual([]);
      const ids = async (q: object) => (await repos.complaints.list(q)).rows.map((r) => r.id);
      expect(await ids({})).toEqual(['cmp-c', 'cmp-b', 'cmp-a', 'cmp-d']);
      expect(await ids({ filters: { open: false } })).toEqual(['cmp-a', 'cmp-d']);
      expect(await ids({ filters: { status: 'In Progress' } })).toEqual(['cmp-b']);
      expect(await ids({ filters: { customerName: 'Patel Plywood', to: '2026-09-01' } })).toEqual(['cmp-d']);
      expect(await ids({ q: 'kaushik' })).toEqual(['cmp-b', 'cmp-d']);
      await expect(repos.complaints.create(strip({ ...complaintFixtures().complaints[0]!, id: 'cmp-x', complaintNo: 'cmp/26-27/0001' }))).rejects.toBeInstanceOf(UniqueViolationError);
    });

    it('recipients: unique names, name order', async () => {
      const { repos } = await make();
      for (const r of complaintFixtures().cpRecipients) await repos.cpRecipients.create(strip(r));
      expect((await repos.cpRecipients.list({})).rows.map((r) => r.id)).toEqual(['cpr-jimit', 'cpr-old', 'cpr-sinha']);
      await expect(repos.cpRecipients.create(strip({ ...complaintFixtures().cpRecipients[0]!, id: 'x', name: 'JIMIT MEHTA' }))).rejects.toBeInstanceOf(UniqueViolationError);
    });
  });
}

export function runDwpasRepoContract(name: string, make: DataLayerFactory) {
  const strip = <T extends { deletedAt: string | null }>(r: T) => {
    const { deletedAt: _d, ...rest } = r;
    return rest;
  };

  describe(`repo contract (dwpas): ${name}`, () => {
    it('plans: one per date, newest first, status and date filters', async () => {
      const { repos } = await make();
      for (const p of dwpasFixtures().dwPlans) await repos.dwPlans.create(strip(p));
      for (const p of dwpasFixtures().dwPlans) expect(await repos.dwPlans.getById(p.id)).toEqual({ ...p, deletedAt: null }); // lines and trail
      const ids = async (q: object) => (await repos.dwPlans.list(q)).rows.map((r) => r.id);
      expect(await ids({})).toEqual(['dwp-c', 'dwp-b', 'dwp-a']);
      expect(await ids({ filters: { status: 'Submitted' } })).toEqual(['dwp-b']);
      expect(await ids({ filters: { from: '2026-09-30', to: '2026-10-01' } })).toEqual(['dwp-b']);
      await expect(repos.dwPlans.create(strip({ ...dwpasFixtures().dwPlans[0]!, id: 'dwp-x' }))).rejects.toBeInstanceOf(UniqueViolationError);
      await repos.dwPlans.softDelete('dwp-a', at(1));
      await repos.dwPlans.create(strip({ ...dwpasFixtures().dwPlans[0]!, id: 'dwp-y' }));
      expect(await ids({ filters: { status: 'Approved' } })).toEqual(['dwp-y']);
    });

    it('departments and employees: unique names, name order', async () => {
      const { repos } = await make();
      const d = { code: null, head: 'H', description: null, active: true, createdBy: null, createdAt: at(0), updatedAt: at(0) };
      await repos.dwDepartments.create({ ...d, id: 'd2', name: 'Peeling' });
      await repos.dwDepartments.create({ ...d, id: 'd1', name: 'Dryer' });
      expect((await repos.dwDepartments.list({})).rows.map((r) => r.id)).toEqual(['d1', 'd2']);
      await expect(repos.dwDepartments.create({ ...d, id: 'd3', name: 'PEELING' })).rejects.toBeInstanceOf(UniqueViolationError);
      const e = { code: null, department: null, designation: null, type: 'Skilled' as const, active: true, createdBy: null, createdAt: at(0), updatedAt: at(0) };
      await repos.dwEmployees.create({ ...e, id: 'e1', name: 'Rahul' });
      await expect(repos.dwEmployees.create({ ...e, id: 'e2', name: ' rahul ' })).rejects.toBeInstanceOf(UniqueViolationError);
    });
  });
}
