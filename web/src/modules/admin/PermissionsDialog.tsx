import { RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PermissionSetView } from '@contracts/session';
import { Button, Modal, Skeleton, useToast } from '@/components/ui';
import { errorMessage } from '../samples/ui/errors';
import { useSaveUserPermissions, useUserPermissions } from './api';
import { samePerms, SECTIONS, type Section } from './permission-sections';

/**
 * One user's own permissions, for admins and for the manager of their team. Starts from what the role gives; a page or
 * action the signed-in person doesn't have themselves is shown but can't be changed (the server checks it again).
 */
export function PermissionsDialog({ userId, onClose }: { userId: string | null; onClose: () => void }) {
  const toast = useToast();
  const query = useUserPermissions(userId);
  const save = useSaveUserPermissions();
  const v = query.data;
  const [draft, setDraft] = useState<PermissionSetView | null>(null);
  useEffect(() => setDraft(userId && v ? v.permissions : null), [userId, v]);

  const mayChange = (section: Section, item: string) => !!v && !v.locked && v.grantable[section].includes(item);
  const put = (section: Section, items: string[], on: boolean) =>
    setDraft((d) => {
      if (!d) return d;
      const allowed = items.filter((i) => mayChange(section, i));
      return { ...d, [section]: on ? [...new Set([...d[section], ...allowed])] : d[section].filter((x) => !allowed.includes(x)) };
    });
  /** The role's ticks for what may be changed here; the rest stays as it is. */
  const roleDraft = (): PermissionSetView | null => {
    if (!v || !draft) return null;
    const mix = (s: Section) => [...v.role[s].filter((i) => mayChange(s, i)), ...draft[s].filter((i) => !mayChange(s, i))];
    return { pages: mix('pages'), actions: mix('actions'), widgets: mix('widgets') };
  };
  const changed = !!v && !!draft && !samePerms(v.permissions, draft);
  const asRole = roleDraft();
  const some = SECTIONS.some((s) => s.items.some((i) => !mayChange(s.key, i)));

  async function onSave() {
    if (!userId || !draft || !v) return;
    try {
      const saved = await save.mutateAsync({ id: userId, permissions: draft });
      toast({ tone: 'success', title: `${v.user.name}’s permissions saved`, description: saved.own ? 'They apply on their next click.' : `The same as ${v.user.roleLabel} again.` });
      onClose();
    } catch (err) {
      toast({ tone: 'error', title: 'Couldn’t save the permissions', description: errorMessage(err) });
    }
  }

  return (
    <Modal
      open={!!userId}
      onClose={onClose}
      size="lg"
      closeOnBackdrop={false}
      title={v ? `${v.user.name}’s permissions` : 'Permissions'}
      description={v ? (v.own ? `Their own, starting from ${v.user.roleLabel}. Changes to that role no longer reach them.` : `The same as ${v.user.roleLabel}. Change a tick to give them their own.`) : undefined}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          {v && !v.locked && (
            <>
              <Button icon={RotateCcw} disabled={!asRole || !draft || samePerms(asRole, draft)} onClick={() => setDraft(asRole)}>
                Same as {v.user.roleLabel}
              </Button>
              <Button variant="primary" disabled={!changed} loading={save.isPending} onClick={() => void onSave()}>
                Save permissions
              </Button>
            </>
          )}
        </>
      }
    >
      {query.isError ? (
        <p className="text-base text-primary">{errorMessage(query.error)}</p>
      ) : !v || !draft ? (
        <Skeleton className="h-72 w-full" />
      ) : (
        <div className="flex flex-col gap-4">
          {(v.locked || some) && <p className="rounded border border-amber/40 bg-amber-light px-3 py-2 text-sm text-ink">{v.locked ?? 'Greyed-out ticks are things you don’t have yourself, or that don’t fit this user’s view level, so you can’t change them.'}</p>}
          {SECTIONS.map((s) => {
            const open = s.items.filter((i) => mayChange(s.key, i));
            const all = open.length > 0 && open.every((i) => draft[s.key].includes(i));
            return (
              <fieldset key={s.title}>
                <legend className="mb-1 flex w-full items-center justify-between text-label font-semibold uppercase tracking-label text-primary">
                  {s.title}
                  {open.length > 0 && (
                    <button type="button" className="text-caption font-medium normal-case tracking-normal text-muted underline hover:text-ink" aria-label={`${all ? 'Untick' : 'Tick'} all: ${s.title}`} onClick={() => put(s.key, open, !all)}>
                      {all ? 'Untick all' : 'Tick all'}
                    </button>
                  )}
                </legend>
                <div className="grid gap-x-4 sm:grid-cols-2">
                  {s.items.map((item) => {
                    const can = mayChange(s.key, item);
                    const on = draft[s.key].includes(item);
                    return (
                      <label key={item} className={`flex min-h-8 items-center gap-2 py-1 text-base ${can ? 'cursor-pointer' : 'text-faint'}`}>
                        <input type="checkbox" aria-label={`${s.key === 'widgets' ? 'Dashboard tile: ' : ''}${s.label[item] ?? item}`} className="h-4 w-4 shrink-0 accent-primary" checked={on} disabled={!can} onChange={() => put(s.key, [item], !on)} />
                        <span>{s.label[item] ?? item}</span>
                        {v.permissions[s.key].includes(item) !== on && (
                          <span className="text-caption text-primary" title="Not saved yet">
                            •
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
