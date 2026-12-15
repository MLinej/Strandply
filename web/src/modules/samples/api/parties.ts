import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AssigneeOption,
  DuplicatePartyDetails,
  InUseDetails,
  ListQuery,
  ListResult,
  PartyFilters,
  PartyInput,
  PartyProfile,
  PartyReviewPair,
  PartyStatus,
  PartyView,
} from '@contracts/sampletrack';
import { api, downloadFile, isApiError } from '@/api/client';
import { stKeys } from './keys';

const BASE = '/sampletrack/parties';

export type PartyQuery = ListQuery<PartyFilters>;

export function useParties(query: PartyQuery, { enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    enabled,
    queryKey: stKeys.parties.list(query),
    queryFn: ({ signal }) => api<ListResult<PartyView>>(BASE, { query, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useParty(id: string | undefined) {
  return useQuery({
    queryKey: stKeys.parties.detail(id ?? ''),
    queryFn: ({ signal }) => api<PartyView>(`${BASE}/${id}`, { signal }),
    enabled: !!id,
  });
}

/** Party 360°: samples, CRM history and the timeline (CRM part null without CRM access). */
export function usePartyProfile(id: string | undefined) {
  return useQuery({ queryKey: [...stKeys.parties.detail(id ?? ''), 'profile'], queryFn: ({ signal }) => api<PartyProfile>(`${BASE}/${id}/profile`, { signal }), enabled: !!id });
}

/** The duplicate check, while a party is typed in. Runs once a name is there; the save checks again. */
export function usePartyCheck(input: { name: string; city?: string; state?: string; gst?: string; mobile?: string; excludeId?: string }, enabled = true) {
  const query = Object.fromEntries(Object.entries(input).filter(([, v]) => v && String(v).trim())) as Record<string, string>;
  return useQuery({
    enabled: enabled && (input.name ?? '').trim().length >= 3,
    queryKey: [...stKeys.parties.all, 'check', query],
    queryFn: ({ signal }) => api<DuplicatePartyDetails>(`${BASE}/check`, { query, signal }),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
}

/** Look-alike pairs for a Party Master admin to merge. */
export function usePartyReview(enabled: boolean) {
  return useQuery({ enabled, queryKey: [...stKeys.parties.all, 'review'], queryFn: ({ signal }) => api<PartyReviewPair[]>(`${BASE}/review`, { signal }) });
}

/** Active marketing/admin/superadmin users, for the "Assigned to" dropdown. */
export function usePartyAssignees() {
  return useQuery({
    queryKey: stKeys.parties.assignees,
    queryFn: ({ signal }) => api<AssigneeOption[]>(`${BASE}/assignees`, { signal }),
    staleTime: 5 * 60_000,
  });
}

function useInvalidateParties() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: stKeys.parties.all });
    // Cities used on parties feed the city dropdown.
    void qc.invalidateQueries({ queryKey: stKeys.geo.cityOptions });
    // CRM profiles show the party's name, city, state, GSTIN and type.
    void qc.invalidateQueries({ queryKey: ['cr'] });
  };
}

/**
 * Create a party. A similar existing name fails with ApiError 'possible_duplicate'.
 * Read it with duplicateOf(err), confirm with the user, then call again with force: true.
 */
export function useCreateParty() {
  const invalidate = useInvalidateParties();
  return useMutation({
    mutationFn: ({ input, force = false }: { input: PartyInput; force?: boolean }) =>
      api<PartyView>(BASE, { method: 'POST', body: input, query: force ? { force: true } : undefined }),
    onSuccess: invalidate,
  });
}

/** Update a party. Send only the changed fields; null clears a field. Renames get the same duplicate check as create. */
export function useUpdateParty() {
  const invalidate = useInvalidateParties();
  return useMutation({
    mutationFn: ({ id, input, force = false }: { id: string; input: Partial<PartyInput>; force?: boolean }) =>
      api<PartyView>(`${BASE}/${id}`, { method: 'PATCH', body: input, query: force ? { force: true } : undefined }),
    onSuccess: invalidate,
  });
}

/** Active / Inactive / Under Review. Needs the Party Master permission. */
export function useSetPartyStatus() {
  const invalidate = useInvalidateParties();
  return useMutation({ mutationFn: ({ id, status, reason }: { id: string; status: Exclude<PartyStatus, 'Merged'>; reason?: string }) => api<PartyView>(`${BASE}/${id}/status`, { method: 'POST', body: { status, reason } }), onSuccess: invalidate });
}

/** Folds party `id` into `intoId` (samples and CRM records move over). Needs the Party Master permission. */
export function useMergeParty() {
  const invalidate = useInvalidateParties();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, intoId, reason }: { id: string; intoId: string; reason: string }) => api<PartyView>(`${BASE}/${id}/merge`, { method: 'POST', body: { intoId, reason } }),
    onSuccess: () => {
      invalidate();
      // Requests and dispatches move to the surviving party.
      void qc.invalidateQueries({ queryKey: ['st'] });
    },
  });
}

/** Delete a party. Fails with ApiError 'in_use' (see inUseOf) while requests or dispatches use it. */
export function useDeleteParty() {
  const invalidate = useInvalidateParties();
  return useMutation({
    mutationFn: (id: string) => api<void>(`${BASE}/${id}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
}

/** Downloads every party matching the filters (paging ignored) as xlsx. Needs the export permission. */
export function exportParties(query: Omit<PartyQuery, 'page' | 'pageSize'> = {}) {
  return downloadFile(`${BASE}/export`, query);
}

/**
 * The matches from a duplicate 409, or null: 'exact' (duplicate_party: pick the existing party, or an admin saves
 * over it with a reason) or 'similar' (possible_duplicate: save again with force).
 */
export function duplicateOf(err: unknown): (DuplicatePartyDetails & { kind: 'exact' | 'similar' }) | null {
  if (isApiError(err, 'duplicate_party')) return { ...(err.details as DuplicatePartyDetails), kind: 'exact' };
  if (isApiError(err, 'possible_duplicate')) return { ...(err.details as DuplicatePartyDetails), kind: 'similar' };
  return null;
}

/** The blocking request/dispatch counts from a 409 'in_use', or null. Shared by every master delete. */
export function inUseOf(err: unknown): InUseDetails | null {
  return isApiError(err, 'in_use') ? (err.details as InUseDetails) : null;
}
