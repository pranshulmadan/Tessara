// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it, vi } from 'vitest';
import { describeError } from '../log';
import { getDatabase } from './client';
import { openLocalDatabase } from './local';
import { users } from './schema';

const migrationsFolder = join(process.cwd(), 'src/server/db/migrations');

// A new Postgres takes a few seconds on a slow machine.
vi.setConfig({ testTimeout: 30_000 });

describe('getDatabase', () => {
  it('opens one database, also after hot reload runs the module again', async () => {
    const first = getDatabase();
    vi.resetModules();
    const reloaded = await import('./client');
    expect(reloaded.getDatabase).not.toBe(getDatabase);
    expect(reloaded.getDatabase()).toBe(first);
    await first;
  });
});

describe('openLocalDatabase', () => {
  it('closes the database again when the migrations fail', async () => {
    const close = vi.spyOn(PGlite.prototype, 'close');
    const folder = vi.spyOn(process, 'cwd').mockReturnValue(join(tmpdir(), 'tessara-without-migrations'));
    try {
      await expect(openLocalDatabase('memory')).rejects.toThrow(/_journal\.json/);
      expect(close.mock.contexts.map((client) => (client as PGlite).closed)).toContain(true);
    } finally {
      folder.mockRestore();
      close.mockRestore();
    }
  });
});

describe('migrations', () => {
  it('run on an empty folder, and again later without changing anything', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tessara-'));
    try {
      const rows: unknown[] = [];
      for (let start = 0; start < 2; start++) {
        const client = new PGlite(join(folder, 'database'));
        await migrate(drizzle({ client }), { migrationsFolder });
        if (start === 0) {
          await client.query(`insert into users (id, username, name, email) values ('1', 'ada', 'Ada', 'ada@example.com')`);
        }
        rows.push([
          (await client.query('select * from drizzle.__drizzle_migrations')).rows,
          (await client.query('select * from users')).rows,
        ]);
        await client.close();
      }
      expect(rows[1]).toEqual(rows[0]);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe('the users table', () => {
  it.each([
    ['the same username', { username: 'ada' }, '23505'],
    ['the same email', { email: 'ada@example.com' }, '23505'],
    ['a username that is not lower case', { username: 'ADA' }, '23514'],
    ['an email that is not lower case', { email: 'ADA@example.com' }, '23514'],
  ])('refuses %s, and the error is logged without its values', async (_, change, code) => {
    const database = await getDatabase();
    const ada = { id: '1', username: 'ada', name: 'Ada', email: 'ada@example.com' };
    await database.insert(users).values(ada).onConflictDoNothing();

    const other = { id: '2', username: 'grace', name: 'Grace', email: 'grace@example.com', ...change };
    const error: unknown = await database.insert(users).values(other).catch((reason: unknown) => reason);
    expect(String(error)).toContain('example.com');
    expect(describeError(error)).toMatch(new RegExp(`^Failed query: insert into .+ \\(${code}\\)$`));
    expect(describeError(error)).not.toMatch(/example\.com|Grace/);
  });
});
