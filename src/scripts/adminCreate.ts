import { randomUUID } from 'node:crypto';
import readline from 'node:readline/promises';
import { hashPassword } from '../auth/native/password';
import { closePostgresPool } from '../db/pool';
import { createRepositories } from '../repositories/repositoryFactory';

async function main() {
  const email = normalizeEmail(process.argv[2] ?? process.env.ADMIN_CREATE_EMAIL);
  const password = process.env.ADMIN_CREATE_PASSWORD ?? (await promptPassword('Admin password: '));

  if (password.length < 8) {
    throw new Error('Admin password must be at least 8 characters.');
  }

  const repositories = createRepositories();
  const existing = await repositories.users.findByEmail(email);

  if (existing && existing.role !== 'ADMIN' && existing.role !== 'SUPER_ADMIN') {
    throw new Error(`A non-admin account already exists for ${email}.`);
  }

  const user = existing ?? await repositories.users.create({
    userId: `user_admin_${randomUUID()}`,
    email,
    role: 'SUPER_ADMIN',
  });

  await repositories.authCredentials.upsert(await hashPassword(user.userId, password));

  console.log(`Admin account ready: ${user.email}`);
  console.log('Credentials are stored in users and auth_credentials; the password itself is not stored.');
}

function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error('Usage: npm run admin:create -- admin@college.edu');
  }

  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Admin email must be a valid email address.');
  }
  return email;
}

async function promptPassword(prompt: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stdin.setRawMode) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(prompt);
    } finally {
      rl.close();
    }
  }

  return new Promise((resolve, reject) => {
    let value = '';
    const stdin = process.stdin;

    const cleanup = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
    };

    const onData = (chunk: Buffer | string) => {
      const text = chunk.toString('utf8');

      for (const char of text) {
        if (char === '\u0003') {
          cleanup();
          reject(new Error('Admin creation cancelled.'));
          return;
        }

        if (char === '\r' || char === '\n') {
          cleanup();
          process.stdout.write('\n');
          resolve(value);
          return;
        }

        if (char === '\u0008' || char === '\u007f') {
          value = value.slice(0, -1);
          continue;
        }

        value += char;
      }
    };

    process.stdout.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : 'Admin account creation failed.');
    process.exitCode = 1;
  })
  .finally(() => {
    void closePostgresPool();
  });
