// Vendors module on PostgreSQL: categories, products, vendors (with their linked categories / products and
// documents) and T&C clauses.
import { VENDOR_STATUSES, type TncClause, type TncFilters, type Vendor, type VendorCategory, type VendorDocument, type VendorFilters, type VendorProduct, type VendorProductFilters, type VendorStatus } from '../../contracts/vendors';
import type { ListQuery } from '../types';
import type { TncRepo, VendorCategoryRepo, VendorProductRepo, VendorRepo } from '../vendors';
import { isoJson, listPage, PgSoftTable, type Db } from './db';

const AUDIT = ['created_by', 'created_at', 'updated_at', 'deleted_at'];

export class PgVendorCategoryRepo extends PgSoftTable<VendorCategory> implements VendorCategoryRepo {
  constructor(db: Db) {
    super(db, 'vn_categories', ['id', 'name', 'icon', 'color', 'description', 'sort_order', 'status', 'notes', ...AUDIT], 'vendor_categories', { vn_categories_name_uq: 'name' });
  }

  override async listAll() {
    const sql = this.db();
    return [...(await sql<VendorCategory[]>`SELECT ${sql(this.cols)} FROM vn_categories WHERE deleted_at IS NULL ORDER BY sort_order, name::text COLLATE natural_ci, created_at, id`)];
  }

  async getByName(name: string) {
    const sql = this.db();
    const [c] = await sql<VendorCategory[]>`SELECT ${sql(this.cols)} FROM vn_categories WHERE deleted_at IS NULL AND norm_name(name) = norm_name(${name})`;
    return c ?? null;
  }
}

export class PgVendorProductRepo extends PgSoftTable<VendorProduct> implements VendorProductRepo {
  constructor(db: Db) {
    super(
      db,
      'vn_products',
      ['id', 'code', 'name', 'category_id', 'unit', 'alt_unit', 'conv_factor', 'hsn', 'gst_rate', 'moq', 'lead_time_days', 'description', 'notes', ...AUDIT],
      'vendor_products',
      { vn_products_code_uq: 'code', vn_products_name_uq: 'name' },
    );
  }

  list(query: ListQuery<VendorProductFilters>) {
    return listPage<VendorProduct>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['name', 'code', 'unit', 'hsn', 'description'],
      sortable: { name: { col: 'name', text: true }, code: { col: 'code', text: true }, unit: { col: 'unit', text: true }, createdAt: { col: 'created_at' } },
      defaultSort: 'name',
      filters: { categoryId: 'category_id' },
    });
  }

  override async listAll() {
    const sql = this.db();
    return [...(await sql<VendorProduct[]>`SELECT ${sql(this.cols)} FROM vn_products WHERE deleted_at IS NULL ORDER BY name::text COLLATE natural_ci, created_at, id`)];
  }

  async countByCategory() {
    const sql = this.db();
    const rows = await sql<{ categoryId: string; n: number }[]>`SELECT category_id, count(*) AS n FROM vn_products WHERE deleted_at IS NULL GROUP BY category_id`;
    return new Map(rows.map((r) => [r.categoryId, r.n]));
  }
}

const VENDOR_COLS = [
  'id', 'code', 'name', 'type', 'year_established', 'contact', 'designation', 'phone', 'email', 'address', 'pincode', 'city', 'state', 'website',
  'gst', 'pan', 'msme', 'payment_terms', 'bank', 'branch', 'account_no', 'ifsc', 'rating', 'notes', 'status', 'submitted_at', 'approved_at',
  'approved_by', 'activated_at', 'activated_by', 'blacklist_reason', 'blacklisted_at', 'blacklisted_by', ...AUDIT,
];

export class PgVendorRepo extends PgSoftTable<Vendor> implements VendorRepo {
  constructor(db: Db) {
    super(db, 'vn_vendors', VENDOR_COLS, 'vendors', { vn_vendors_code_uq: 'code' }, [], [
      // Linked categories and products keep the order they were picked in.
      { field: 'categoryIds', table: 'vn_vendor_categories', fk: 'vendor_id', scalar: 'category_id', order: 'position', toRow: (vendorId, categoryId: string, i) => ({ vendorId, categoryId, position: i }) },
      { field: 'productIds', table: 'vn_vendor_products', fk: 'vendor_id', scalar: 'product_id', order: 'position', toRow: (vendorId, productId: string, i) => ({ vendorId, productId, position: i }) },
      {
        field: 'documents',
        table: 'vn_vendor_documents',
        fk: 'vendor_id',
        map: { id: 'id', type: 'type', name: 'name', mime: 'mime', sizeBytes: 'size_bytes', uploadedAt: isoJson('uploaded_at'), uploadedBy: 'uploaded_by' },
        order: 'uploaded_at, id',
        // The file itself is in the blob store under vendors/<vendor id>/<document id>.
        toRow: (vendorId, d: VendorDocument) => ({ ...d, vendorId, blobKey: `vendors/${vendorId}/${d.id}` }),
      },
    ]);
  }

  list(query: ListQuery<VendorFilters>) {
    return listPage<Vendor>(this.db(), query, {
      from: this.table,
      columns: (sql) => this.selectList(sql),
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['name', 'code', 'city', 'state', 'gst', 'contact', 'phone'],
      sortable: { name: { col: 'name', text: true }, code: { col: 'code', text: true }, city: { col: 'city', text: true }, rating: { col: 'rating' }, createdAt: { col: 'created_at' } },
      defaultSort: 'name',
      filters: {
        status: 'status',
        state: (sql, v) => sql`norm_name(state) = norm_name(${String(v)})`,
        categoryId: (sql, v) => sql`EXISTS (SELECT 1 FROM vn_vendor_categories vc WHERE vc.vendor_id = vn_vendors.id AND vc.category_id = ${String(v)})`,
      },
    });
  }

  async findByName(name: string) {
    const sql = this.db();
    return [...(await sql<Vendor[]>`SELECT ${this.selectList(sql)} FROM vn_vendors WHERE deleted_at IS NULL AND norm_name(name) = norm_name(${name}) ORDER BY created_at, id`)];
  }

  async countByStatus() {
    const sql = this.db();
    const out = Object.fromEntries(VENDOR_STATUSES.map((s) => [s, 0])) as Record<VendorStatus, number>;
    for (const r of await sql<{ status: VendorStatus; n: number }[]>`SELECT status, count(*) AS n FROM vn_vendors WHERE deleted_at IS NULL GROUP BY status`) out[r.status] = r.n;
    return out;
  }

  async countUsingCategory(categoryId: string) {
    const sql = this.db();
    const [r] = await sql<{ n: number }[]>`SELECT count(*) AS n FROM vn_vendor_categories vc JOIN vn_vendors v ON v.id = vc.vendor_id WHERE vc.category_id = ${categoryId} AND v.deleted_at IS NULL`;
    return r!.n;
  }

  async countUsingProduct(productId: string) {
    const sql = this.db();
    const [r] = await sql<{ n: number }[]>`SELECT count(*) AS n FROM vn_vendor_products vp JOIN vn_vendors v ON v.id = vp.vendor_id WHERE vp.product_id = ${productId} AND v.deleted_at IS NULL`;
    return r!.n;
  }
}

export class PgTncRepo extends PgSoftTable<TncClause> implements TncRepo {
  constructor(db: Db) {
    super(db, 'vn_tnc', ['id', 'title', 'category', 'version', 'body', 'summary', 'status', 'applies_to', 'notes', ...AUDIT], 'tnc');
  }

  list(query: ListQuery<TncFilters>) {
    return listPage<TncClause>(this.db(), query, {
      from: this.table,
      columns: this.cols,
      where: (sql) => [sql`deleted_at IS NULL`],
      search: ['title', 'category', 'body', 'summary'],
      sortable: { title: { col: 'title', text: true }, category: { col: 'category', text: true }, createdAt: { col: 'created_at' } },
      defaultSort: 'title',
      filters: { category: 'category', status: 'status', appliesTo: 'applies_to' },
    });
  }
}
