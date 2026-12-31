// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getDatabase, type Database } from '../db/client';
import { sessions, users } from '../db/schema';
import { expectNoSecrets, recordLog } from '../test/log';
import { APP, PASSWORD, cookieOf, get, newUser, post } from '../test/requests';
import { tasks } from '../test/after-answer';
import { getAuth } from './auth';
import { requireUser } from './current-user';

const DAY = 24 * 60 * 60 * 1000;

// A new Postgres and scrambling many passwords take a while on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let database: Database;
let ada: string;
let logged: string[];

beforeAll(async () => {
  vi.stubEnv('VERCEL', '1');
  logged = recordLog();
  database = await getDatabase();
  ada = await newUser('Ada');
});

afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await expectNoSecrets(logged);
});

function request(cookie?: string): Request {
  return new Request(`${APP}/api/anything`, cookie ? { headers: { cookie } } : {});
}

async function findUser(username: string) {
  return (await database.select().from(users).where(eq(users.username, username)))[0];
}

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

  it('asks the database equally often for a wrong password and an unknown email address', async () => {
    const queries = vi.spyOn(PGlite.prototype, 'query');
    const counts: number[] = [];
    for (const email of ['ada@example.com', 'nobody@example.com']) {
      queries.mockClear();
      expect((await post('/sign-in/email', { email, password: 'not the password' })).status).toBe(401);
      counts.push(queries.mock.calls.length);
    }
    queries.mockRestore();
    expect(counts[1]).toBe(counts[0]);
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

describe('a user who never confirmed, from before that was needed', () => {
  it('is not logged in, whatever session or password they have', async () => {
    const cookie = await newUser('veteran');
    await database.update(users).set({ emailVerified: false }).where(eq(users.username, 'veteran'));

    expect(await (await get('/get-session', { cookie })).json()).toBeNull();
    expect(await requireUser(request(cookie))).toBeInstanceOf(Response);
    for (const [path, name] of [['/sign-in/username', { username: 'veteran' }], ['/sign-in/email', { email: 'veteran@example.com' }]] as const) {
      const response = await post(path, { ...name, password: PASSWORD });
      expect(response.status).toBe(403);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await response.json()).toMatchObject({ code: 'EMAIL_NOT_CONFIRMED' });
      expect((await post(path, { ...name, password: 'not the password' })).status).toBe(401);
    }
  });

  it('can sign up again with the same username and address', async () => {
    await newUser('returner');
    const old = await findUser('returner');
    await database.update(users).set({ emailVerified: false }).where(eq(users.username, 'returner'));

    const cookie = await newUser('returner');
    expect(await requireUser(request(cookie))).toMatchObject({ username: 'returner' });
    expect((await findUser('returner'))?.id).not.toBe(old?.id);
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
    ['/sign-up', { username: 'foreign', email: 'foreign@example.com', password: PASSWORD }],
    ['/confirm-email', { email: 'ada@example.com', code: '123456', password: PASSWORD }],
    ['/send-confirmation', { email: 'ada@example.com' }],
    ['/forgot-password', { email: 'ada@example.com' }],
    ['/new-password', { email: 'ada@example.com', code: '123456', password: PASSWORD }],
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
    expect(tasks).toEqual([]);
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
      'POST /confirm-email',
      'POST /forgot-password',
      'POST /new-password',
      'POST /send-confirmation',
      'POST /sign-in/email',
      'POST /sign-in/username',
      'POST /sign-out',
      'POST /sign-up',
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
});
