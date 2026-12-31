// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword } from 'better-auth/crypto';
import { accounts, users } from './db/schema';
import { authSettings } from './settings';
import { finishTasks } from './test/after-answer';

// A new Postgres takes a few seconds on a slow machine.
vi.setConfig({ testTimeout: 30_000 });

const URL_WITH_PASSWORD = 'postgres://tessara:hunter2-secret@127.0.0.1:1/tessara';
const SECRET = 'a secret for this test with enough characters';

const shared = globalThis as { tessaraDatabase?: unknown };
let log: string[];

/** Loads the route again, as a new production server would. */
async function send(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  origin = 'https://tessara.example',
): Promise<Response> {
  vi.resetModules();
  const route = await import('../app/api/auth/[...all]/route');
  return route[method](
    new Request(`${origin}/api/auth${path}`, {
      method,
      headers: { 'content-type': 'application/json', origin },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

beforeEach(() => {
  delete shared.tessaraDatabase;
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('DATABASE_URL', URL_WITH_PASSWORD);
  vi.stubEnv('BETTER_AUTH_SECRET', SECRET);
  vi.stubEnv('BETTER_AUTH_URL', 'https://tessara.example');
  log = [];
  for (const level of ['warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      log.push(args.map(String).join(' '));
    });
  }
});

afterEach(() => {
  delete shared.tessaraDatabase;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('in production', () => {
  it.each([
    ['DATABASE_URL', '', 'DATABASE_URL is not set.'],
    ['BETTER_AUTH_SECRET', '', 'BETTER_AUTH_SECRET is not set.'],
    ['BETTER_AUTH_SECRET', 'short-value', 'BETTER_AUTH_SECRET needs at least 32 characters.'],
    ['BETTER_AUTH_URL', '', 'BETTER_AUTH_URL is not set.'],
    ...['tessara.example', 'http://tessara.example', 'https://tessara.example/app', ' https://tessara.example'].map(
      (url) => ['BETTER_AUTH_URL', url, 'BETTER_AUTH_URL is not an address such as https://tessara.example.'],
    ),
  ])('with %s=%j, the first request fails and the log says why', async (name, value, message) => {
    vi.stubEnv(name, value);
    const response = await send('GET', '/get-session');
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ code: 'SERVER_ERROR', message: 'Something went wrong.' });
    expect(log).toEqual([`[auth] SettingError: ${message}`]);
  });

  it.each([
    ['https://tessara.example', ''],
    ['https://tessara.example/', ''],
    ['https://tessara.example', '1'],
    ['http://localhost:4173', ''],
  ])('accepts the address %j with VERCEL=%j', (url, vercel) => {
    vi.stubEnv('BETTER_AUTH_URL', url);
    vi.stubEnv('VERCEL', vercel);
    expect(authSettings()).toEqual({ secret: SECRET, url, trustedOrigins: [] });
  });

  it('refuses localhost on Vercel, where it is a forgotten setting', () => {
    vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:4173');
    vi.stubEnv('VERCEL', '1');
    expect(authSettings).toThrow('BETTER_AUTH_URL is not an address such as https://tessara.example.');
  });

  it('a database that does not answer shows no connection string', async () => {
    const response = await send('POST', '/sign-in/username', { username: 'ada', password: 'some password' });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toMatch(/hunter2|127\.0\.0\.1/);
    expect(log.join('\n')).toContain('ECONNREFUSED');
    expect(log.join('\n')).not.toMatch(/hunter2|127\.0\.0\.1/);
  });

  it('a connection string that makes no sense is not shown either', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://tessara:hunter2-secret@:not a port/x');
    const response = await send('POST', '/sign-in/username', { username: 'ada', password: 'some password' });
    expect(response.status).toBe(500);
    expect(log.length).toBeGreaterThan(0);
    expect(log.join('\n')).not.toContain('hunter2');
  });

  it('the session cookie is Secure, and only the own address is trusted', async () => {
    await useLocalDatabase();
    const ada = { username: 'ada', email: 'ada@example.com' };
    const hash = await hashPassword('a long enough password');
    const database = await (await import('./db/client')).getDatabase();
    await database.insert(users).values({ id: '1', name: 'Ada', emailVerified: true, ...ada });
    await database.insert(accounts).values({ id: '1', userId: '1', accountId: '1', providerId: 'credential', password: hash });

    const body = { username: 'ada', password: 'a long enough password' };
    const response = await send('POST', '/sign-in/username', body);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()[0]).toMatch(
      /^__Secure-tessara\.session_token=.+; HttpOnly; Secure; SameSite=Lax$/,
    );

    vi.stubEnv('BETTER_AUTH_URL', 'https://other.example');
    expect((await send('POST', '/sign-in/username', body)).status).toBe(403);

    // The log doesn't say which of the two has an account.
    vi.stubEnv('BETTER_AUTH_URL', 'https://tessara.example');
    log.length = 0;
    await send('POST', '/sign-in/username', { ...body, password: 'a wrong password' });
    await send('POST', '/sign-in/username', { ...body, username: 'nobody' });
    expect(log.filter((line) => line.includes('refused'))).toEqual(Array(2).fill('[auth] A log-in was refused.'));
    expect(log.join('\n')).not.toMatch(/not found|Invalid password/);

    // `pnpm start` on a developer's computer.
    vi.stubEnv('BETTER_AUTH_URL', 'http://localhost:4173');
    const local = await send('POST', '/sign-in/username', body, 'http://localhost:4173');
    expect(local.headers.getSetCookie()[0]).toMatch(/^tessara\.session_token=.+; HttpOnly; SameSite=Lax$/);
  });

  it('a sign-up works without a mail account, and the log says what is missing but no code or address', async () => {
    await useLocalDatabase();
    const body = { username: 'ada', email: 'ada@example.com', password: 'a long enough password' };
    const response = await send('POST', '/sign-up', body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    log.length = 0;
    await finishTasks();
    expect(log).toEqual(['[mail] An email was not sent. GMAIL_USER and GMAIL_APP_PASSWORD are not set.']);
  });
});

/** The local database stands in for the real one. */
async function useLocalDatabase(): Promise<void> {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('DATABASE_URL', '');
  vi.resetModules();
  await (await import('./db/client')).getDatabase();
  vi.stubEnv('NODE_ENV', 'production');
}
