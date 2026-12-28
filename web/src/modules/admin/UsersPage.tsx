import { KeyRound, Lock, Pencil, Plus, Search, Trash2, Unlock, Users } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { BUILTIN_ROLE_KEYS, type BuiltinRoleKey, type PublicUser, type RoleKey, type UserInput, type ViewLevelKey } from '@contracts/admin';
import { useSession } from '@/app/session';
import { Button, DataTable, EmptyState, Input, KpiTile, MenuItem, MenuSeparator, Modal, MultiSelect, Pagination, Select, StatusPill, type Column, useToast } from '@/components/ui';
import { usePageSize } from '@/lib/page-size';
import { formatDate } from '@/lib/format';
import { ConfirmDialog } from '../samples/ui/ConfirmDialog';
import { errorMessage, fieldErrors } from '../samples/ui/errors';
import { multiParam, useSearchParam, useUrlState } from '../samples/ui/list-state';
import { PageHeader } from '../samples/ui/PageHeader';
import { RowMenu, runAndClose } from '../samples/ui/RowMenu';
import { sortMapping } from '../samples/ui/table-sort';
import { useDeleteUser, useRolePermissions, useSaveUser, useTeams, useToggleUserStatus, useUsers, useUserStats } from './api';
import { PermissionsDialog } from './PermissionsDialog';
import { VIEW_LEVEL_LABEL, VIEW_LEVELS } from './view-levels';

const ROLE_LABEL: Record<BuiltinRoleKey, string> = {
  superadmin: 'Super Admin',
  admin: 'Admin',
  dispatch: 'Dispatch Dept',
  marketing: 'Marketing',
  management: 'Management',
};
const ROLE_NOTE: Record<string, string> = {
  superadmin: 'Everything, including role permissions',
  admin: 'Manage all records and users',
  dispatch: 'Dispatches, tracking and couriers',
  marketing: 'Requests, parties and products',
  management: 'Dashboard and reports, read-only',
};
/** Built-in roles, then the ones a Super Admin added on Roles & permissions. */
function useRoleOptions(): { value: RoleKey; label: string }[] {
  const roles = useRolePermissions();
  return roles.data ? roles.data.map((r) => ({ value: r.role, label: r.label })) : BUILTIN_ROLE_KEYS.map((r) => ({ value: r, label: ROLE_LABEL[r] }));
}

const PAGE_SIZE = 10;
const SORT = sortMapping({ name: 'name', username: 'username', role: 'role', status: 'status', created: 'createdAt' });

type Form = { name: string; username: string; email: string; phone: string; department: string; role: RoleKey; status: 'Active' | 'Inactive'; viewLevel: ViewLevelKey; teamId: string; password: string };
const EMPTY: Form = { name: '', username: '', email: '', phone: '', department: '', role: 'dispatch', status: 'Active', viewLevel: 'organisation', teamId: '', password: '' };

function UserForm({ open, user, onClose, onPermissions }: { open: boolean; user: PublicUser | null; onClose: () => void; /** Open this user's own permissions next. */ onPermissions: (u: PublicUser) => void }) {
  const toast = useToast();
  const { user: me } = useSession();
  const save = useSaveUser();
  const [f, setF] = useState<Form>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open) return;
    setErrors({});
    setF(user ? { name: user.name, username: user.username, email: user.email ?? '', phone: user.phone ?? '', department: user.department ?? '', role: user.role, status: user.status, viewLevel: user.viewLevel, teamId: user.teamId ?? '', password: '' } : EMPTY);
  }, [open, user]);
  const set = <K extends keyof Form>(k: K) => (v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  // Only a Super Admin can give out the Super Admin role.
  const roles = useRoleOptions().filter((r) => r.value !== 'superadmin' || me.isSuperadmin || user?.role === 'superadmin');

  const teams = useTeams(open).data?.rows ?? [];
  const everything = f.role === 'superadmin';
  const ownLevel = user?.id === me.id;

  async function submit(thenPermissions = false) {
    const local: Record<string, string> = {};
    if (!f.name.trim()) local.name = 'Full name is required';
    if (!f.username.trim()) local.username = 'Username is required';
    if (!user && f.password.length < 8) local.password = 'At least 8 characters';
    if (user && f.password && f.password.length < 8) local.password = 'At least 8 characters, or leave blank to keep it';
    if (!everything && f.viewLevel === 'team' && !f.teamId && !teams.some((t) => t.managerId && t.managerId === user?.id)) local.teamId = 'Pick the team whose records they see';
    if (Object.keys(local).length) {
      setErrors(local);
      return;
    }
    const input: UserInput = {
      name: f.name.trim(),
      username: f.username.trim(),
      email: f.email.trim() || null,
      phone: f.phone.trim() || null,
      department: f.department.trim() || null,
      role: f.role,
      status: f.status,
      ...(ownLevel ? {} : { viewLevel: everything ? ('organisation' as const) : f.viewLevel }),
      teamId: f.teamId || null,
      ...(f.password ? { password: f.password } : {}),
    };
    try {
      const saved = await save.mutateAsync({ id: user?.id, input });
      toast({ tone: 'success', title: user ? `${saved.name} updated` : `${saved.name} added` });
      onClose();
      if (thenPermissions) onPermissions(saved);
    } catch (err) {
      const fe = fieldErrors(err);
      if ((err as { code?: string }).code === 'username_taken') fe.username = 'That username is already taken';
      setErrors(fe);
      toast({ tone: 'error', title: 'Couldn’t save the user', description: errorMessage(err) });
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      closeOnBackdrop={false}
      title={user ? `Edit ${user.name}` : 'Add user'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          {!user && f.role !== 'superadmin' && (
            <Button icon={KeyRound} disabled={save.isPending} onClick={() => void submit(true)}>
              Add and set permissions
            </Button>
          )}
          <Button variant="primary" type="submit" form="user-form" loading={save.isPending}>
            {user ? 'Save changes' : 'Add user'}
          </Button>
        </>
      }
    >
      <form id="user-form" noValidate onSubmit={(e: FormEvent) => (e.preventDefault(), void submit())} className="grid gap-3 sm:grid-cols-2">
        <Input required label="Full name" value={f.name} onChange={(e) => set('name')(e.target.value)} error={errors.name} />
        <Input required label="Username" autoCapitalize="none" spellCheck={false} placeholder="Used to sign in" value={f.username} onChange={(e) => set('username')(e.target.value)} error={errors.username} />
        <Input label="Email" type="email" value={f.email} onChange={(e) => set('email')(e.target.value)} error={errors.email} />
        <Input label="Phone" value={f.phone} onChange={(e) => set('phone')(e.target.value)} />
        <Input label="Department" placeholder="Sales, Operations…" value={f.department} onChange={(e) => set('department')(e.target.value)} />
        <Select label="Status" options={[{ value: 'Active', label: 'Active' }, { value: 'Inactive', label: 'Inactive' }]} value={f.status} onChange={(e) => set('status')(e.target.value as Form['status'])} disabled={user?.id === me.id} hint={user?.id === me.id ? 'You can’t deactivate yourself.' : undefined} />
        <Select required label="Role" options={roles} value={f.role} onChange={(e) => set('role')(e.target.value)} hint={user?.ownPermissions && f.role !== user.role ? 'Their own permissions are replaced by the new role’s.' : (ROLE_NOTE[f.role] ?? 'Access set on Roles & permissions')} />
        <Select label="Team" placeholder="No team" options={teams.map((t) => ({ value: t.id, label: t.managerName ? `${t.name} (${t.managerName})` : t.name }))} value={f.teamId} onChange={(e) => set('teamId')(e.target.value)} error={errors.teamId} hint={teams.length ? undefined : 'Add teams on Admin → Teams.'} />
        <fieldset className="sm:col-span-2" disabled={everything || ownLevel}>
          <legend className="mb-1 text-sm font-medium text-ink">What they see in Samples, CRM, Sales and Complaints</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {VIEW_LEVELS.map((v) => {
              const on = (everything ? 'organisation' : f.viewLevel) === v.key;
              return (
                <label key={v.key} className={`flex cursor-pointer items-start gap-2 rounded border p-2.5 ${on ? 'border-primary bg-primary-light' : 'border-divider'} ${everything || ownLevel ? 'cursor-default opacity-70' : ''}`}>
                  <input type="radio" name="viewLevel" className="mt-0.5 accent-primary" checked={on} onChange={() => set('viewLevel')(v.key)} aria-label={v.label} />
                  <span className="leading-tight">
                    <span className="block font-semibold text-ink">{v.label}</span>
                    <span className="text-caption text-muted">{v.note}</span>
                  </span>
                </label>
              );
            })}
          </div>
          {errors.viewLevel && <p className="mt-1 text-caption text-primary">{errors.viewLevel}</p>}
          <p className="mt-1 text-caption text-faint">{everything ? 'A Super Admin always sees everything.' : ownLevel ? 'Someone else has to change your own level.' : 'CRM, Sales and Complaints find a person’s records by their name as salesperson, so it must match the full name above.'}</p>
        </fieldset>
        <Input
          required={!user}
          label="Password"
          type="password"
          autoComplete="new-password"
          placeholder={user ? 'Leave blank to keep the current one' : 'At least 8 characters'}
          value={f.password}
          onChange={(e) => set('password')(e.target.value)}
          error={errors.password}
          hint={user ? 'Changing it signs the user out everywhere.' : undefined}
        />
      </form>
    </Modal>
  );
}

/** User management (legacy renderUserTable / saveUser / toggleUserStatus / delUser / renderUserStats). */
export function UsersPage() {
  const toast = useToast();
  const { user: me, canDo } = useSession();
  const url = useUrlState(['role', 'status', 'viewLevel', 'teamId'] as const);
  const [pageSize, setPageSize] = usePageSize(PAGE_SIZE);
  const roleOptions = useRoleOptions();
  const [search, setSearch] = useSearchParam(url);
  const list = useUsers({
    q: url.q || undefined,
    sort: url.sort || undefined,
    page: url.page,
    pageSize,
    filters: { role: (url.values.role || undefined) as RoleKey | undefined, status: (url.values.status || undefined) as 'Active' | 'Inactive' | undefined, viewLevel: (url.values.viewLevel || undefined) as ViewLevelKey | undefined, teamId: url.values.teamId || undefined },
  });
  const teams = useTeams().data?.rows ?? [];
  const stats = useUserStats().data;
  const toggle = useToggleUserStatus();
  const remove = useDeleteUser();
  const [form, setForm] = useState<PublicUser | 'new' | null>(null);
  const [permissionsOf, setPermissionsOf] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<PublicUser | null>(null);
  const canEdit = canDo('edit');
  const canManage = (u: PublicUser) => u.role !== 'superadmin' || !!me.isSuperadmin;

  async function onToggle(u: PublicUser) {
    try {
      const r = await toggle.mutateAsync(u.id);
      toast({ tone: 'success', title: `${r.name} is now ${r.status}` });
    } catch (err) {
      toast({ tone: 'error', title: 'Couldn’t change the status', description: errorMessage(err) });
    }
  }
  async function onDelete() {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast({ tone: 'success', title: `${toDelete.name} deleted` });
    } catch (err) {
      toast({ tone: 'error', title: 'Couldn’t delete', description: errorMessage(err) });
    }
    setToDelete(null);
  }

  const columns: Column<PublicUser>[] = [
    {
      id: 'name',
      header: 'Name',
      sortValue: (u) => u.name,
      cell: (u) => (
        <span className="flex flex-col leading-tight">
          <span className="font-semibold">
            {u.name}
            {u.id === me.id && <span className="ml-1.5 text-caption font-normal text-faint">(you)</span>}
          </span>
          {u.department && <span className="text-caption text-faint">{u.department}</span>}
        </span>
      ),
    },
    { id: 'username', header: 'Username', width: '130px', sortValue: (u) => u.username, className: 'font-mono text-sm', cell: (u) => u.username },
    { id: 'contact', header: 'Contact', width: '210px', className: 'text-muted', cell: (u) => [u.email, u.phone].filter(Boolean).join(' · ') || '—' },
    { id: 'role', header: 'Role', width: '130px', sortValue: (u) => u.role, cell: (u) => (
        <span className="flex flex-col leading-tight">
          <span>{u.roleLabel}</span>
          {u.ownPermissions && <span className="text-caption text-faint">own permissions</span>}
        </span>
      ) },
    {
      id: 'sees',
      header: 'Sees',
      width: '140px',
      cell: (u) => (
        <span className="flex flex-col leading-tight">
          <span>{VIEW_LEVEL_LABEL[u.role === 'superadmin' ? 'organisation' : u.viewLevel]}</span>
          {u.teamId && <span className="text-caption text-faint">{teams.find((t) => t.id === u.teamId)?.name}</span>}
        </span>
      ),
    },
    { id: 'status', header: 'Status', width: '92px', sortValue: (u) => u.status, cell: (u) => <StatusPill status={u.status} /> },
    { id: 'created', header: 'Added', width: '110px', sortValue: (u) => u.createdAt, className: 'text-muted', cell: (u) => formatDate(u.createdAt.slice(0, 10)) },
    {
      id: 'actions',
      header: <span className="sr-only">Actions</span>,
      width: '48px',
      align: 'right',
      cell: (u) =>
        canManage(u) &&
        (canEdit || canDo('delete')) && (
          <RowMenu label={`Actions for ${u.name}`}>
            {(close) => (
              <>
                {canEdit && (
                  <>
                    <MenuItem icon={Pencil} onClick={runAndClose(close, () => setForm(u))}>
                      Edit
                    </MenuItem>
                    {u.role !== 'superadmin' && u.id !== me.id && (
                      <MenuItem icon={KeyRound} onClick={runAndClose(close, () => setPermissionsOf(u.id))}>
                        Permissions
                      </MenuItem>
                    )}
                    {u.id !== me.id && (
                      <MenuItem icon={u.status === 'Active' ? Lock : Unlock} onClick={runAndClose(close, () => void onToggle(u))}>
                        {u.status === 'Active' ? 'Deactivate' : 'Activate'}
                      </MenuItem>
                    )}
                  </>
                )}
                {canDo('delete') && u.id !== me.id && (
                  <>
                    <MenuSeparator />
                    <MenuItem icon={Trash2} className="text-primary" onClick={runAndClose(close, () => setToDelete(u))}>
                      Delete
                    </MenuItem>
                  </>
                )}
              </>
            )}
          </RowMenu>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-3.5 p-6">
      <PageHeader
        title="Users"
        description="Who can sign in, whose records they see and what they may do."
        actions={
          canEdit && (
            <Button variant="primary" icon={Plus} onClick={() => setForm('new')}>
              Add user
            </Button>
          )
        }
      />
      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
          <KpiTile variant="compact" label="Users" value={stats.total} meta={`${stats.active} active · ${stats.inactive} inactive`} />
          {roleOptions.map(({ value: r, label }) => (
            <button key={r} type="button" className="flex text-left [&>*]:flex-1" onClick={() => url.set({ role: url.values.role === r ? null : r })} aria-pressed={url.values.role === r}>
              <KpiTile variant="compact" label={label} value={stats.byRole[r] ?? 0} className={url.values.role === r ? 'border-primary-border' : undefined} />
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2.5">
        <Input aria-label="Search users" icon={Search} placeholder="Name, username, email or phone" value={search} onChange={(e) => setSearch(e.target.value)} containerClassName="w-[300px]" />
        <MultiSelect aria-label="Role" placeholder="All roles" options={roleOptions} {...multiParam(url, 'role')} containerClassName="w-[180px]" />
        <Select aria-label="Status" placeholder="Any status" options={[{ value: 'Active', label: 'Active' }, { value: 'Inactive', label: 'Inactive' }]} value={url.values.status} onChange={(e) => url.set({ status: e.target.value })} containerClassName="w-[150px]" />
        <Select aria-label="View level" placeholder="Any view level" options={VIEW_LEVELS.map((v) => ({ value: v.key, label: v.label }))} value={url.values.viewLevel} onChange={(e) => url.set({ viewLevel: e.target.value })} containerClassName="w-[160px]" />
        {teams.length > 0 && <Select aria-label="Team" placeholder="All teams" options={teams.map((t) => ({ value: t.id, label: t.name }))} value={url.values.teamId} onChange={(e) => url.set({ teamId: e.target.value })} containerClassName="w-[160px]" />}
      </div>
      <DataTable
        label="Users"
        columns={columns}
        rows={list.data?.rows ?? []}
        getRowId={(u) => u.id}
        minWidth={1100}
        loading={list.isLoading}
        sort={SORT.fromApi(url.sort)}
        onSortChange={(s) => url.set({ sort: SORT.toApi(s) ?? null })}
        manualSort
        onRowClick={canEdit ? (u) => canManage(u) && setForm(u) : undefined}
        empty={<EmptyState icon={Users} title="No users match" />}
        footer={(list.data?.total ?? 0) > 0 && <Pagination page={url.page} pageSize={pageSize} onPageSizeChange={setPageSize} total={list.data!.total} onPageChange={(n) => url.set({ page: n })} />}
      />
      <UserForm open={form !== null} user={form === 'new' ? null : form} onClose={() => setForm(null)} onPermissions={(u) => setPermissionsOf(u.id)} />
      <PermissionsDialog userId={permissionsOf} onClose={() => setPermissionsOf(null)} />
      <ConfirmDialog open={!!toDelete} title={`Delete ${toDelete?.name ?? ''}?`} confirmLabel="Delete" danger busy={remove.isPending} onConfirm={onDelete} onClose={() => setToDelete(null)}>
        They’re signed out at once and can’t sign in again. Their past activity stays in the log.
      </ConfirmDialog>
    </div>
  );
}
