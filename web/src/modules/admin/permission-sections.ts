import { ACTION_KEYS, PAGE_KEYS, WIDGET_KEYS } from '@contracts/admin';
import type { PermissionSetView } from '@contracts/session';

export type Section = keyof PermissionSetView;
/** Every permission with its name, as Roles & permissions and a user's own permissions list them. */
export const SECTIONS: { key: Section; title: string; items: readonly string[]; label: Record<string, string> }[] = [
  {
    key: 'pages',
    title: 'Samples & admin pages',
    items: PAGE_KEYS.filter((k) => !k.startsWith('vendor') && !k.startsWith('purchase_') && !k.startsWith('stores_') && !k.startsWith('stock_') && !k.startsWith('production_') && !k.startsWith('sales_') && !k.startsWith('crm_') && !k.startsWith('transport_') && !k.startsWith('maintenance_') && !k.startsWith('electricity_') && !k.startsWith('complaints_') && !k.startsWith('dwpas_') && !k.startsWith('hub_')),
    label: {
      dashboard: 'Dashboard',
      requests: 'Sample requests',
      dispatch: 'Sample dispatch',
      tracking: 'Tracking',
      parties: 'Parties',
      couriers: 'Couriers',
      products: 'Products',
      reports: 'Reports',
      notifications: 'Notifications',
      users: 'Users',
      settings: 'Settings',
    },
  },
  {
    key: 'pages',
    title: 'Vendors pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('vendor')),
    label: { vendors: 'Vendors (list, compare, find)', vendor_reports: 'Vendor reports', vendor_masters: 'Vendor masters', vendor_settings: 'Vendor settings' },
  },
  {
    key: 'pages',
    title: 'Purchase pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('purchase_')),
    label: {
      purchase_dashboard: 'Dashboard, reports, audit',
      purchase_entries: 'Register, trucks, returns, documents',
      purchase_orders: 'Purchase orders',
      purchase_notes: 'Debit / credit notes',
      purchase_inventory: 'Raw material stock',
    },
  },
  {
    key: 'pages',
    title: 'Stores pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('stores_')),
    label: {
      stores_dashboard: 'Dashboard, audit',
      stores_gate: 'Gate entry (MRN)',
      stores_grn: 'Goods receipt (GRN)',
      stores_accounting: 'Accounting',
      stores_reports: 'Stores reports',
      stores_settings: 'Stores settings',
    },
  },
  {
    key: 'pages',
    title: 'Stock pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('stock_')),
    label: {
      stock_dashboard: 'Dashboard, audit',
      stock_slips: 'Stock slips (SIS / SRS)',
      stock_ledger: 'Live stock and ledgers',
      stock_reclass: 'Reclassification',
      stock_masters: 'Item master, opening stock',
    },
  },
  {
    key: 'pages',
    title: 'Production pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('production_')),
    label: {
      production_dashboard: 'Dashboard, reports, audit',
      production_planning: 'Planning and production summary',
      production_press: 'Hot press, board cutting, MDO',
      production_matt: 'Matt weight',
      production_materials: 'Chipping, WIP Nilgiri, resin',
      production_settings: 'Production settings',
    },
  },
  {
    key: 'pages',
    title: 'Sales pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('sales_')),
    label: {
      sales_dashboard: 'Dashboard and audit',
      sales_masters: 'Party, item, price list',
      sales_proforma: 'Proforma invoices',
      sales_orders: 'Sales orders',
      sales_invoices: 'Sales invoices, inter-company',
      sales_dispatch: 'Dispatch register, FG inventory',
      sales_reports: 'Sales reports',
      sales_settings: 'Sales settings',
    },
  },
  {
    key: 'pages',
    title: 'CRM pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('crm_')),
    label: {
      crm_dashboard: 'Dashboard and audit',
      crm_leads: 'Raw leads, lead management, import',
      crm_followups: 'Follow-ups, tasks',
      crm_customers: 'Customers and 360° view',
      crm_pipeline: 'Opportunities, quotations, orders won and lost',
      crm_masters: 'Sources, campaigns, products, salespersons, settings',
      crm_reports: 'CRM reports',
    },
  },
  {
    key: 'pages',
    title: 'Transport pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('transport_')),
    label: {
      transport_dashboard: 'Dashboard and audit',
      transport_freight: 'Inquiries, rate comparisons, order forms',
      transport_masters: 'Transporters, vehicle types',
      transport_reports: 'Freight reports',
    },
  },
  {
    key: 'pages',
    title: 'Maintenance pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('maintenance_')),
    label: {
      maintenance_dashboard: 'Dashboard and audit',
      maintenance_orders: 'Work orders: raise, update, notes, print',
      maintenance_masters: 'Plant areas',
      maintenance_reports: 'Maintenance reports',
    },
  },
  {
    key: 'pages',
    title: 'Electricity pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('electricity_')),
    label: {
      electricity_dashboard: 'Dashboard and audit',
      electricity_readings: 'Meter reading punch',
      electricity_reports: '12 / 24-hr view, monthly report',
      electricity_bills: 'PGVCL bill register',
      electricity_settings: 'Meter details, MF and tariff history',
    },
  },
  {
    key: 'pages',
    title: 'Complaints pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('complaints_')),
    label: {
      complaints_dashboard: 'Dashboard and audit',
      complaints_register: 'Register, raise and follow complaints',
      complaints_reports: 'Complaint reports',
      complaints_masters: 'Notification recipients',
    },
  },
  {
    key: 'pages',
    title: 'DWPAS pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('dwpas_')),
    label: {
      dwpas_dashboard: 'Today’s plan and audit',
      dwpas_plans: 'Plan entry, register, achievement',
      dwpas_reports: 'Variance analysis, HR manpower',
      dwpas_masters: 'Departments, employees',
    },
  },
  {
    key: 'pages',
    title: 'Reports Hub pages',
    items: PAGE_KEYS.filter((k) => k.startsWith('hub_')),
    label: {
      hub_dashboard: 'Hub dashboard (all modules)',
      hub_modules: 'Purchase, production, stock, electricity, sales, maintenance, cost per board',
      hub_periodic: 'Daily, monthly and financial year reports',
      hub_sources: 'Data sources',
    },
  },
  {
    key: 'actions',
    title: 'Actions',
    items: ACTION_KEYS,
    label: { edit: 'Add and edit', delete: 'Delete', approve: 'Approve requests', print: 'Print', export: 'Export', dashboard_full: 'Full dashboard', vendor_approve: 'Approve vendors', purchase_approve: 'Approve purchases', stores_review: 'Review GRNs', stores_approve: 'Approve GRNs', stores_account: 'Account GRNs', production_review: 'Review production', production_approve: 'Approve production', sales_approve: 'Approve sales invoices', transport_approve: 'Approve freight', dwpas_approve: 'Approve work plans', party_master: 'Party Master (core details, merge)' },
  },
  {
    key: 'widgets',
    title: 'Dashboard tiles',
    items: WIDGET_KEYS,
    label: { total: 'Total samples', pending: 'Pending', delivered: 'Delivered', delayed: 'Delayed', parties: 'Parties', couriers: 'Couriers' },
  },
];

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
export const samePerms = (a: PermissionSetView, b: PermissionSetView) => (['pages', 'actions', 'widgets'] as const).every((k) => sameSet(a[k], b[k]));
