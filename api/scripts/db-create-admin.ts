// npm run db:create-admin: creates a Super Admin in the database DATABASE_URL points at, so the first person can
// sign in (a new database has no users). You type the password; it is hashed here and never shown or stored.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { hashPassword, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../src/auth/password';
import { newId } from '../src/lib/crypto';
import { createPgDataLayer } from '../src/repos/pg';
import { UniqueViolationError } from '../src/repos';
import { connect, describeUrl } from './db-env';

/** Reads a line without echoing it (the password). */
function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    stdout.write(prompt);
    let value = '';
    stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode?.(false);
          stdin.pause();
          stdin.off('data', onData);
          stdout.write('\n');
          return resolve(value);
        }
        if (c === '\u0003') process.exit(130); // Ctrl+C
        value = c === '\u007f' || c === '\b' ? value.slice(0, -1) : value + c;
      }
    };
    stdin.on('data', onData);
  });
}

const { sql, url } = connect();
try {
  const { repos } = createPgDataLayer(sql);
  console.log(`Create a Super Admin in ${describeUrl(url)}`);
  const rl = createInterface({ input: stdin, output: stdout });
  const username = (await rl.question('Username: ')).trim();
  const name = (await rl.question('Full name: ')).trim();
  rl.close();
  if (!username || !name) throw new Error('Username and full name are both required.');
  const password = await askHidden(`Password (${PASSWORD_MIN_LENGTH}+ characters): `);
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) throw new Error(`The password must be ${PASSWORD_MIN_LENGTH}–${PASSWORD_MAX_LENGTH} characters.`);
  if ((await askHidden('Password again: ')) !== password) throw new Error('The two passwords are different.');
  const at = new Date().toISOString();
  await repos.users.create({
    id: newId(),
    username,
    name,
    email: null,
    phone: null,
    department: null,
    role: 'superadmin',
    status: 'Active',
    passwordHash: await hashPassword(password),
    createdBy: null,
    createdAt: at,
    updatedAt: at,
  });
  console.log(`Created Super Admin "${username}". Sign in with it, then add the other users from Admin → Users.`);
} catch (err) {
  console.error(err instanceof UniqueViolationError ? 'That username is already taken.' : `Could not create the admin: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
