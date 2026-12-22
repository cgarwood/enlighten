/**
 * Account recovery from the server's own machine, for when no admin can sign in.
 *
 *   node src/cli.ts reset-password <username>   new random password; enables the account
 *   node src/cli.ts create-admin <username>     new admin with a random password
 *   node src/cli.ts list-users
 *
 * Uses the same ENLIGHTEN_DATA and ENLIGHTEN_DB as the server and can run while the server does; the server
 * signs out the changed account's open connections within a minute. In Docker:
 *
 *   docker compose exec enlighten node packages/server/src/cli.ts reset-password admin
 */
import path from 'node:path';
import { AuthError, AuthStore } from './auth/auth-store.ts';
import { newCode } from './auth/secrets.ts';
import { ConfigStore } from './db/config-store.ts';

const [command, username] = process.argv.slice(2);
const usage = 'Usage: cli.ts reset-password <username> | create-admin <username> | list-users';

const config = new ConfigStore({
  path: process.env.ENLIGHTEN_DB ?? path.join(process.env.ENLIGHTEN_DATA ?? 'data', 'enlighten.db'),
  defaultSettings: {
    siteName: process.env.ENLIGHTEN_SITE_NAME ?? 'Example Church',
    roomName: process.env.ENLIGHTEN_ROOM_NAME ?? 'Main Auditorium',
  },
});
const auth = new AuthStore({ db: config.db });

async function run(): Promise<number> {
  switch (command) {
    case 'list-users': {
      for (const user of auth.listUsers()) {
        console.log(`${user.username}\t${user.role}${user.disabled ? '\tdisabled' : ''}`);
      }
      return 0;
    }
    case 'reset-password': {
      const user = username ? auth.findUser(username) : undefined;
      if (!user) {
        console.error(username ? `No user "${username}"` : usage);
        return 1;
      }
      const password = newCode(4);
      await auth.updateUser(user.id, { password, disabled: false });
      console.log(`New password for ${user.username}: ${password}`);
      console.log('Sign in with it, then change it under your account menu.');
      return 0;
    }
    case 'create-admin': {
      if (!username) {
        console.error(usage);
        return 1;
      }
      const password = newCode(4);
      const user = await auth.createUser({ username, role: 'admin', password });
      console.log(`Created admin ${user.username} with password: ${password}`);
      return 0;
    }
    default:
      console.error(usage);
      return 1;
  }
}

try {
  process.exitCode = await run();
} catch (error) {
  console.error(error instanceof AuthError ? error.message : error);
  process.exitCode = 1;
} finally {
  config.close();
}
