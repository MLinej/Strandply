import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ActivityEntryView,
  ActivityFeedFilters,
  NewRoleInput,
  NumberPreview,
  NumberSeriesView,
  PublicUser,
  RenumberPlan,
  RoleKey,
  RolePermissionsView,
  TeamInput,
  TeamsView,
  TeamView,
  UserFilters,
  UserInput,
  UserPermissionsView,
  UserStats,
} from '@contracts/admin';
import type { PermissionSetView } from '@contracts/session';
import type { ListQuery, ListResult } from '@contracts/common';
import { api } from '@/api/client';
import { ME_KEY } from '@/app/session';

const ST = '/sampletrack';

export const adminKeys = {
  users: ['admin', 'users'] as const,
  userList: (q: object) => ['admin', 'users', 'list', q] as const,
  userStats: ['admin', 'users', 'stats'] as const,
  roles: ['admin', 'roles'] as const,
  teams: ['admin', 'teams'] as const,
  userPermissions: (id: string) => ['admin', 'user-permissions', id] as const,
  numbers: ['admin', 'numbers'] as const,
  activity: ['admin', 'activity'] as const,
  activityList: (q: object) => ['admin', 'activity', 'list', q] as const,
};

export function useUsers(query: ListQuery<UserFilters>) {
  return useQuery({
    queryKey: adminKeys.userList(query),
    queryFn: ({ signal }) => api<ListResult<PublicUser>>(`${ST}/users`, { query, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useUserStats() {
  return useQuery({ queryKey: adminKeys.userStats, queryFn: ({ signal }) => api<UserStats>(`${ST}/users/stats`, { signal }) });
}

function useInvalidate(...keys: (readonly unknown[])[]) {
  const qc = useQueryClient();
  return () => {
    for (const k of keys) void qc.invalidateQueries({ queryKey: k });
  };
}

/** Username taken → ApiError 'username_taken'. Only a superadmin can create or assign Super Admin. */
export function useSaveUser() {
  const invalidate = useInvalidate(adminKeys.users, adminKeys.teams, adminKeys.activity);
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: UserInput }) =>
      id ? api<PublicUser>(`${ST}/users/${id}`, { method: 'PATCH', body: input }) : api<PublicUser>(`${ST}/users`, { method: 'POST', body: input }),
    onSuccess: invalidate,
  });
}

/** Can't deactivate yourself or the last active Super Admin (ApiError 'cannot_deactivate_self' / 'last_superadmin'). */
export function useToggleUserStatus() {
  const invalidate = useInvalidate(adminKeys.users, adminKeys.teams, adminKeys.activity);
  return useMutation({ mutationFn: (id: string) => api<PublicUser>(`${ST}/users/${id}/toggle-status`, { method: 'POST' }), onSuccess: invalidate });
}

export function useDeleteUser() {
  const invalidate = useInvalidate(adminKeys.users, adminKeys.teams, adminKeys.activity);
  return useMutation({ mutationFn: (id: string) => api<void>(`${ST}/users/${id}`, { method: 'DELETE' }), onSuccess: invalidate });
}

export function useRolePermissions() {
  return useQuery({
    queryKey: adminKeys.roles,
    queryFn: ({ signal }) => api<{ rows: RolePermissionsView[] }>(`${ST}/role-permissions`, { signal }).then((r) => r.rows),
  });
}

/** Superadmin only. The change applies on the next request, so the signed-in user's own menu is refreshed too. */
export function useSaveRolePermissions() {
  const invalidate = useInvalidate(adminKeys.roles, adminKeys.activity, ME_KEY);
  return useMutation({
    mutationFn: ({ role, permissions }: { role: RoleKey; permissions: PermissionSetView }) =>
      api<RolePermissionsView>(`${ST}/role-permissions/${role}`, { method: 'PUT', body: permissions }),
    onSuccess: invalidate,
  });
}

/** Superadmin only. Name taken or too short → 422 on `label`. */
export function useCreateRole() {
  const invalidate = useInvalidate(adminKeys.roles, adminKeys.activity);
  return useMutation({ mutationFn: (input: NewRoleInput) => api<RolePermissionsView>(`${ST}/roles`, { method: 'POST', body: input }), onSuccess: invalidate });
}

/** Superadmin only; built-in roles keep their names. */
export function useRenameRole() {
  const invalidate = useInvalidate(adminKeys.roles, adminKeys.activity, adminKeys.users, ME_KEY);
  return useMutation({
    mutationFn: ({ role, label }: { role: RoleKey; label: string }) => api<RolePermissionsView>(`${ST}/roles/${role}`, { method: 'PATCH', body: { label } }),
    onSuccess: invalidate,
  });
}

/** Superadmin only; a role users still have → ApiError 'role_in_use'. */
export function useDeleteRole() {
  const invalidate = useInvalidate(adminKeys.roles, adminKeys.activity);
  return useMutation({ mutationFn: (role: RoleKey) => api<void>(`${ST}/roles/${role}`, { method: 'DELETE' }), onSuccess: invalidate });
}

export function useResetRolePermissions() {
  const invalidate = useInvalidate(adminKeys.roles, adminKeys.activity, ME_KEY);
  return useMutation({ mutationFn: () => api<{ rows: RolePermissionsView[] }>(`${ST}/role-permissions/reset`, { method: 'POST' }), onSuccess: invalidate });
}

/** Every team for an admin; only their own for a team's manager. */
export function useTeams(enabled = true) {
  return useQuery({ queryKey: adminKeys.teams, enabled, queryFn: ({ signal }) => api<TeamsView>(`${ST}/teams`, { signal }) });
}

/** Name taken → 422 on `name`. Members of another team move to this one. */
export function useSaveTeam() {
  const invalidate = useInvalidate(adminKeys.teams, adminKeys.users, adminKeys.activity, ME_KEY);
  return useMutation({
    mutationFn: ({ id, input }: { id?: string; input: TeamInput }) => (id ? api<TeamView>(`${ST}/teams/${id}`, { method: 'PATCH', body: input }) : api<TeamView>(`${ST}/teams`, { method: 'POST', body: input })),
    onSuccess: invalidate,
  });
}

export function useDeleteTeam() {
  const invalidate = useInvalidate(adminKeys.teams, adminKeys.users, adminKeys.activity, ME_KEY);
  return useMutation({ mutationFn: (id: string) => api<void>(`${ST}/teams/${id}`, { method: 'DELETE' }), onSuccess: invalidate });
}

export function useUserPermissions(id: string | null) {
  return useQuery({ queryKey: adminKeys.userPermissions(id ?? ''), enabled: !!id, queryFn: ({ signal }) => api<UserPermissionsView>(`${ST}/users/${id}/permissions`, { signal }) });
}

/** The same as their role's = they follow the role again. Applies on the user's next click. */
export function useSaveUserPermissions() {
  const qc = useQueryClient();
  const invalidate = useInvalidate(adminKeys.users, adminKeys.teams, adminKeys.activity);
  return useMutation({
    mutationFn: ({ id, permissions }: { id: string; permissions: PermissionSetView }) => api<UserPermissionsView>(`${ST}/users/${id}/permissions`, { method: 'PUT', body: { permissions } }),
    onSuccess: (v, { id }) => {
      qc.setQueryData(adminKeys.userPermissions(id), v);
      invalidate();
    },
  });
}

export function useNumberSeries() {
  return useQuery({ queryKey: adminKeys.numbers, queryFn: ({ signal }) => api<{ rows: NumberSeriesView[] }>(`${ST}/settings/numbering`, { signal }).then((r) => r.rows) });
}

/** What the next document would get if the series started again from `from` (0 = not asked). */
export function useNumberPreview(key: string | null, from: number) {
  return useQuery({
    queryKey: [...adminKeys.numbers, 'preview', key, from],
    enabled: !!key && from > 0,
    queryFn: ({ signal }) => api<NumberPreview>(`${ST}/settings/numbering/${key}/preview`, { query: { from }, signal }),
  });
}

/** Any page may show a next number (e.g. Stores), so everything is refreshed. */
export function useResetNumber() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, next }: { key: string; next: number }) => api<NumberSeriesView>(`${ST}/settings/numbering/${key}`, { method: 'PUT', body: { next } }),
    onSuccess: () => void qc.invalidateQueries(),
  });
}

/** What numbering a series again by date would change. */
export function useRenumberPlan(key: string | null) {
  return useQuery({
    queryKey: [...adminKeys.numbers, 'renumber', key],
    enabled: !!key,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) => api<RenumberPlan>(`${ST}/settings/numbering/${key}/renumber`, { signal }),
  });
}

/** `changes`: how many the admin was shown. The server refuses if that is no longer right. Every page may show a number, so all are refreshed. */
export function useRenumber() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, changes }: { key: string; changes: number }) => api<RenumberPlan>(`${ST}/settings/numbering/${key}/renumber`, { method: 'POST', body: { changes } }),
    onSettled: () => void qc.invalidateQueries(),
  });
}

export function useActivity(query: ListQuery<ActivityFeedFilters>) {
  return useQuery({
    queryKey: adminKeys.activityList(query),
    queryFn: ({ signal }) => api<ListResult<ActivityEntryView>>(`${ST}/activity`, { query, signal }),
    placeholderData: keepPreviousData,
  });
}

/** Superadmin only; deletes entries older than N days and logs the purge itself. */
export function usePurgeActivity() {
  const invalidate = useInvalidate(adminKeys.activity);
  return useMutation({
    mutationFn: (olderThanDays: number) => api<{ purged: number; cutoff: string }>(`${ST}/activity/purge`, { method: 'POST', body: { olderThanDays } }),
    onSuccess: invalidate,
  });
}
