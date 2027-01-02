// Admin wire types (users, roles, activity), shared with the web app. Import type only.
import type { PermissionSetView } from './session';

/** The built-in roles; a Super Admin can add more on Roles & permissions. */
export const BUILTIN_ROLE_KEYS = ['superadmin', 'admin', 'dispatch', 'marketing', 'management'] as const;
export type BuiltinRoleKey = (typeof BUILTIN_ROLE_KEYS)[number];
/** A built-in role key or the key of an added role (lowercase letters, digits and _). */
export type RoleKey = string;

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
  'vendors',
  'vendor_reports',
  'vendor_masters',
  'vendor_settings',
  'purchase_dashboard',
  'purchase_entries',
  'purchase_orders',
  'purchase_notes',
  'purchase_inventory',
  'stores_dashboard',
  'stores_gate',
  'stores_grn',
  'stores_accounting',
  'stores_reports',
  'stores_settings',
  'stock_dashboard',
  'stock_slips',
  'stock_ledger',
  'stock_reclass',
  'stock_masters',
  'production_dashboard',
  'production_planning',
  'production_press',
  'production_matt',
  'production_materials',
  'production_settings',
  'sales_dashboard',
  'sales_masters',
  'sales_proforma',
  'sales_orders',
  'sales_invoices',
  'sales_dispatch',
  'sales_reports',
  'sales_settings',
  'crm_dashboard',
  'crm_leads',
  'crm_followups',
  'crm_customers',
  'crm_pipeline',
  'crm_masters',
  'crm_reports',
  'transport_dashboard',
  'transport_freight',
  'transport_masters',
  'transport_reports',
  'maintenance_dashboard',
  'maintenance_orders',
  'maintenance_masters',
  'maintenance_reports',
  'electricity_dashboard',
  'electricity_readings',
  'electricity_reports',
  'electricity_bills',
  'electricity_settings',
  'complaints_dashboard',
  'complaints_register',
  'complaints_reports',
  'complaints_masters',
  'dwpas_dashboard',
  'dwpas_plans',
  'dwpas_reports',
  'dwpas_masters',
  'hub_dashboard',
  'hub_modules',
  'hub_periodic',
  'hub_sources',
] as const;
export const ACTION_KEYS = ['edit', 'delete', 'approve', 'print', 'export', 'dashboard_full', 'vendor_approve', 'purchase_approve', 'stores_review', 'stores_approve', 'stores_account', 'production_review', 'production_approve', 'sales_approve', 'transport_approve', 'dwpas_approve', 'party_master'] as const;
export const WIDGET_KEYS = ['total', 'pending', 'delivered', 'delayed', 'parties', 'couriers'] as const;

/** Whose Samples, CRM, Sales and Complaints records a user sees. */
export const VIEW_LEVEL_KEYS = ['organisation', 'team', 'user'] as const;
export type ViewLevelKey = (typeof VIEW_LEVEL_KEYS)[number];

export interface PublicUser {
  id: string;
  username: string;
  name: string;
  email: string | null;
  phone: string | null;
  department: string | null;
  role: RoleKey;
  roleLabel: string;
  status: 'Active' | 'Inactive';
  viewLevel: ViewLevelKey;
  teamId: string | null;
  /** They have permissions of their own instead of their role's. */
  ownPermissions: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserStats {
  total: number;
  active: number;
  inactive: number;
  byRole: Record<RoleKey, number>;
}

export interface UserInput {
  username: string;
  name: string;
  email?: string | null;
  phone?: string | null;
  department?: string | null;
  role: RoleKey;
  status?: 'Active' | 'Inactive';
  viewLevel?: ViewLevelKey;
  teamId?: string | null;
  /** Required on create (min 8). On edit, blank keeps the current password. */
  password?: string;
}

export interface UserFilters {
  role: RoleKey;
  status: 'Active' | 'Inactive';
  viewLevel: ViewLevelKey;
  teamId: string;
}

export interface TeamView {
  id: string;
  name: string;
  managerId: string | null;
  managerName: string | null;
  /** The manager's account (they may or may not be a member too). */
  manager: PublicUser | null;
  members: PublicUser[];
  updatedAt: string;
}

export interface TeamsView {
  rows: TeamView[];
  /** May add, change and delete teams (a manager only sets their members' permissions). */
  canManage: boolean;
}

export interface TeamInput {
  name: string;
  managerId?: string | null;
  /** Everyone in the team; someone in another team moves here. */
  memberIds: string[];
}

/** One user's permissions, and which of them the signed-in user may change. */
export interface UserPermissionsView {
  user: PublicUser;
  permissions: PermissionSetView;
  /** What their role gives, for "same as the role". */
  role: PermissionSetView;
  own: boolean;
  /** Keys the signed-in user has themselves, so may give or take away. Empty when `locked`. */
  grantable: PermissionSetView;
  /** Why nothing can be changed (their own account, a Super Admin). */
  locked: string | null;
}

export interface NewRoleInput {
  label: string;
  /** Start from this role's permissions (none when left out). */
  copyFrom?: RoleKey | null;
}

export interface RolePermissionsView {
  role: RoleKey;
  label: string;
  locked: boolean;
  /** Built-in roles can't be renamed or deleted. */
  builtIn: boolean;
  /** Users (active or not) with this role; a role in use can't be deleted. */
  userCount: number;
  permissions: PermissionSetView;
  updatedAt: string | null;
  updatedBy: string | null;
}

export const ACTIVITY_ACTION_KEYS = [
  'Login',
  'LoginFailed',
  'Logout',
  'Create',
  'Edit',
  'Delete',
  'PermissionChange',
  'Purge',
  'Import',
  'Export',
  'Approve',
  'StatusChange',
  'Print',
  'Share',
] as const;

export interface ActivityEntryView {
  id: string;
  userId: string | null;
  userName: string | null;
  userRole: string | null;
  action: (typeof ACTIVITY_ACTION_KEYS)[number];
  entityType: string | null;
  entityId: string | null;
  details: string;
  createdAt: string;
}

export interface ActivityFeedFilters {
  userId: string;
  action: (typeof ACTIVITY_ACTION_KEYS)[number];
  entityType: string;
  from: string;
  to: string;
}

/** One running document number (Admin → Number series). */
export interface NumberSeriesView {
  key: string;
  module: string;
  label: string;
  next: number;
  /** The number the next document gets. */
  nextNo: string;
  /** Starts again at 1 by itself every financial or calendar year. */
  restarts: 'fy' | 'calendar' | null;
  /** The year `next` is for, when it restarts. */
  period: string | null;
  /** Numbers of deleted records can't be given again. */
  keepsDeleted: boolean;
  /** Saved records can be numbered again from 1 by date. */
  canRenumber: boolean;
}

/** What numbering a series again by date does. */
export interface RenumberPlan {
  total: number;
  /** Only the records whose number changes, oldest first. */
  changes: { id: string; date: string; oldNo: string; newNo: string }[];
  /** What the next new record gets afterwards. */
  nextNo: string;
}

export interface NumberPreview {
  /** The number asked for. */
  askedNo: string;
  /** What the next document would get: the same, or the first free one after it. */
  nextNo: string;
  next: number;
}
