import type { Role } from '../../domain/access';
import type { Repos, User } from '../../repos';
import { personKey } from '../../repos/scoped';

/** Roles a party or a sample request can be assigned to, whatever their view level. */
export const ASSIGNEE_ROLES: Role[] = ['marketing', 'admin', 'superadmin'];

/** Someone who only sees their own (or their team's) records can always be given some. */
export const canBeAssigned = (u: User) => u.status === 'Active' && (ASSIGNEE_ROLES.includes(u.role) || u.viewLevel !== 'organisation');

/**
 * Names for a salesperson picker: the module's own list, plus every user who sees only their own or their team's
 * records. Those records are found by this name, so it must be offered exactly as it is on the user.
 */
export async function salespeople(repos: Repos, listed: string[]): Promise<string[]> {
  const users = (await repos.users.listActive()).filter((u) => u.role !== 'superadmin' && u.viewLevel !== 'organisation');
  const out = new Map(listed.filter((n) => n.trim()).map((n) => [personKey(n), n]));
  for (const u of users) if (!out.has(personKey(u.name))) out.set(personKey(u.name), u.name);
  return [...out.values()].sort((a, b) => a.localeCompare(b));
}
