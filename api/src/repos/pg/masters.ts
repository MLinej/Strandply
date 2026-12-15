// SampleTrack masters on PostgreSQL: parties, couriers, products, states, cities, and the usage counts that block
// deleting a master still in use.
import type { City, CityFilters, Courier, CourierFilters, CourierType, Party, PartyFilters, Product, ProductFilters, State } from '../../contracts/sampletrack';
import type { CityRepo, CourierRepo, PartyRepo, ProductKey, ProductRepo, StateRepo, UsageCount, UsageRepo } from '../masters';
import type { ListQuery } from '../types';
import { listPage, PgSoftTable, type Db } from './db';

const AUDIT = ['created_by', 'created_at', 'updated_at', 'deleted_at'];
const PARTY_COLS = ['id', 'code', 'name', 'contact', 'mobile', 'mobile2', 'email', 'gst', 'address', 'city', 'state', 'pin', 'industry', 'type', 'category', 'status', 'merged_into_id', 'dup_override', 'assigned_user_id', 'remarks', ...AUDIT];
const COURIER_COLS = ['id', 'name', 'type', 'contact', 'mobile', 'email', 'coverage', 'tracking_url_template', 'rating', 'status', 'remarks', ...AUDIT];
const PRODUCT_COLS = ['id', 'code', 'name', 'board_type', 'thickness_mm', 'size', 'category', 'unit_price_paise', 'stock_status', 'description', ...AUDIT];
const CITY_COLS = ['id', 'city', 'state_id', 'is_custom', 'pincodes', ...AUDIT];

export class PgPartyRepo extends PgSoftTable<Party> implements PartyRepo {
  constructor(db: Db) {
    // The exact-duplicate key (migration 0014): a second normal save of the same Name + City + State fails here.
    super(db, 'st_parties', PARTY_COLS, 'parties', { st_parties_dup_key_uq: 'dupKey' });
  }

  list(query: ListQuery<PartyFilters>) {
    return listPage<Party>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`, ...(query.filters?.status ? [] : [sql`status <> 'Merged'`])],
      search: ['code', 'name', 'contact', 'mobile', 'mobile2', 'email', 'gst', 'city', 'state'],
      sortable: { code: { col: 'code' }, name: { col: 'name', text: true }, city: { col: 'city', text: true }, state: { col: 'state', text: true }, type: { col: 'type', text: true }, status: { col: 'status', text: true }, createdAt: { col: 'created_at' } },
      defaultSort: 'name',
      filters: {
        type: 'type',
        category: 'category',
        status: 'status',
        assignedUserId: 'assigned_user_id',
        city: (sql, v) => sql`norm_name(city) = norm_name(${String(v)})`,
        state: (sql, v) => sql`norm_name(state) = norm_name(${String(v)})`,
      },
    });
  }

  async getByCode(code: string) {
    const sql = this.db();
    const [r] = await sql<Party[]>`SELECT ${sql(this.cols)} FROM st_parties WHERE code = ${code} AND deleted_at IS NULL`;
    return r ?? null;
  }

  async findByName(name: string, excludeId?: string) {
    const sql = this.db();
    return [...(await sql<Party[]>`SELECT ${sql(this.cols)} FROM st_parties WHERE deleted_at IS NULL AND norm_name(name) = norm_name(${name}) AND id <> ${excludeId ?? ''} ORDER BY created_at, id`)];
  }

  async listAll() {
    const sql = this.db();
    return [...(await sql<Party[]>`SELECT ${sql(this.cols)} FROM st_parties WHERE deleted_at IS NULL ORDER BY created_at, id`)];
  }

  async relinkSamples(fromId: string, toId: string, at: string) {
    const sql = this.db();
    const r = await sql`UPDATE st_requests SET party_id = ${toId}, updated_at = ${at} WHERE party_id = ${fromId} AND deleted_at IS NULL`;
    const d = await sql`UPDATE st_dispatches SET party_id = ${toId}, updated_at = ${at} WHERE party_id = ${fromId} AND deleted_at IS NULL`;
    return { requests: r.count, dispatches: d.count };
  }

  /** One entry per (city, state) ignoring case and spacing; the first party's spelling wins. */
  async usedCities() {
    const sql = this.db();
    return [
      ...(await sql<{ city: string; state: string | null }[]>`
        SELECT DISTINCT ON (norm_name(city), coalesce(norm_name(state), '')) btrim(city) AS city, state
        FROM st_parties WHERE deleted_at IS NULL AND norm_name(city) <> ''
        ORDER BY norm_name(city), coalesce(norm_name(state), ''), created_at, id`),
    ];
  }
}

export class PgCourierRepo extends PgSoftTable<Courier> implements CourierRepo {
  constructor(db: Db) {
    super(db, 'st_couriers', COURIER_COLS, 'couriers');
  }

  list(query: ListQuery<CourierFilters>) {
    return listPage<Courier>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['name', 'contact', 'mobile', 'email', 'coverage'],
      sortable: { name: { col: 'name', text: true }, type: { col: 'type', text: true }, rating: { col: 'rating' }, status: { col: 'status', text: true }, createdAt: { col: 'created_at' } },
      defaultSort: 'name',
      filters: { type: 'type', status: 'status' },
    });
  }

  async listActive(type?: CourierType) {
    const sql = this.db();
    return [...(await sql<Courier[]>`SELECT ${sql(this.cols)} FROM st_couriers WHERE deleted_at IS NULL AND status = 'Active' ${type ? sql`AND type = ${type}` : sql``} ORDER BY name::text COLLATE natural_ci, created_at, id`)];
  }
}

export class PgProductRepo extends PgSoftTable<Product> implements ProductRepo {
  constructor(db: Db) {
    super(db, 'st_products', PRODUCT_COLS, 'products', { st_products_code_uq: 'code' });
  }

  async getByCode(code: string) {
    const sql = this.db();
    const [p] = await sql<Product[]>`SELECT ${sql(this.cols)} FROM st_products WHERE deleted_at IS NULL AND norm_name(code) = norm_name(${code})`;
    return p ?? null;
  }

  list(query: ListQuery<ProductFilters>) {
    return listPage<Product>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['code', 'name', 'size', 'category', 'description'],
      sortable: {
        name: { col: 'name', text: true },
        code: { col: 'code', text: true },
        boardType: { col: 'board_type', text: true },
        thicknessMm: { col: 'thickness_mm' },
        unitPricePaise: { col: 'unit_price_paise' },
        stockStatus: { col: 'stock_status', text: true },
        createdAt: { col: 'created_at' },
      },
      defaultSort: 'name',
      filters: { boardType: 'board_type', stockStatus: 'stock_status' },
    });
  }

  async listKeys() {
    const sql = this.db();
    return [...(await sql<ProductKey[]>`SELECT id, code, name FROM st_products WHERE deleted_at IS NULL ORDER BY created_at, id`)];
  }

  async countByBoardType() {
    const sql = this.db();
    return [...(await sql<{ boardType: Product['boardType']; count: number }[]>`SELECT board_type, count(*) AS count FROM st_products WHERE deleted_at IS NULL GROUP BY board_type`)];
  }

  async usedSizesAndBoards() {
    const sql = this.db();
    const sizes = await sql<{ v: string }[]>`SELECT DISTINCT size AS v FROM st_products WHERE deleted_at IS NULL AND btrim(coalesce(size, '')) <> ''`;
    const boards = await sql<{ v: string }[]>`SELECT DISTINCT board_type AS v FROM st_products WHERE deleted_at IS NULL`;
    return { sizes: sizes.map((r) => r.v), boardTypes: boards.map((r) => r.v) };
  }
}

export class PgStateRepo implements StateRepo {
  constructor(private readonly db: Db) {}

  async listAll() {
    const sql = this.db();
    return [...(await sql<State[]>`SELECT id, name, gst_code, kind FROM st_states WHERE deleted_at IS NULL ORDER BY name::text COLLATE natural_ci`)];
  }

  async getById(id: string) {
    const sql = this.db();
    const [s] = await sql<State[]>`SELECT id, name, gst_code, kind FROM st_states WHERE id = ${id} AND deleted_at IS NULL`;
    return s ?? null;
  }

  async getByName(name: string) {
    const sql = this.db();
    const [s] = await sql<State[]>`SELECT id, name, gst_code, kind FROM st_states WHERE norm_name(name) = norm_name(${name}) AND deleted_at IS NULL`;
    return s ?? null;
  }
}

export class PgCityRepo extends PgSoftTable<City> implements CityRepo {
  constructor(db: Db) {
    super(db, 'st_city_master', CITY_COLS, 'cities', { st_city_master_city_state_uq: 'city' }, ['pincodes']);
  }

  /** A query of digits matches the start of any pincode; otherwise the city name. */
  list(query: ListQuery<CityFilters>) {
    const q = query.q?.trim() ?? '';
    const pin = /^\d+$/.test(q) ? q : null;
    return listPage<City>(this.db(), pin ? { ...query, q: undefined } : query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`, ...(pin ? [sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(pincodes) p WHERE starts_with(p, ${pin}))`] : [])],
      search: ['city'],
      sortable: { city: { col: 'city', text: true }, createdAt: { col: 'created_at' } },
      defaultSort: 'city',
      filters: { stateId: 'state_id', isCustom: 'is_custom' },
    });
  }

  async find(city: string, stateId: string) {
    const sql = this.db();
    const [c] = await sql<City[]>`SELECT ${sql(this.cols)} FROM st_city_master WHERE deleted_at IS NULL AND state_id = ${stateId} AND norm_name(city) = norm_name(${city})`;
    return c ?? null;
  }

  async findByPincode(pincode: string) {
    const sql = this.db();
    const [c] = await sql<City[]>`SELECT ${sql(this.cols)} FROM st_city_master WHERE deleted_at IS NULL AND pincodes @> ${sql.json([pincode])} ORDER BY created_at, id LIMIT 1`;
    return c ?? null;
  }
}

export class PgUsageRepo implements UsageRepo {
  constructor(private readonly db: Db) {}

  async party(id: string): Promise<UsageCount> {
    const sql = this.db();
    const [r] = await sql<UsageCount[]>`SELECT
      (SELECT count(*) FROM st_requests WHERE party_id = ${id} AND deleted_at IS NULL) AS requests,
      (SELECT count(*) FROM st_dispatches WHERE party_id = ${id} AND deleted_at IS NULL) AS dispatches`;
    return r!;
  }

  async courier(id: string): Promise<UsageCount> {
    const sql = this.db();
    const [r] = await sql<{ n: number }[]>`SELECT count(*) AS n FROM st_dispatches WHERE courier_id = ${id} AND deleted_at IS NULL`;
    return { requests: 0, dispatches: r!.n };
  }

  async product(id: string): Promise<UsageCount> {
    const sql = this.db();
    const [r] = await sql<{ n: number }[]>`
      SELECT count(DISTINCT i.request_id) AS n FROM st_request_items i JOIN st_requests r ON r.id = i.request_id
      WHERE i.product_id = ${id} AND i.deleted_at IS NULL AND r.deleted_at IS NULL`;
    return { requests: r!.n, dispatches: 0 };
  }

  async requestDispatches(requestId: string) {
    const sql = this.db();
    const [r] = await sql<{ n: number }[]>`SELECT count(*) AS n FROM st_dispatches WHERE linked_request_id = ${requestId} AND deleted_at IS NULL`;
    return r!.n;
  }
}
