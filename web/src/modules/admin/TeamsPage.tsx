import { KeyRound, Pencil, Plus, Trash2, UsersRound } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type { PublicUser, TeamView } from '@contracts/admin';
import { useSession } from '@/app/session';
import { Button, Card, EmptyState, Input, Modal, MultiSelect, Pill, Select, Skeleton, StatusPill, useToast } from '@/components/ui';
import { ConfirmDialog } from '../samples/ui/ConfirmDialog';
import { errorMessage, fieldErrors } from '../samples/ui/errors';
import { PageHeader } from '../samples/ui/PageHeader';
import { useDeleteTeam, useSaveTeam, useTeams, useUsers } from './api';
import { PermissionsDialog } from './PermissionsDialog';
import { VIEW_LEVEL_LABEL } from './view-levels';

function TeamForm({ open, team, teams, onClose }: { open: boolean; team: TeamView | null; teams: TeamView[]; onClose: () => void }) {
  const toast = useToast();
  const save = useSaveTeam();
  const users = useUsers({ pageSize: 100, sort: 'name' }).data?.rows ?? [];
  const [f, setF] = useState({ name: '', managerId: '', memberIds: [] as string[] });
  const [errors, setErrors] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open) return;
    setErrors({});
    setF({ name: team?.name ?? '', managerId: team?.managerId ?? '', memberIds: team?.members.map((m) => m.id) ?? [] });
  }, [open, team]);
  const manager = users.find((u) => u.id === f.managerId);
  const moving = users.filter((u) => f.memberIds.includes(u.id) && u.teamId && u.teamId !== team?.id);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (f.name.trim().length < 2) return setErrors({ name: 'Use at least 2 characters' });
    try {
      const saved = await save.mutateAsync({ id: team?.id, input: { name: f.name.trim(), managerId: f.managerId || null, memberIds: f.memberIds } });
      toast({ tone: 'success', title: team ? `${saved.name} updated` : `${saved.name} added` });
      onClose();
    } catch (err) {
      setErrors(fieldErrors(err));
      toast({ tone: 'error', title: 'Couldn’t save the team', description: errorMessage(err) });
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      closeOnBackdrop={false}
      title={team ? `Edit ${team.name}` : 'Add team'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="team-form" loading={save.isPending}>
            {team ? 'Save changes' : 'Add team'}
          </Button>
        </>
      }
    >
      <form id="team-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-3 pb-40">
        <Input required label="Team name" placeholder="Marketing" maxLength={60} value={f.name} onChange={(e) => setF((x) => ({ ...x, name: e.target.value }))} error={errors.name} />
        <Select
          label="Manager"
          placeholder="Nobody yet"
          options={users.filter((u) => u.status === 'Active' || u.id === f.managerId).map((u) => ({ value: u.id, label: `${u.name} · ${u.roleLabel}` }))}
          value={f.managerId}
          onChange={(e) => setF((x) => ({ ...x, managerId: e.target.value }))}
          error={errors.managerId}
          hint={manager?.viewLevel === 'user' ? `${manager.name} is at User level and would still see only their own records. Set them to Team level on the Users page.` : 'Can set the permissions of the members, up to their own.'}
        />
        <MultiSelect label="Members" placeholder="Pick the members" options={users.map((u) => ({ value: u.id, label: `${u.name} · ${u.roleLabel}` }))} value={f.memberIds} onChange={(memberIds) => setF((x) => ({ ...x, memberIds }))} />
        <p className="text-caption text-faint">Everyone keeps the permissions of their role until you or the manager change them on the team’s card.</p>
        {errors.memberIds && <p className="text-caption text-primary">{errors.memberIds}</p>}
        {moving.length > 0 && <p className="text-sm text-muted">{moving.map((u) => `${u.name} moves here from ${teams.find((t) => t.id === u.teamId)?.name ?? 'another team'}`).join('. ')}.</p>}
      </form>
    </Modal>
  );
}

/** One person of a team, with what they may do. Nobody changes their own or a Super Admin's permissions. */
function PersonRow({ user: u, manager = false, onPermissions }: { user: PublicUser; manager?: boolean; onPermissions: (id: string) => void }) {
  const me = useSession().user;
  const everything = u.role === 'superadmin';
  return (
    <li className="flex flex-wrap items-center gap-2 px-4 py-2.5">
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate font-semibold text-ink">
          {u.name}
          {u.id === me.id && <span className="ml-1.5 text-caption font-normal text-faint">(you)</span>}
        </span>
        <span className="text-caption text-muted">
          {u.roleLabel} · {VIEW_LEVEL_LABEL[everything ? 'organisation' : u.viewLevel]} level · {everything ? 'every permission' : u.ownPermissions ? 'custom permissions' : 'role permissions'}
        </span>
      </span>
      {manager && <Pill tone="purple">Manager</Pill>}
      {u.status !== 'Active' && <StatusPill status={u.status} />}
      {u.id !== me.id && !everything && (
        <Button size="sm" icon={KeyRound} aria-label={`Permissions of ${u.name}`} onClick={() => onPermissions(u.id)}>
          Permissions
        </Button>
      )}
    </li>
  );
}

/** Teams: admins add them, and pick the manager and members; a manager sees their own and sets the members' permissions. Admins set the manager's here too. */
export function TeamsPage() {
  const toast = useToast();
  const { canDo } = useSession();
  const query = useTeams();
  const remove = useDeleteTeam();
  const [form, setForm] = useState<TeamView | 'new' | null>(null);
  const [deleting, setDeleting] = useState<TeamView | null>(null);
  const [permissionsOf, setPermissionsOf] = useState<string | null>(null);
  const rows = query.data?.rows ?? [];
  const manage = !!query.data?.canManage;
  const canEdit = manage && canDo('edit');

  async function onDelete() {
    if (!deleting) return;
    try {
      await remove.mutateAsync(deleting.id);
      toast({ tone: 'success', title: `${deleting.name} deleted` });
    } catch (err) {
      toast({ tone: 'error', title: 'Couldn’t delete the team', description: errorMessage(err) });
    }
    setDeleting(null);
  }

  return (
    <div className="flex flex-col gap-3.5 p-6">
      <PageHeader
        title="Teams"
        description={manage || !query.data ? 'Who works together, and who manages them. Everyone starts with the permissions of their role; you or their manager can change them at any time.' : 'The people you manage. You can give them any permission you have yourself.'}
        actions={
          canEdit && (
            <Button variant="primary" icon={Plus} onClick={() => setForm('new')}>
              Add team
            </Button>
          )
        }
      />
      {query.isError ? (
        <Card>
          <p className="text-base text-primary">{errorMessage(query.error)}</p>
        </Card>
      ) : query.isLoading ? (
        <Skeleton className="h-48 w-full" />
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState icon={UsersRound} title="No teams yet" />
        </Card>
      ) : (
        <div className="grid gap-3.5 xl:grid-cols-2">
          {rows.map((t) => (
            <Card key={t.id} flush>
              <div className="flex items-center gap-2 border-b border-divider px-4 py-3">
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-base font-semibold text-ink">{t.name}</h2>
                  <p className="text-sm text-muted">
                    {t.members.length} member{t.members.length === 1 ? '' : 's'}
                    {!t.managerName && ' · no manager'}
                  </p>
                </div>
                {canEdit && <Button size="sm" icon={Pencil} aria-label={`Edit ${t.name}`} onClick={() => setForm(t)} />}
                {manage && canDo('delete') && <Button size="sm" icon={Trash2} aria-label={`Delete ${t.name}`} onClick={() => setDeleting(t)} />}
              </div>
              {t.manager && (
                <ul className="border-b border-divider bg-page">
                  <PersonRow user={t.manager} manager onPermissions={setPermissionsOf} />
                </ul>
              )}
              {t.members.every((u) => u.id === t.managerId) ? (
                <p className="px-4 py-3 text-base text-muted">{t.manager ? 'No other members yet.' : 'Nobody in this team yet.'}</p>
              ) : (
                <ul className="divide-y divide-divider">
                  {t.members
                    .filter((u) => u.id !== t.managerId)
                    .map((u) => (
                      <PersonRow key={u.id} user={u} onPermissions={setPermissionsOf} />
                    ))}
                </ul>
              )}
            </Card>
          ))}
        </div>
      )}
      {canEdit && <TeamForm open={form !== null} team={form === 'new' ? null : form} teams={rows} onClose={() => setForm(null)} />}
      <PermissionsDialog userId={permissionsOf} onClose={() => setPermissionsOf(null)} />
      <ConfirmDialog open={!!deleting} title={`Delete ${deleting?.name ?? ''}?`} confirmLabel="Delete" danger busy={remove.isPending} onConfirm={onDelete} onClose={() => setDeleting(null)}>
        Its members keep their accounts but are in no team. Those at Team level then see only their own records.
      </ConfirmDialog>
    </div>
  );
}
