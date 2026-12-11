// Users: the old site had two lists (ERP `users` and Samples `dispatch_users`), both with plain-text passwords.
// Decided 2026-12-07: real people only (generic shared accounts are skipped), passwords kept but argon2-hashed,
// and old roles with no equivalent (production, stock, erp…) come in as Management, inactive, for the admin to set.
import { hashPassword } from '../auth/password';
import { BUILTIN_ROLES, type Role } from '../domain/access';
import { newId } from '../lib/crypto';
import { listAll, type ImportContext } from './context';
import type { LegacyRow } from './source';
import { email, legacyTime, mobile10, nameKey, text } from './util';

const GENERIC_ACCOUNTS = new Set(['superadmin', 'admin', 'dispatch', 'marketing', 'mgmt', 'security', 'vendor']);

/** "ashok jain" → "ashok.jain"; keeps letters, digits, dot, dash and underscore (the new login rules). */
export function cleanUsername(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, '.')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.|\.$/g, '');
}

export async function importUsers(ctx: ImportContext, hash: (pw: string) => Promise<string> = hashPassword) {
  const r = ctx.report.for('users');
  for (const u of await listAll((q) => ctx.tx.users.list(q))) {
    ctx.userIds.set(nameKey(u.name), u.id);
    ctx.userIds.set(nameKey(u.username), u.id);
  }

  const legacy: (LegacyRow & { list: string })[] = [
    ...ctx.src.rows('users').map((u) => ({ ...u, list: 'ERP' })),
    ...ctx.src.rows('dispatch_users').map((u) => ({ ...u, list: 'Samples' })),
  ];
  const seen = new Set<string>();
  for (const u of legacy) {
    const rawName = text(u.username) ?? '';
    const ref = `${u.list} user "${rawName}"`;
    if (GENERIC_ACCOUNTS.has(rawName.toLowerCase())) {
      r.skipped.push({ ref, reason: 'generic shared account' });
      continue;
    }
    const username = cleanUsername(rawName);
    if (username.length < 3) {
      r.skipped.push({ ref, reason: 'username too short after cleaning' });
      continue;
    }
    if (seen.has(username.toLowerCase())) {
      r.skipped.push({ ref, reason: 'same username already imported from the other list' });
      continue;
    }
    seen.add(username.toLowerCase());

    const existing = await ctx.tx.users.getByUsername(username);
    const name = text(u.name, 100) ?? username;
    if (existing) {
      r.matched++;
      ctx.userIds.set(nameKey(name), existing.id);
      continue;
    }

    const legacyRole = (text(u.role) ?? '').toLowerCase();
    const known = (BUILTIN_ROLES as readonly string[]).includes(legacyRole);
    const role: Role = known ? (legacyRole as Role) : 'management';
    const active = known && (text(u.status) ?? 'Active').toLowerCase() !== 'inactive';
    const password = typeof u.password === 'string' && u.password.length > 0 ? u.password : null;
    const at = legacyTime(u.created_at) ?? ctx.now;
    const user = await ctx.tx.users.create({
      id: newId(),
      username,
      name,
      email: email(u.email),
      phone: mobile10(u.phone),
      department: text(u.dept, 100),
      role,
      status: active ? 'Active' : 'Inactive',
      passwordHash: password ? await hash(password) : null,
      createdBy: null,
      createdAt: at,
      updatedAt: at,
    });
    r.imported++;
    if (username !== rawName) r.notes.push(`"${rawName}" signs in as "${username}"`);
    if (!known) r.notes.push(`${username}: old role "${legacyRole}" → Management, inactive until an admin sets the role`);
    if (!password) r.notes.push(`${username}: no password in the old data; set one in Admin → Users`);
    ctx.userIds.set(nameKey(name), user.id);
    ctx.userIds.set(nameKey(username), user.id);
    ctx.userIds.set(nameKey(rawName), user.id);
  }
}
