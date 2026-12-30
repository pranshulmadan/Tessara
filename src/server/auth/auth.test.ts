// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getDatabase, type Database } from '../db/client';
import { accounts, sessions, users } from '../db/schema';
import { APP, PASSWORD, cookieOf, get, newUser, post, signUp } from '../test/requests';
import { getAuth } from './auth';
import { requireUser } from './current-user';

const DAY = 24 * 60 * 60 * 1000;

// A new Postgres takes a few seconds on a slow machine.
vi.setConfig({ hookTimeout: 30_000 });

let database: Database;
let ada: string;
const logged: string[] = [];

beforeAll(async () => {
  vi.stubEnv('VERCEL', '1');
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
  database = await getDatabase();
  ada = await newUser('Ada');
});

afterAll(async () => {
  // Every test above has written to this log.
  const secrets = [PASSWORD, '@example.com'];
  for (const { password } of await database.select().from(accounts)) secrets.push(password ?? '');
  for (const { token } of await database.select().from(sessions)) secrets.push(token);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  const log = logged.join('\n');
  expect(secrets.length).toBeGreaterThan(4);
  expect(secrets.filter((secret) => log.includes(secret))).toEqual([]);
  // Also none that was never stored: a hash, or the values that Drizzle adds to its errors.
  expect(log).not.toMatch(/[0-9a-f]{32}|params:/);
});

function request(cookie?: string): Request {
  return new Request(`${APP}/api/anything`, cookie ? { headers: { cookie } } : {});
}

async function findUser(username: string) {
  return (await database.select().from(users).where(eq(users.username, username)))[0];
}

describe('sign up', () => {
  it('creates the user, logs in, and answers with only id, username and email', async () => {
    const response = await signUp('Grace_Hopper-1', { email: '  Grace@Example.com ' });
    expect(response.status).toBe(200);
    const user = await findUser('grace_hopper-1');
    expect(await response.json()).toEqual({
      user: { id: user?.id, username: 'Grace_Hopper-1', email: 'grace@example.com' },
    });

    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^tessara\.session_token=.+; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/);
  });

  it('stores a hash instead of the password, and shows it nowhere', async () => {
    const response = await signUp('hashed');
    const text = await response.text();
    const user = await findUser('hashed');
    const [account] = await database.select().from(accounts).where(eq(accounts.userId, user?.id ?? ''));
    const [session] = await database.select().from(sessions).where(eq(sessions.userId, user?.id ?? ''));
    expect(account?.password).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
    expect(text).not.toContain(account?.password);
    expect(text).not.toContain(session?.token);
  });

  it('ignores every other field', async () => {
    const response = await signUp('modest', {
      name: 'Somebody Else',
      image: 'https://evil.example/x.png',
      emailVerified: true,
      displayUsername: 'admin',
      id: 'chosen',
    });
    expect(response.status).toBe(200);
    expect(await findUser('modest')).toMatchObject({ name: 'modest', image: null, emailVerified: false });
  });

  it.each([
    ['username', { username: 'ada', email: 'other@example.com' }, 'USERNAME_IS_ALREADY_TAKEN'],
    ['username in another case', { username: 'ADA', email: 'other@example.com' }, 'USERNAME_IS_ALREADY_TAKEN'],
    ['email', { username: 'other', email: 'ada@example.com' }, 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL'],
    ['email in another case', { username: 'other', email: 'ADA@Example.COM' }, 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL'],
  ])('refuses a taken %s', async (_, fields, code) => {
    const response = await signUp('other', fields);
    expect([400, 422]).toContain(response.status);
    expect(await response.json()).toMatchObject({ code });
    expect(await findUser('other')).toBeUndefined();
  });

  it('creates one user when the same name is sent several times at once', async () => {
    const responses = await Promise.all(['Twin', 'twin', 'TWIN'].map((name) => signUp(name)));
    const statuses = responses.map((response) => response.status).sort();
    expect(statuses[0]).toBe(200);
    expect(statuses.slice(1).every((status) => status >= 400 && status < 500)).toBe(true);
    expect(await database.select().from(users).where(eq(users.username, 'twin'))).toHaveLength(1);
  });

  it.each([
    'ab', 'a'.repeat(31), '1abc', '_abc', 'has space', ' padded', 'dot.dot', 'me@example.com', 'ünicode', '', 'line\n', 'Admin', 'LOGIN', 'api', 5, null,
  ])('refuses the username %j', async (username) => {
    const response = await signUp('x', { username, email: 'name@example.com' });
    expect(response.status).toBe(400);
  });

  it.each(['', 'plain', '@example.com', 'a@b', 'a b@example.com', `${'a'.repeat(250)}@example.com`, 5, null])(
    'refuses the email %j',
    async (email) => {
      const response = await signUp('mailer', { email });
      expect(response.status).toBe(400);
      expect(await findUser('mailer')).toBeUndefined();
    },
  );

  it.each([
    'short7!', 'x'.repeat(129), 'Password-User', 'PASSWORD-user@example.com', '', 5, null,
  ])('refuses the password %j', async (password) => {
    const response = await signUp('password-user', { password });
    expect(response.status).toBe(400);
    expect(await findUser('password-user')).toBeUndefined();
  });

  it.each(['', '{', '[]', '"text"', 'null'])('refuses the body %j', async (body) => {
    const response = await post('/sign-up/email', body);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });
});

describe('log in', () => {
  it.each([
    ['/sign-in/username', { username: 'Ada' }],
    ['/sign-in/username', { username: ' aDA ' }],
    ['/sign-in/email', { email: 'ada@example.com' }],
    ['/sign-in/email', { email: ' ADA@example.com ' }],
  ])('works at %s with %j', async (path, name) => {
    const response = await post(path, { ...name, password: PASSWORD });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: { id: (await findUser('ada'))?.id, username: 'Ada', email: 'ada@example.com' },
    });
    const session = await get('/get-session', { cookie: cookieOf(response) });
    expect(await session.json()).toMatchObject({ user: { username: 'Ada' } });
  });

  it.each([
    ['/sign-in/username', { username: 'ada' }, { username: 'nobody' }],
    ['/sign-in/email', { email: 'ada@example.com' }, { email: 'nobody@example.com' }],
  ])('gives the same answer at %s for a wrong password and an unknown user', async (path, known, unknown) => {
    const answers: { status: number; body: unknown; time: number }[] = [];
    for (const name of [known, unknown, known, unknown, known, unknown]) {
      const start = performance.now();
      const response = await post(path, { ...name, password: 'not the password' });
      const time = performance.now() - start;
      expect(response.headers.getSetCookie()).toEqual([]);
      answers.push({ status: response.status, body: await response.json(), time });
    }
    expect(answers[0]?.status).toBe(401);
    for (const { status, body } of answers) {
      expect({ status, body }).toEqual({ status: 401, body: answers[0]?.body });
    }
    // Without the work of hashing, the answer for an unknown user would take a small part of the time.
    const fastest = (first: number) => Math.min(...answers.filter((_, i) => i % 2 === first).map(({ time }) => time));
    expect(fastest(1)).toBeGreaterThan(fastest(0) / 3);
  });

  it.each([{}, { username: 'ada' }, { username: ['ada'], password: PASSWORD }, { username: 'ada', password: null }])(
    'refuses the incomplete body %j',
    async (body) => {
      expect((await post('/sign-in/username', body)).status).toBe(400);
      expect((await post('/sign-in/email', body)).status).toBe(400);
    },
  );
});

describe('session', () => {
  it('is null without a cookie or with a forged one', async () => {
    const forged = ada.replace(/=.{8}/, '=AAAAAAAA');
    for (const response of [await get('/get-session'), await get('/get-session', { cookie: forged })]) {
      expect(response.status).toBe(200);
      expect(await response.json()).toBeNull();
    }
  });

  it('shows only id, username and email', async () => {
    const response = await get('/get-session', { cookie: ada });
    expect(response.headers.get('cache-control')).toBe('no-store');
    const user = await findUser('ada');
    expect(await response.json()).toEqual({ user: { id: user?.id, username: 'Ada', email: 'ada@example.com' } });
  });

  it('ends on the server when the user logs out, and only that one', async () => {
    const cookie = await newUser('leaver');
    const other = cookieOf(await post('/sign-in/username', { username: 'leaver', password: PASSWORD }));

    const response = await post('/sign-out', undefined, { cookie });
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie()[0]).toMatch(/^tessara\.session_token=;.*Max-Age=0/);

    expect(await (await get('/get-session', { cookie })).json()).toBeNull();
    expect(await requireUser(request(cookie))).toBeInstanceOf(Response);
    expect(await requireUser(request(other))).toMatchObject({ username: 'leaver' });
  });

  it('does not end when another site or a forged cookie asks for it', async () => {
    const cookie = await newUser('stayer');
    expect((await post('/sign-out', undefined, { cookie, origin: 'https://evil.example' })).status).toBe(403);
    await post('/sign-out', undefined, { cookie: `${cookie.slice(0, -8)}AAAAAAA%3D` });
    expect(await requireUser(request(cookie))).toMatchObject({ username: 'stayer' });
  });

  it('ends after its time', async () => {
    const cookie = await newUser('sleeper');
    const user = await findUser('sleeper');
    await database
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.userId, user?.id ?? ''));

    expect(await requireUser(request(cookie))).toBeInstanceOf(Response);
    expect(await (await get('/get-session', { cookie })).json()).toBeNull();
  });

  it('is renewed, with its cookie, when it is used after a day', async () => {
    const cookie = await newUser('regular');
    const mine = eq(sessions.userId, (await findUser('regular'))?.id ?? '');
    const dayOld = new Date(Date.now() + 28.5 * DAY);
    await database.update(sessions).set({ expiresAt: dayOld }).where(mine);

    // This helper can't send a cookie, so it must not renew only the row.
    expect(await requireUser(request(cookie))).toMatchObject({ username: 'regular' });
    expect((await database.select().from(sessions).where(mine))[0]?.expiresAt).toEqual(dayOld);

    const response = await get('/get-session', { cookie });
    expect(cookieOf(response)).toBe(cookie);
    const [renewed] = await database.select().from(sessions).where(mine);
    expect(renewed?.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29.9 * DAY);
  });
});

describe('requireUser', () => {
  it('returns only id, username and email', async () => {
    const user = await findUser('ada');
    expect(await requireUser(request(ada))).toEqual({ id: user?.id, username: 'Ada', email: 'ada@example.com' });
  });

  it('refuses with 401 without a session', async () => {
    for (const cookie of [undefined, 'tessara.session_token=nonsense', ada.slice(0, -4)]) {
      const response = await requireUser(request(cookie));
      expect(response).toBeInstanceOf(Response);
      expect((response as Response).status).toBe(401);
    }
  });
});

describe('requests from another site', () => {
  it.each([
    ['/sign-up/email', { username: 'foreign', email: 'foreign@example.com', password: PASSWORD }],
    ['/sign-in/email', { email: 'ada@example.com', password: PASSWORD }],
    ['/sign-in/username', { username: 'ada', password: PASSWORD }],
    ['/sign-out', undefined],
  ])('are refused at %s', async (path, body) => {
    const origin = 'https://evil.example';
    const responses = [await post(path, body, { origin, cookie: ada })];
    // Without a cookie there is no session to end.
    if (path !== '/sign-out') responses.push(await post(path, body, { origin }));
    for (const response of responses) {
      expect(response.status).toBe(403);
      expect(response.headers.getSetCookie()).toEqual([]);
    }
    expect(await findUser('foreign')).toBeUndefined();
    expect(await requireUser(request(ada))).toMatchObject({ username: 'Ada' });
  });

  it('are refused when the browser hides where they come from', async () => {
    expect((await post('/sign-out', undefined, { origin: null, cookie: ada })).status).toBe(403);
    expect((await post('/sign-out', undefined, { origin: 'null', cookie: ada })).status).toBe(403);
  });
});

describe('endpoints', () => {
  it('are closed, except the ones we use', async () => {
    const auth = await getAuth();
    const open: string[] = [];
    for (const { path } of Object.values(auth.api) as { path?: string }[]) {
      if (!path) continue; // Can only be called from code.
      for (const [method, send] of [['GET', get], ['POST', (at: string) => post(at, {})]] as const) {
        const response = await send(path.replace(/:\w+/g, 'x'));
        if (response.status !== 404) open.push(`${method} ${path}`);
      }
    }
    expect(open.sort()).toEqual([
      'GET /get-session',
      'POST /sign-in/email',
      'POST /sign-in/username',
      'POST /sign-out',
      'POST /sign-up/email',
    ]);
  });

  it('are not found under another spelling', async () => {
    for (const path of ['/get-session/', '//get-session', '/%67et-session', '/ok', '/error', '']) {
      expect((await get(path)).status).toBe(404);
    }
  });
});

describe('a failing database', () => {
  /** Makes every query on a table fail while the callback runs. */
  async function without(table: string, run: () => Promise<void>): Promise<void> {
    await database.execute(sql.raw(`alter table ${table} rename to missing`));
    try {
      await run();
    } finally {
      await database.execute(sql.raw(`alter table missing rename to ${table}`));
    }
  }

  it('answers without details', async () => {
    await without('sessions', async () => {
      const response = await get('/get-session', { cookie: ada });
      expect(response.status).toBe(500);
      expect(await response.text()).not.toMatch(/select|sessions|token/i);
      await expect(requireUser(request(ada))).rejects.toThrow(/^The session could not be read\.$/);
    });
    await without('rate_limits', async () => {
      const response = await post('/sign-in/username', { username: 'ada', password: PASSWORD });
      expect(response.status).toBe(500);
      expect(await response.text()).not.toMatch(/insert|rate_limits/i);
    });
    // The log says what went wrong. That it holds no values is checked at the end of this file.
    expect(logged.join('\n')).toMatch(/Failed query: select .+ \(42P01\)/);
  });

  it('never says that a user is logged out while the session still exists', async () => {
    const cookie = await newUser('stuck');
    await without('sessions', async () => {
      const response = await post('/sign-out', undefined, { cookie });
      expect(response.status).toBe(500);
      // The browser keeps its cookie, so the user can try again.
      expect(response.headers.getSetCookie()).toEqual([]);
    });
    expect(await requireUser(request(cookie))).toMatchObject({ username: 'stuck' });

    expect((await post('/sign-out', undefined, { cookie })).status).toBe(200);
    expect(await requireUser(request(cookie))).toBeInstanceOf(Response);
  });

  it('leaves no half-made user behind', async () => {
    await without('accounts', async () => {
      const response = await signUp('halfway');
      expect(response.status).toBe(500);
      expect(await response.text()).not.toMatch(/insert|accounts/i);
    });
    expect(logged.join('\n')).toMatch(/Failed query: insert into "accounts"/);
    expect(await findUser('halfway')).toBeUndefined();
  });
});
