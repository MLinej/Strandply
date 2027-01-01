import { useSession } from '@/app/session';
import type { useDocList, useSalesOptions } from '../api';

type State = { isPending: boolean; isError: boolean };
const loading = (q: State) => (q.isError ? 'Couldn’t load the list. Check your connection, then close and open this form again.' : q.isPending ? 'Loading…' : null);

/** What a party picker says when it has nothing to show: a User level person may simply have no parties. */
export function usePartyEmptyText(q: ReturnType<typeof useSalesOptions>): string {
  const ownOnly = useSession().user.viewLevel === 'user';
  const wait = loading(q);
  if (wait) return wait;
  if (q.data?.customers.length) return ownOnly ? 'Nothing matches. You only see parties you added or that are assigned to you.' : 'Nothing matches';
  return ownOnly ? 'No party is assigned to you, so none can be shown. Ask the admin to assign your parties, or to change your view level.' : 'The Party Master has no parties yet';
}

/** The same for the sales order picker of an invoice, which brings the party with it. */
export function orderEmptyText(q: ReturnType<typeof useDocList<'orders'>>): string {
  return loading(q) ?? (q.data?.rows.length ? 'Nothing matches' : 'No open sales orders. Make the sales order first; the party comes from it.');
}
