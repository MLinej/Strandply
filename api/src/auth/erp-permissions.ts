import { ACTION_KEYS, PAGE_KEYS, type PermissionSet, type Role } from '../domain/access';

/**
 * Firms a signed-in user works in. There is one unit, Strandply LLP (decided 2026-12-07): the OSB Unit choice is gone
 * from sign-in, the firm switcher and Sales forms. Sales data still carries a firm column, always 'llp' now.
 */
export const FIRMS = ['llp'] as const;

/** Vendors page key → web permission suffix (`vendors.<suffix>`). */
const VENDOR_PAGES = {
  vendors: 'directory',
  vendor_reports: 'reports',
  vendor_masters: 'masters',
  vendor_settings: 'settings',
} as const;

/**
 * Turns a role's SampleTrack permissions into the ERP-wide strings the web shell checks
 * (`<module>.view`, `<module>.<page>`; `*` = everything). Each new module adds its mapping here,
 * so the server stays the single source of truth for what the sidebar shows.
 */
export function erpPermissions(role: Role, st: PermissionSet, managesTeam = false, wholeOrganisation = true): string[] {
  // An admin whose own permissions leave something out gets the exact list instead.
  if (role === 'superadmin' || (role === 'admin' && st.pages.length === PAGE_KEYS.length && st.actions.length === ACTION_KEYS.length)) return ['*'];
  const out = new Set<string>();
  // Admin → Teams: every team for those who manage users, their own for a team's manager.
  if (managesTeam || st.pages.includes('users')) {
    out.add('admin.view');
    out.add('admin.teams');
  }
  for (const page of st.pages) {
    if (page === 'users') {
      out.add('admin.view');
      out.add('admin.users');
    } else if (page === 'settings') {
      out.add('admin.view');
      out.add('admin.settings');
      // The next numbers tell how many orders there are, so they are for organisation level only.
      if (wholeOrganisation) out.add('admin.numbers');
    } else if (page === 'notifications') {
      out.add('notifications.view');
    } else if (page.startsWith('hub_')) {
      // The Reports Hub is the web shell's "reports" module.
      out.add('reports.view');
      out.add(`reports.${page.slice('hub_'.length)}`);
    } else if (page.startsWith('dwpas_')) {
      out.add('dwpas.view');
      out.add(`dwpas.${page.slice('dwpas_'.length)}`);
    } else if (page.startsWith('complaints_')) {
      out.add('complaints.view');
      out.add(`complaints.${page.slice('complaints_'.length)}`);
    } else if (page.startsWith('electricity_')) {
      out.add('electricity.view');
      out.add(`electricity.${page.slice('electricity_'.length)}`);
    } else if (page.startsWith('maintenance_')) {
      out.add('maintenance.view');
      out.add(`maintenance.${page.slice('maintenance_'.length)}`);
    } else if (page.startsWith('transport_')) {
      out.add('transport.view');
      out.add(`transport.${page.slice('transport_'.length)}`);
    } else if (page.startsWith('crm_')) {
      out.add('crm.view');
      out.add(`crm.${page.slice('crm_'.length)}`);
    } else if (page.startsWith('sales_')) {
      out.add('sales.view');
      out.add(`sales.${page.slice('sales_'.length)}`);
    } else if (page.startsWith('production_')) {
      out.add('production.view');
      out.add(`production.${page.slice('production_'.length)}`);
    } else if (page.startsWith('stock_')) {
      out.add('stock.view');
      out.add(`stock.${page.slice('stock_'.length)}`);
    } else if (page.startsWith('stores_')) {
      out.add('stores.view');
      out.add(`stores.${page.slice('stores_'.length)}`);
    } else if (page.startsWith('purchase_')) {
      out.add('purchase.view');
      out.add(`purchase.${page.slice('purchase_'.length)}`);
    } else if (page in VENDOR_PAGES) {
      out.add('vendors.view');
      out.add(`vendors.${VENDOR_PAGES[page as keyof typeof VENDOR_PAGES]}`);
    } else {
      out.add('samples.view');
      out.add(`samples.${page}`);
    }
  }
  return [...out].sort();
}
