import { Lock, Pencil, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ACTION_KEYS, PAGE_KEYS, WIDGET_KEYS, type RoleKey, type RolePermissionsView } from '@contracts/admin';
import type { PermissionSetView } from '@contracts/session';
import { useSession } from '@/app/session';
import { Button, Card, Input, Modal, Select, Skeleton, useToast } from '@/components/ui';
import { timeAgo } from '@/lib/format';
import { ConfirmDialog } from '../samples/ui/ConfirmDialog';
import { errorMessage, fieldErrors } from '../samples/ui/errors';
import { PageHeader } from '../samples/ui/PageHeader';
import { useCreateRole, useDeleteRole, useRenameRole, useResetRolePermissions, useRolePermissions, useSaveRolePermissions } from './api';

type Section = keyof PermissionSetView;
const SECTIONS: { key: Section; title: string; items: readonly string[]; label: Record<string, string> }[] = [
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

type Matrix = Record<RoleKey, PermissionSetView>;
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const samePerms = (a: PermissionSetView, b: PermissionSetView) => (['pages', 'actions', 'widgets'] as const).every((k) => sameSet(a[k], b[k]));

/** Add a role (name + optional permissions to start from), or rename an added one. */
function RoleDialog({ open, role, roles, onClose }: { open: boolean; role: RolePermissionsView | null; roles: RolePermissionsView[]; onClose: () => void }) {
  const toast = useToast();
  const create = useCreateRole();
  const rename = useRenameRole();
  const [label, setLabel] = useState('');
  const [copyFrom, setCopyFrom] = useState('');
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    if (!open) return;
    setLabel(role?.label ?? '');
    setCopyFrom('');
    setError(undefined);
  }, [open, role]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const name = label.trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 40) return setError('Use 2 to 40 characters');
    try {
      const saved = role ? await rename.mutateAsync({ role: role.role, label: name }) : await create.mutateAsync({ label: name, copyFrom: copyFrom || null });
      toast({
        tone: 'success',
        title: role ? `Renamed to ${saved.label}` : `${saved.label} added`,
        description: role ? undefined : 'Tick what it can see and do, then save. You can now give it to users.',
      });
      onClose();
    } catch (err) {
      setError(fieldErrors(err).label ?? errorMessage(err));
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      title={role ? `Rename ${role.label}` : 'Add role'}
      description={role ? 'Users with this role keep it.' : 'A new role can see nothing until you tick its permissions.'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="role-form" loading={create.isPending || rename.isPending}>
            {role ? 'Rename' : 'Add role'}
          </Button>
        </>
      }
    >
      <form id="role-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-3">
        <Input required label="Role name" placeholder="Accounts, Stores team…" maxLength={40} autoFocus value={label} onChange={(e) => setLabel(e.target.value)} error={error} />
        {!role && (
          <Select
            label="Start with the permissions of"
            placeholder="Nothing (tick them yourself)"
            options={roles.filter((r) => !r.locked).map((r) => ({ value: r.role, label: r.label }))}
            value={copyFrom}
            onChange={(e) => setCopyFrom(e.target.value)}
          />
        )}
      </form>
    </Modal>
  );
}

/** Role permissions matrix (legacy renderPermMatrix / savePerms / resetPerms). Only a Super Admin edits it, and adds, renames or deletes roles. */
export function RolesPage() {
  const toast = useToast();
  const { user } = useSession();
  const roles = useRolePermissions();
  const save = useSaveRolePermissions();
  const reset = useResetRolePermissions();
  const [draft, setDraft] = useState<Matrix | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [roleDialog, setRoleDialog] = useState<RolePermissionsView | 'new' | null>(null);
  const [deleting, setDeleting] = useState<RolePermissionsView | null>(null);
  const del = useDeleteRole();
  const editable = !!user.isSuperadmin;

  const saved = useMemo(() => (roles.data ? (Object.fromEntries(roles.data.map((r) => [r.role, r.permissions])) as Matrix) : null), [roles.data]);
  // When the saved matrix reloads (a role added, renamed or deleted), unsaved ticks on the other roles are kept.
  const prevSaved = useRef<Matrix | null>(null);
  useEffect(() => {
    const prev = prevSaved.current;
    prevSaved.current = saved;
    setDraft((d) => {
      if (!saved || !d || !prev) return saved;
      return Object.fromEntries(Object.entries(saved).map(([role, perms]) => [role, d[role] && prev[role] && samePerms(prev[role], perms) ? d[role] : perms]));
    });
  }, [saved]);
  // The draft catches up with a reloaded list one render later, so a role it doesn't have yet shows as saved.
  const current: Matrix | null = saved && draft ? Object.fromEntries(Object.entries(saved).map(([r, p]) => [r, draft[r] ?? p])) : null;
  const changed = saved && current ? Object.keys(saved).filter((r) => !samePerms(saved[r]!, current[r]!)) : [];

  function toggle(role: RoleKey, section: Section, item: string) {
    setDraft((d) => {
      if (!d) return d;
      const perms = d[role] ?? saved?.[role];
      if (!perms) return d;
      const list = perms[section];
      const next = list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
      return { ...d, [role]: { ...perms, [section]: next } };
    });
  }

  async function onSave() {
    if (!current) return;
    try {
      for (const role of changed) await save.mutateAsync({ role, permissions: current[role]! });
      toast({ tone: 'success', title: 'Permissions saved', description: 'They apply on each user’s next click.' });
    } catch (err) {
      toast({ tone: 'error', title: 'Couldn’t save permissions', description: errorMessage(err) });
    }
  }
  async function onDelete() {
    if (!deleting) return;
    try {
      await del.mutateAsync(deleting.role);
      toast({ tone: 'success', title: `${deleting.label} deleted` });
    } catch (err) {
      toast({ tone: 'error', title: 'Couldn’t delete the role', description: errorMessage(err) });
    }
    setDeleting(null);
  }
  async function onReset() {
    try {
      await reset.mutateAsync();
      toast({ tone: 'success', title: 'Permissions reset to the defaults' });
    } catch (err) {
      toast({ tone: 'error', title: 'Couldn’t reset', description: errorMessage(err) });
    }
    setConfirmReset(false);
  }

  const rows = roles.data ?? [];
  return (
    <div className="flex flex-col gap-3.5 p-6">
      <PageHeader
        title="Roles & permissions"
        description={editable ? 'Tick what each role can see and do. Super Admin always has everything.' : 'What each role can see and do. Only a Super Admin can change this.'}
        actions={
          editable && (
            <>
              <Button icon={RotateCcw} onClick={() => setConfirmReset(true)}>
                Reset to defaults
              </Button>
              <Button icon={Plus} onClick={() => setRoleDialog('new')}>
                Add role
              </Button>
              {changed.length > 0 && <Button onClick={() => setDraft(saved)}>Discard</Button>}
              <Button variant="primary" icon={Save} disabled={changed.length === 0} loading={save.isPending} onClick={onSave}>
                Save{changed.length > 0 ? ` (${changed.length})` : ''}
              </Button>
            </>
          )
        }
      />
      {!current ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <Card flush>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-base">
              <thead>
                <tr className="border-b border-divider bg-page">
                  <th className="px-4 py-2.5 text-left text-label font-semibold uppercase tracking-label text-muted">Permission</th>
                  {rows.map((r) => (
                    <th key={r.role} scope="col" className="px-3 py-2.5 text-center">
                      <span className="flex flex-col items-center gap-0.5">
                        <span className="flex items-center gap-1 font-semibold">
                          {r.locked && <Lock className="h-3.5 w-3.5 text-faint" aria-hidden />}
                          {r.label}
                        </span>
                        <span className="text-caption font-normal text-faint">
                          {r.builtIn ? (r.updatedAt ? `Changed ${timeAgo(r.updatedAt)}` : 'Default') : `Added · ${r.userCount} user${r.userCount === 1 ? '' : 's'}`}
                        </span>
                        {editable && !r.builtIn && (
                          <span className="flex gap-0.5">
                            <button type="button" aria-label={`Rename ${r.label}`} title="Rename" onClick={() => setRoleDialog(r)} className="rounded p-1 text-faint hover:bg-page hover:text-ink">
                              <Pencil className="h-3.5 w-3.5" aria-hidden />
                            </button>
                            <button type="button" aria-label={`Delete ${r.label}`} title="Delete" onClick={() => setDeleting(r)} className="rounded p-1 text-faint hover:bg-primary-light hover:text-primary">
                              <Trash2 className="h-3.5 w-3.5" aria-hidden />
                            </button>
                          </span>
                        )}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {SECTIONS.map((s) => (
                  <Fragment key={s.title}>
                    <tr className="bg-page/60">
                      <th colSpan={rows.length + 1} scope="colgroup" className="px-4 pb-1 pt-3 text-left text-label font-semibold uppercase tracking-label text-primary">
                        {s.title}
                      </th>
                    </tr>
                    {s.items.map((item) => (
                      <tr key={item} className="h-row border-b border-divider">
                        <th scope="row" className="px-4 text-left font-medium">
                          {s.label[item] ?? item}
                        </th>
                        {rows.map((r) => {
                          const on = r.locked || !!current?.[r.role]?.[s.key].includes(item);
                          const dirty = !r.locked && !!saved?.[r.role]?.[s.key].includes(item) !== on;
                          return (
                            <td key={r.role} className="px-3 text-center">
                              <input
                                type="checkbox"
                                className="h-4 w-4 cursor-pointer accent-primary disabled:cursor-default"
                                aria-label={`${r.label}: ${s.label[item] ?? item}`}
                                checked={on}
                                disabled={!editable || r.locked}
                                onChange={() => toggle(r.role, s.key, item)}
                              />
                              {dirty && <span className="ml-1 text-caption text-primary" title="Not saved yet">•</span>}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      <ConfirmDialog open={confirmReset} title="Reset all roles to the defaults?" confirmLabel="Reset" danger busy={reset.isPending} onConfirm={onReset} onClose={() => setConfirmReset(false)}>
        Every custom change to Admin, Dispatch, Marketing and Management is lost. Roles you added keep their permissions. Users see the new menus on their next click.
      </ConfirmDialog>
      <RoleDialog open={roleDialog !== null} role={roleDialog === 'new' ? null : roleDialog} roles={rows} onClose={() => setRoleDialog(null)} />
      <ConfirmDialog
        open={!!deleting}
        title={`Delete ${deleting?.label ?? 'role'}?`}
        confirmLabel={deleting?.userCount ? 'OK' : 'Delete'}
        danger={!deleting?.userCount}
        busy={del.isPending}
        onConfirm={deleting?.userCount ? () => setDeleting(null) : onDelete}
        onClose={() => setDeleting(null)}
      >
        {deleting?.userCount
          ? `${deleting.userCount} user${deleting.userCount === 1 ? ' has' : 's have'} this role. Give them another role on the Users page first.`
          : 'The role and its permissions are removed. This can’t be undone.'}
      </ConfirmDialog>
    </div>
  );
}
