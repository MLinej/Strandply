// What a signed-in user may see (decided 2026-12): a data layer around another one (memory or PostgreSQL) that leaves
// out the Samples, CRM, Sales and Complaints records outside the user's view level, so every list, record page,
// dashboard, report, export and print is limited in one place.
//
//   organisation  every record (no scope is set, and everything passes straight through).
//   team          records entered by, or assigned to, anyone in the user's team(s), and every party.
//   user          records the user entered or that are assigned to them, and the parties on those records.
//
// CRM, Sales and Complaints keep the salesperson as a name, so "assigned to" there means the name on the record is the
// user's name. A record that belongs to a visible one comes with it: a customer's follow-ups, an order's invoices, the
// dispatch of a request, the party of any of them.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { DataLayer, Repos } from './index';
import type { ListQuery } from './types';
import type { ViewLevel } from './users';

export interface ViewScope {
  level: Exclude<ViewLevel, 'organisation'>;
  /** The user, or everyone in their team(s). */
  userIds: ReadonlySet<string>;
  /** Their names, as `personKey` gives them. */
  names: ReadonlySet<string>;
  /** Per request: the visible ids worked out so far (cleared by every write), and the records already opened. */
  cache: Map<string, Promise<Set<string>>>;
  opened: Set<string>;
}

export const personKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

export const newViewScope = (level: ViewScope['level'], users: { id: string; name: string }[]): ViewScope => ({
  level,
  userIds: new Set(users.map((u) => u.id)),
  names: new Set(users.map((u) => personKey(u.name))),
  cache: new Map(),
  opened: new Set(),
});

const current = new AsyncLocalStorage<ViewScope | null>();

/** Runs a request (or part of one) with this view. null = no limit. */
export const withViewScope = <T>(scope: ViewScope | null, fn: () => T): T => current.run(scope, fn);
/** The limit on the current request, if any. */
export const viewScope = (): ViewScope | null => current.getStore() ?? null;
/**
 * Reads the whole organisation's records inside a limited request: duplicate checks, stock reserved by all orders,
 * a record's own links. Never hand what it returns to the user as is.
 */
export const unscoped = <T>(fn: () => Promise<T>): Promise<T> => current.run(null, fn);

/** Every limited repo, and the kind its records are known by in the activity log. */
export const SCOPED_REPOS = {
  requests: 'request',
  dispatches: 'dispatch',
  parties: 'party',
  crmLeads: 'crm_lead',
  crmCustomers: 'crm_customer',
  crmFollowups: 'crm_followup',
  crmOpportunities: 'crm_opportunity',
  crmQuotations: 'crm_quotation',
  crmWon: 'crm_won',
  crmLost: 'crm_lost',
  crmTasks: 'crm_task',
  salesCustomers: 'sales_customer',
  proformas: 'sales_proforma',
  salesOrders: 'sales_order',
  salesInvoices: 'sales_invoice',
  complaints: 'complaint',
} as const satisfies Partial<Record<keyof Repos, string>>;
export type ScopedRepo = keyof typeof SCOPED_REPOS;

/** What each method of a limited repo does. A test checks that none is missing. */
export const METHODS = {
  /** One record by id. */
  byId: ['getById', 'getView', 'getRow'],
  /** One record by its number, code or name. */
  byKey: ['getByCode', 'getByNo', 'getByName'],
  rows: ['listAll', 'findByName', 'owners'],
  page: ['list', 'countByStatus'],
  /** Not limited: read for a record already opened, or lists of place names, sizes and boards that name no one. */
  open: ['history', 'latestStatusAt', 'usedCities', 'usedSizesAndBoards'],
  write: ['create', 'update', 'softDelete', 'replaceItems', 'setStatus', 'approve', 'appendHistory', 'relinkSamples'],
} as const;
const KIND = new Map<string, keyof typeof METHODS>(Object.entries(METHODS).flatMap(([k, ms]) => ms.map((m) => [m, k as keyof typeof METHODS] as const)));

type Row = { id: string; createdBy?: string | null };

/** Works out which records of each kind a scope sees. `raw` is the unlimited data layer. */
class Visibility {
  constructor(private readonly raw: Repos) {}

  ids(kind: ScopedRepo, s: ViewScope): Promise<Set<string>> {
    let p = s.cache.get(kind);
    if (!p) {
      p = this[kind](s);
      s.cache.set(kind, p);
      // A failed read (or one in a rolled-back transaction) must not stick.
      p.catch(() => s.cache.delete(kind));
    }
    return p;
  }

  private entered = (s: ViewScope, r: { createdBy?: string | null }) => !!r.createdBy && s.userIds.has(r.createdBy);
  private named = (s: ViewScope, name: string | null | undefined) => !!name && s.names.has(personKey(name));
  private pick = <T extends { id: string }>(rows: T[], ok: (r: T) => boolean) => new Set(rows.filter(ok).map((r) => r.id));

  /** Rows of a repo, read once per request. */
  private rows<K extends ScopedRepo>(s: ViewScope, kind: K, read: () => Promise<Row[]>): Promise<never[]> {
    const key = `rows:${kind}`;
    let p = s.cache.get(key) as unknown as Promise<Row[]> | undefined;
    if (!p) {
      p = read();
      s.cache.set(key, p as never);
      p.catch(() => s.cache.delete(key));
    }
    return p as Promise<never[]>;
  }
  private req = (s: ViewScope): Promise<Awaited<ReturnType<Repos['requests']['owners']>>> => this.rows(s, 'requests', () => this.raw.requests.owners());
  private dsp = (s: ViewScope): Promise<Awaited<ReturnType<Repos['dispatches']['owners']>>> => this.rows(s, 'dispatches', () => this.raw.dispatches.owners());
  private all<K extends Exclude<ScopedRepo, 'requests' | 'dispatches'>>(s: ViewScope, kind: K): Promise<Awaited<ReturnType<Repos[K]['listAll']>>> {
    return this.rows(s, kind, () => this.raw[kind].listAll() as Promise<Row[]>) as unknown as Promise<Awaited<ReturnType<Repos[K]['listAll']>>>;
  }

  // ── Samples ──
  private async requests(s: ViewScope) {
    return this.pick(await this.req(s), (r) => this.entered(s, r) || (!!r.requestedByUserId && s.userIds.has(r.requestedByUserId)));
  }
  private async dispatches(s: ViewScope) {
    const [rows, requests] = await Promise.all([this.dsp(s), this.ids('requests', s)]);
    return this.pick(rows, (d) => this.entered(s, d) || (!!d.linkedRequestId && requests.has(d.linkedRequestId)));
  }

  // ── CRM ──
  /** Customers the scope entered or is the salesperson of: everything about them is visible. */
  private async ownCustomers(s: ViewScope) {
    return this.pick(await this.all(s, 'crmCustomers'), (c) => this.entered(s, c) || this.named(s, c.salesperson));
  }
  private async aboutCustomer(s: ViewScope, rows: { id: string; createdBy: string | null; customerId: string | null; salesperson?: string | null; assignedTo?: string | null }[]) {
    const customers = await this.ownCustomers(s);
    return this.pick(rows, (r) => this.ownRecord(s, r) || (!!r.customerId && customers.has(r.customerId)));
  }
  private ownRecord = (s: ViewScope, r: { createdBy: string | null; salesperson?: string | null; assignedTo?: string | null }) => this.entered(s, r) || this.named(s, r.salesperson) || this.named(s, r.assignedTo);
  private crmLeads = async (s: ViewScope) => this.aboutCustomer(s, await this.all(s, 'crmLeads'));
  private crmFollowups = async (s: ViewScope) => this.aboutCustomer(s, await this.all(s, 'crmFollowups'));
  private crmOpportunities = async (s: ViewScope) => this.aboutCustomer(s, await this.all(s, 'crmOpportunities'));
  private crmQuotations = async (s: ViewScope) => this.aboutCustomer(s, await this.all(s, 'crmQuotations'));
  private crmWon = async (s: ViewScope) => this.aboutCustomer(s, await this.all(s, 'crmWon'));
  private crmLost = async (s: ViewScope) => this.aboutCustomer(s, await this.all(s, 'crmLost'));
  private crmTasks = async (s: ViewScope) => this.aboutCustomer(s, await this.all(s, 'crmTasks'));
  /** Their own customers, and the customers of their own leads, follow-ups, opportunities, quotations, orders and tasks. */
  private async crmCustomers(s: ViewScope) {
    const out = new Set(await this.ownCustomers(s));
    const about = await Promise.all((['crmLeads', 'crmFollowups', 'crmOpportunities', 'crmQuotations', 'crmWon', 'crmLost', 'crmTasks'] as const).map((k) => this.all(s, k)));
    for (const r of about.flat() as { createdBy: string | null; customerId: string | null; salesperson?: string | null; assignedTo?: string | null }[]) if (r.customerId && this.ownRecord(s, r)) out.add(r.customerId);
    return out;
  }

  // ── Sales ──
  /** Proforma → order → invoice go together: whoever may see one because it is theirs sees the others. */
  private async salesDocs(s: ViewScope) {
    const [pis, sos, invs] = await Promise.all([this.all(s, 'proformas'), this.all(s, 'salesOrders'), this.all(s, 'salesInvoices')]);
    const ownPi = this.pick(pis, (p) => this.entered(s, p) || this.named(s, p.salesPerson));
    const ownSo = this.pick(sos, (o) => this.entered(s, o) || this.named(s, o.salesPerson) || (!!o.piId && ownPi.has(o.piId)));
    const ownInv = invs.filter((i) => this.entered(s, i));
    const invoicedSo = new Set(ownInv.map((i) => i.soId));
    return {
      proformas: this.pick(pis, (p) => ownPi.has(p.id) || (!!p.soId && ownSo.has(p.soId))),
      salesOrders: this.pick(sos, (o) => ownSo.has(o.id) || invoicedSo.has(o.id)),
      salesInvoices: this.pick(invs, (i) => this.entered(s, i) || (!!i.soId && ownSo.has(i.soId))),
    };
  }
  private proformas = async (s: ViewScope) => (await this.salesDocs(s)).proformas;
  private salesOrders = async (s: ViewScope) => (await this.salesDocs(s)).salesOrders;
  private salesInvoices = async (s: ViewScope) => (await this.salesDocs(s)).salesInvoices;

  // ── Complaints ──
  private async complaints(s: ViewScope) {
    return this.pick(await this.all(s, 'complaints'), (c) => this.entered(s, c) || this.named(s, c.salesman));
  }

  // ── Parties ──
  /** Sales records the scope added, or that are on documents and complaints it sees. */
  private async usedSalesCustomers(s: ViewScope) {
    const [customers, pis, sos, invs, complaints, pi, so, inv, cp] = await Promise.all([
      this.all(s, 'salesCustomers'), this.all(s, 'proformas'), this.all(s, 'salesOrders'), this.all(s, 'salesInvoices'), this.all(s, 'complaints'),
      this.ids('proformas', s), this.ids('salesOrders', s), this.ids('salesInvoices', s), this.ids('complaints', s),
    ]);
    const used = this.pick(customers, (c) => this.entered(s, c));
    const add = (id: string | null) => id && used.add(id);
    for (const [rows, ids] of [[pis, pi], [sos, so], [invs, inv]] as const) for (const d of rows) if (ids.has(d.id)) (add(d.billToId), add(d.shipToId));
    for (const c of complaints) if (cp.has(c.id)) add(c.customerId);
    return used;
  }
  /** A team sees every party; a user, those they entered or are assigned, and those on records they see. */
  private async parties(s: ViewScope) {
    const rows = await this.all(s, 'parties');
    if (s.level === 'team') return new Set(rows.map((p) => p.id));
    const out = this.pick(rows, (p) => this.entered(s, p) || (!!p.assignedUserId && s.userIds.has(p.assignedUserId)));
    const [requests, dispatches, customers, sales, r, d, c, used] = await Promise.all([
      this.req(s), this.dsp(s), this.all(s, 'crmCustomers'), this.all(s, 'salesCustomers'),
      this.ids('requests', s), this.ids('dispatches', s), this.ids('crmCustomers', s), this.usedSalesCustomers(s),
    ]);
    for (const [list, ids] of [[requests, r], [dispatches, d], [customers, c], [sales, used]] as const) for (const x of list) if (x.partyId && ids.has(x.id)) out.add(x.partyId);
    return out;
  }
  private async salesCustomers(s: ViewScope) {
    const rows = await this.all(s, 'salesCustomers');
    if (s.level === 'team') return new Set(rows.map((c) => c.id));
    const [parties, used] = await Promise.all([this.ids('parties', s), this.usedSalesCustomers(s)]);
    return this.pick(rows, (c) => used.has(c.id) || (!!c.partyId && parties.has(c.partyId)));
  }
}

type Fn = (...args: unknown[]) => Promise<unknown>;

/** The user-facing view of `raw`. Inside a unit of work only single records are limited (see scopedDataLayer). */
function limitRepo(kind: ScopedRepo, repo: object, vis: Visibility, inTx: boolean): object {
  const wrap = (method: string, fn: Fn): Fn => {
    const sort = KIND.get(method);
    if (!sort) return () => Promise.reject(new Error(`repos/scoped.ts: say what ${kind}.${method} does in METHODS`));
    return async (...args) => {
      const s = viewScope();
      if (!s || sort === 'open') return fn(...args);
      if (sort === 'write') {
        const res = await fn(...args);
        s.cache.clear();
        return res;
      }
      const seen = async (id: string) => {
        if (s.opened.has(id)) return true;
        if (!(await vis.ids(kind, s)).has(id)) return false;
        // Once opened it stays open for this request: after handing a record to someone else, its page is still returned.
        s.opened.add(id);
        return true;
      };
      if (sort === 'byId') {
        const row = await fn(...args);
        return row && (await seen(String(args[0]))) ? row : null;
      }
      if (inTx) return fn(...args);
      if (sort === 'byKey') {
        const row = (await fn(...args)) as Row | null;
        return row && (await seen(row.id)) ? row : null;
      }
      const ids = await vis.ids(kind, s);
      if (sort === 'rows') return ((await fn(...args)) as Row[]).filter((r) => ids.has(r.id));
      return fn({ ...(args[0] as ListQuery), only: [...ids] }, ...args.slice(1));
    };
  };
  return proxyMethods(repo, wrap);
}

/** Entries about limited records are shown only if the user made them or sees the record. */
async function visibleActivity(vis: Visibility, s: ViewScope) {
  const kinds = Object.keys(SCOPED_REPOS) as ScopedRepo[];
  const ids = (await Promise.all(kinds.map((k) => vis.ids(k, s)))).flatMap((x) => [...x]);
  // The export and report entries name customers and parties in their filters.
  return { types: [...Object.values(SCOPED_REPOS), 'report', 'crm_export', 'sales_export', 'complaint_export'], ids, userIds: [...s.userIds] };
}

function limitActivity(repo: object, vis: Visibility): object {
  return proxyMethods(repo, (method, fn) => async (...args) => {
    const s = viewScope();
    if (!s || method !== 'list') return fn(...args);
    const q = args[0] as ListQuery<Record<string, unknown>>;
    return fn({ ...q, filters: { ...q.filters, visible: await visibleActivity(vis, s) } });
  });
}

/** Where each notification method takes the ids of the records the user may hear about. */
const ABOUT_ARG: Record<string, number> = { listForUser: 2, unreadCount: 1, markRead: 3, markAllRead: 3, dismiss: 3 };

function limitNotifications(repo: object, vis: Visibility): object {
  return proxyMethods(repo, (method, fn) => async (...args) => {
    const s = viewScope();
    const at = ABOUT_ARG[method];
    if (!s || at === undefined) return fn(...args);
    const [r, d] = await Promise.all([vis.ids('requests', s), vis.ids('dispatches', s)]);
    const full = Array.from({ length: at }, (_, i) => args[i]);
    return fn(...full, [...r, ...d]);
  });
}

function proxyMethods(target: object, wrap: (method: string, fn: Fn) => Fn): object {
  const made = new Map<string, Fn>();
  return new Proxy(target, {
    get(t, key) {
      const v = Reflect.get(t, key, t) as unknown;
      if (typeof key === 'symbol' || typeof v !== 'function') return v;
      if (!made.has(key)) made.set(key, wrap(key, (...args) => (v as Fn).apply(t, args)));
      return made.get(key);
    },
  });
}

/**
 * Limits `raw` to the current request's view scope.
 * In a unit of work (`tx`), opening one record is limited, so a hidden record can be neither changed nor picked; whole
 * lists are not, because duplicate checks, numbering and "is it used" checks must see everything.
 */
export function scopedDataLayer(raw: DataLayer): DataLayer {
  const vis = new Visibility(raw.repos);
  const limit = (inTx: boolean): Repos => {
    const own: Record<string, unknown> = Object.fromEntries((Object.keys(SCOPED_REPOS) as ScopedRepo[]).map((k) => [k, limitRepo(k, raw.repos[k], vis, inTx)]));
    if (!inTx) {
      own.activity = limitActivity(raw.repos.activity, vis);
      own.notifications = limitNotifications(raw.repos.notifications, vis);
    }
    return new Proxy(raw.repos, { get: (t, key) => (typeof key === 'string' && key in own ? own[key] : Reflect.get(t, key)) });
  };
  const repos = limit(false);
  const tx = limit(true);
  return { repos, uow: { run: (fn) => raw.uow.run(() => fn(tx)) } };
}
