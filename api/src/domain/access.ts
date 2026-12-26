// Roles and permission keys. One matrix per role covers every rebuilt module.
// SampleTrack defaults follow the legacy ROLE_PERMS (docs/sampletrack-spec.md §2);
// the vendor_* keys come from the Vendor Portal (docs/vendors-spec.md §2), purchase_* from the
// Purchase ERP (docs/purchase-spec.md §2), stores_* from Stores MRN & GRN (docs/stores-spec.md §2),
// stock_* from Stock Management (docs/stock-spec.md §2), production_* from Production MIS (docs/production-spec.md §2),
// sales_* from the Sales ERP (docs/sales-spec.md §2), crm_* from the Marketing & Sales CRM (docs/crm-spec.md §2),
// transport_* from the Transport Module (docs/transport-spec.md §2), maintenance_* from the Maintenance Work Tracker
// (docs/maintenance-spec.md §2), electricity_* from the Electricity & Meter MIS (docs/electricity-spec.md §2),
// complaints_* from Complaint Registration (docs/complaints-spec.md §2), dwpas_* from DWPAS (docs/dwpas-spec.md §2),
// hub_* from the Reports Hub (docs/hub-spec.md §2).

/**
 * The built-in roles. Their keys carry behaviour (superadmin is locked to everything, admin sees every ERP
 * module, marketing can be assigned parties), so they can't be renamed or deleted.
 */
export const BUILTIN_ROLES = ['superadmin', 'admin', 'dispatch', 'marketing', 'management'] as const;
export type BuiltinRole = (typeof BUILTIN_ROLES)[number];

/**
 * A role key: a built-in one or one a Super Admin added on Roles & permissions (stored in
 * st_role_permissions with its label). A custom role's access comes only from its permission set.
 */
export type Role = string;

/** Keys of roles a Super Admin adds: made from the name, lowercase letters, digits and _. */
export const ROLE_KEY_RE = /^[a-z][a-z0-9_]{1,39}$/;

export const ROLE_LABELS: Record<BuiltinRole, string> = {
  superadmin: 'Super Admin',
  admin: 'Admin',
  dispatch: 'Dispatch Dept',
  marketing: 'Marketing',
  management: 'Management',
};

export const PAGE_KEYS = [
  'dashboard',
  'requests',
  'dispatch',
  'tracking',
  'parties',
  'couriers',
  'products',
  'reports',
  'notifications',
  'users',
  'settings',
  // Vendors module
  'vendors',
  'vendor_reports',
  'vendor_masters',
  'vendor_settings',
  // Purchase module
  'purchase_dashboard',
  'purchase_entries',
  'purchase_orders',
  'purchase_notes',
  'purchase_inventory',
  // Stores module
  'stores_dashboard',
  'stores_gate',
  'stores_grn',
  'stores_accounting',
  'stores_reports',
  'stores_settings',
  // Stock module
  'stock_dashboard',
  'stock_slips',
  'stock_ledger',
  'stock_reclass',
  'stock_masters',
  // Production module
  'production_dashboard',
  'production_planning',
  'production_press',
  'production_matt',
  'production_materials',
  'production_settings',
  // Sales module
  'sales_dashboard',
  'sales_masters',
  'sales_proforma',
  'sales_orders',
  'sales_invoices',
  'sales_dispatch',
  'sales_reports',
  'sales_settings',
  // CRM module
  'crm_dashboard',
  'crm_leads',
  'crm_followups',
  'crm_customers',
  'crm_pipeline',
  'crm_masters',
  'crm_reports',
  // Transport module
  'transport_dashboard',
  'transport_freight',
  'transport_masters',
  'transport_reports',
  // Maintenance module
  'maintenance_dashboard',
  'maintenance_orders',
  'maintenance_masters',
  'maintenance_reports',
  // Electricity module
  'electricity_dashboard',
  'electricity_readings',
  'electricity_reports',
  'electricity_bills',
  'electricity_settings',
  // Complaints module
  'complaints_dashboard',
  'complaints_register',
  'complaints_reports',
  'complaints_masters',
  // DWPAS module
  'dwpas_dashboard',
  'dwpas_plans',
  'dwpas_reports',
  'dwpas_masters',
  // Reports Hub
  'hub_dashboard',
  'hub_modules',
  'hub_periodic',
  'hub_sources',
] as const;
export type PageKey = (typeof PAGE_KEYS)[number];

/**
 * `approve` = approve sample requests (separate from edit, so it can be granted on its own).
 * `vendor_approve` = approve, activate, blacklist and reinstate vendors (the legacy "Director" check).
 * `purchase_approve` = approve purchase entries, POs, returns and opening stock (the legacy PIN approval).
 * `stores_review` / `stores_approve` / `stores_account` = the three Stores sign-offs on a GRN (the legacy
 * Reviewer, Approver and Accountant PINs).
 * `sales_approve` = approve or reject sales invoices (the legacy invoice approval).
 * `transport_approve` = approve or reject freight (the legacy Accounts approval of a rate comparison).
 * `dwpas_approve` = approve or reopen a day's work plan (the legacy dept head / production head steps).
 * `party_master` = change a party's core details (name, city, state, GSTIN, type) and status, save over an exact
 *   duplicate with a reason, and merge parties (Common Party Master spec §7).
 */
export const ACTION_KEYS = ['edit', 'delete', 'approve', 'print', 'export', 'dashboard_full', 'vendor_approve', 'purchase_approve', 'stores_review', 'stores_approve', 'stores_account', 'production_review', 'production_approve', 'sales_approve', 'transport_approve', 'dwpas_approve', 'party_master'] as const;
export type ActionKey = (typeof ACTION_KEYS)[number];

export const WIDGET_KEYS = ['total', 'pending', 'delivered', 'delayed', 'parties', 'couriers'] as const;
export type WidgetKey = (typeof WIDGET_KEYS)[number];

export interface PermissionSet {
  pages: PageKey[];
  actions: ActionKey[];
  widgets: WidgetKey[];
}

export const FULL_PERMISSIONS: PermissionSet = {
  pages: [...PAGE_KEYS],
  actions: [...ACTION_KEYS],
  widgets: [...WIDGET_KEYS],
};

export const DEFAULT_ROLE_PERMISSIONS: Record<BuiltinRole, PermissionSet> = {
  superadmin: FULL_PERMISSIONS,
  admin: FULL_PERMISSIONS,
  dispatch: {
    pages: ['dashboard', 'dispatch', 'tracking', 'couriers', 'notifications', 'transport_dashboard', 'transport_freight'],
    actions: ['edit', 'print'],
    widgets: ['total', 'delivered', 'delayed'],
  },
  marketing: {
    pages: ['dashboard', 'requests', 'tracking', 'parties', 'products', 'notifications', 'crm_dashboard', 'crm_leads', 'crm_followups', 'crm_customers', 'crm_pipeline', 'complaints_dashboard', 'complaints_register'],
    actions: ['edit', 'print'],
    widgets: ['pending', 'parties'],
  },
  management: {
    pages: ['dashboard', 'reports', 'notifications', 'vendors', 'vendor_reports', 'purchase_dashboard', 'purchase_inventory', 'stores_dashboard', 'stores_reports', 'stock_dashboard', 'stock_ledger', 'production_dashboard', 'sales_dashboard', 'sales_reports', 'crm_dashboard', 'crm_reports', 'transport_dashboard', 'transport_reports', 'maintenance_dashboard', 'maintenance_reports', 'electricity_dashboard', 'electricity_reports', 'electricity_bills', 'complaints_dashboard', 'complaints_register', 'complaints_reports', 'dwpas_dashboard', 'dwpas_plans', 'dwpas_reports', 'hub_dashboard', 'hub_modules', 'hub_periodic'],
    actions: ['print', 'export'],
    widgets: [...WIDGET_KEYS],
  },
};

/** The superadmin row can't be edited, and superadmin always gets FULL_PERMISSIONS. */
export const LOCKED_ROLES: readonly Role[] = ['superadmin'];

export function isBuiltinRole(value: unknown): value is BuiltinRole {
  return typeof value === 'string' && (BUILTIN_ROLES as readonly string[]).includes(value);
}

/** A role a Super Admin added starts with no access until its permissions are ticked. */
export const NO_PERMISSIONS: PermissionSet = { pages: [], actions: [], widgets: [] };

// Labels of the roles a Super Admin added, kept current by the PermissionService whenever it loads or
// changes the role list (every signed-in request resolves permissions through it first).
let customLabels = new Map<string, string>();
export function setCustomRoleLabels(labels: Map<string, string>): void {
  customLabels = new Map(labels);
}

/** The name shown for a role: built-in, then added, then the key itself (a role that was deleted). */
export function roleLabel(role: Role): string {
  return isBuiltinRole(role) ? ROLE_LABELS[role] : (customLabels.get(role) ?? role);
}

/** Removes duplicates and sorts keys into canonical order, so stored sets compare equal. */
export function normalizePermissionSet(set: PermissionSet): PermissionSet {
  return {
    pages: PAGE_KEYS.filter((k) => set.pages.includes(k)),
    actions: ACTION_KEYS.filter((k) => set.actions.includes(k)),
    widgets: WIDGET_KEYS.filter((k) => set.widgets.includes(k)),
  };
}

/** The same keys, whatever their order. */
export function samePermissions(a: PermissionSet, b: PermissionSet): boolean {
  return JSON.stringify(normalizePermissionSet(a)) === JSON.stringify(normalizePermissionSet(b));
}

export function clonePermissionSet(set: PermissionSet): PermissionSet {
  return { pages: [...set.pages], actions: [...set.actions], widgets: [...set.widgets] };
}
