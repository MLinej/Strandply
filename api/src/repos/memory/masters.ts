import type {
  City,
  CityFilters,
  Courier,
  CourierFilters,
  CourierType,
  Party,
  PartyFilters,
  Product,
  ProductFilters,
  State,
} from '../../contracts/sampletrack';
import type { CityPatch, CityRepo, CourierRepo, PartyRepo, ProductRepo, StateRepo, UsageCount, UsageRepo } from '../masters';
import { UniqueViolationError, type ListQuery } from '../types';
import { normName } from '../../lib/text';
import { SoftTable } from './crud';
import { listRows } from './list';
import type { MemoryStore } from './store';

export class MemoryPartyRepo extends SoftTable<Party> implements PartyRepo {
  constructor(store: MemoryStore) {
    super(store, 'parties', 'parties');
  }

  async list(query: ListQuery<PartyFilters>) {
    const rows = query.filters?.status ? this.live() : this.live().filter((p) => p.status !== 'Merged');
    return listRows(rows, query, {
      searchFields: ['code', 'name', 'contact', 'mobile', 'mobile2', 'email', 'gst', 'city', 'state'],
      sortable: ['code', 'name', 'city', 'state', 'type', 'status', 'createdAt'],
      defaultSort: 'name',
      customFilters: {
        city: (r, v) => !!r.city && normName(r.city) === normName(String(v)),
        state: (r, v) => !!r.state && normName(r.state) === normName(String(v)),
      },
    });
  }

  async getByCode(code: string) {
    const p = this.live().find((r) => r.code === code);
    return p ? structuredClone(p) : null;
  }

  async findByName(name: string, excludeId?: string) {
    const n = normName(name);
    return structuredClone(this.live().filter((p) => p.id !== excludeId && normName(p.name) === n));
  }

  async listAll() {
    return structuredClone(this.live());
  }

  async relinkSamples(fromId: string, toId: string, at: string) {
    const moved = { requests: 0, dispatches: 0 };
    for (const r of this.store.tables.requests.values()) if (r.partyId === fromId && r.deletedAt === null) Object.assign(r, { partyId: toId, updatedAt: at }) && moved.requests++;
    for (const d of this.store.tables.dispatches.values()) if (d.partyId === fromId && d.deletedAt === null) Object.assign(d, { partyId: toId, updatedAt: at }) && moved.dispatches++;
    return moved;
  }

  async usedCities() {
    const seen = new Map<string, { city: string; state: string | null }>();
    for (const p of this.live()) {
      if (!p.city?.trim()) continue;
      const key = `${normName(p.city)}|${p.state ? normName(p.state) : ''}`;
      if (!seen.has(key)) seen.set(key, { city: p.city.trim(), state: p.state });
    }
    return [...seen.values()];
  }
}

export class MemoryCourierRepo extends SoftTable<Courier> implements CourierRepo {
  constructor(store: MemoryStore) {
    super(store, 'couriers', 'couriers');
  }

  async list(query: ListQuery<CourierFilters>) {
    return listRows(this.live(), query, {
      searchFields: ['name', 'contact', 'mobile', 'email', 'coverage'],
      sortable: ['name', 'type', 'rating', 'status', 'createdAt'],
      defaultSort: 'name',
    });
  }

  async listActive(type?: CourierType) {
    const rows = this.live().filter((c) => c.status === 'Active' && (!type || c.type === type));
    return structuredClone(rows.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })));
  }
}

export class MemoryProductRepo extends SoftTable<Product> implements ProductRepo {
  constructor(store: MemoryStore) {
    super(store, 'products', 'products', ['code']);
  }

  async getByCode(code: string) {
    const n = normName(code);
    const p = this.live().find((x) => normName(x.code) === n);
    return p ? structuredClone(p) : null;
  }

  async list(query: ListQuery<ProductFilters>) {
    return listRows(this.live(), query, {
      searchFields: ['code', 'name', 'size', 'category', 'description'],
      sortable: ['name', 'code', 'boardType', 'thicknessMm', 'unitPricePaise', 'stockStatus', 'createdAt'],
      defaultSort: 'name',
    });
  }

  async listKeys() {
    return this.live().map(({ id, code, name }) => ({ id, code, name }));
  }

  async countByBoardType() {
    const counts = new Map<string, number>();
    for (const p of this.live()) counts.set(p.boardType, (counts.get(p.boardType) ?? 0) + 1);
    return [...counts].map(([boardType, count]) => ({ boardType, count }));
  }

  async usedSizesAndBoards() {
    const live = this.live();
    return {
      sizes: [...new Set(live.map((p) => p.size).filter((s): s is string => !!s?.trim()))],
      boardTypes: [...new Set(live.map((p) => p.boardType))],
    };
  }
}

export class MemoryStateRepo implements StateRepo {
  constructor(private readonly store: MemoryStore) {}

  private all(): State[] {
    return [...this.store.tables.states.values()];
  }

  async listAll() {
    return structuredClone(this.all().sort((a, b) => a.name.localeCompare(b.name)));
  }

  async getById(id: string) {
    const s = this.store.tables.states.get(id);
    return s ? structuredClone(s) : null;
  }

  async getByName(name: string) {
    const n = normName(name);
    const s = this.all().find((x) => normName(x.name) === n);
    return s ? structuredClone(s) : null;
  }
}

export class MemoryCityRepo extends SoftTable<City> implements CityRepo {
  constructor(store: MemoryStore) {
    super(store, 'cities', 'cities');
  }

  async list(query: ListQuery<CityFilters>) {
    const q = query.q?.trim() ?? '';
    if (/^\d+$/.test(q)) {
      const rows = this.live().filter((c) => c.pincodes.some((p) => p.startsWith(q)));
      return listRows(rows, { ...query, q: undefined }, { searchFields: [], sortable: ['city', 'createdAt'], defaultSort: 'city' });
    }
    return listRows(this.live(), query, {
      searchFields: ['city'],
      sortable: ['city', 'createdAt'],
      defaultSort: 'city',
    });
  }

  async listAll() {
    return structuredClone(this.live());
  }

  async find(city: string, stateId: string) {
    const n = normName(city);
    const c = this.live().find((x) => x.stateId === stateId && normName(x.city) === n);
    return c ? structuredClone(c) : null;
  }

  async findByPincode(pincode: string) {
    const c = this.live().find((x) => x.pincodes.includes(pincode));
    return c ? structuredClone(c) : null;
  }

  override async create(row: Omit<City, 'deletedAt'>) {
    if (await this.find(row.city, row.stateId)) throw new UniqueViolationError('cities', 'city');
    return super.create(row);
  }

  override async update(id: string, patch: CityPatch) {
    const current = await this.getById(id);
    if (!current) return null;
    const city = patch.city ?? current.city;
    const stateId = patch.stateId ?? current.stateId;
    const clash = await this.find(city, stateId);
    if (clash && clash.id !== id) throw new UniqueViolationError('cities', 'city');
    return super.update(id, patch);
  }
}

export class MemoryUsageRepo implements UsageRepo {
  constructor(private readonly store: MemoryStore) {}

  private liveRequests() {
    return [...this.store.tables.requests.values()].filter((r) => r.deletedAt === null);
  }

  private liveDispatches() {
    return [...this.store.tables.dispatches.values()].filter((d) => d.deletedAt === null);
  }

  async party(id: string): Promise<UsageCount> {
    return {
      requests: this.liveRequests().filter((r) => r.partyId === id).length,
      dispatches: this.liveDispatches().filter((d) => d.partyId === id).length,
    };
  }

  async courier(id: string): Promise<UsageCount> {
    return { requests: 0, dispatches: this.liveDispatches().filter((d) => d.courierId === id).length };
  }

  async product(id: string): Promise<UsageCount> {
    const liveRequestIds = new Set(this.liveRequests().map((r) => r.id));
    const requestIds = new Set(
      [...this.store.tables.requestItems.values()]
        .filter((i) => i.deletedAt === null && i.productId === id && liveRequestIds.has(i.requestId))
        .map((i) => i.requestId),
    );
    return { requests: requestIds.size, dispatches: 0 };
  }

  async requestDispatches(requestId: string) {
    return this.liveDispatches().filter((d) => d.linkedRequestId === requestId).length;
  }
}
