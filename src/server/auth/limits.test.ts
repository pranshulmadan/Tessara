// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { getDatabase, type Database } from '../db/client';
import { rateLimits, sessions, users } from '../db/schema';
import { PASSWORD, newAddress, newUser, post, signUp } from '../test/requests';
import { LIMITS, countAttempt, limitKey } from './limits';

// A new Postgres and scrambling many passwords take a while on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let database: Database;

beforeAll(async () => {
  vi.stubEnv('VERCEL', '1');
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  database = await getDatabase();
  await newUser('ada');
  await newUser('grace');
  await database.delete(rateLimits);
});

afterEach(async () => {
  await database.delete(rateLimits);
});

function logIn(username: string, address?: string, password = PASSWORD): Promise<Response> {
  return post('/sign-in/username', { username, password }, address ? { address } : {});
}

async function countMany(times: number, kind: keyof typeof LIMITS, who: string): Promise<void> {
  for (let i = 0; i < times; i++) await countAttempt(kind, who);
}

/** Moves the end of a limit into the past. */
async function letTimePass(kind: keyof typeof LIMITS, who: string): Promise<void> {
  const rows = await database
    .update(rateLimits)
    .set({ endsAt: sql`now() - interval '1 second'` })
    .where(eq(rateLimits.key, limitKey(kind, who)))
    .returning();
  expect(rows).toHaveLength(1);
}

async function expectTooMany(response: Response): Promise<void> {
  expect(response.status).toBe(429);
  expect(await response.json()).toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
  const wait = Number(response.headers.get('retry-after'));
  expect(wait).toBeGreaterThan(3590);
  expect(wait).toBeLessThanOrEqual(3600);
}

describe('for one address', () => {
  it('log in stops after too many attempts, with either name, and works again later', async () => {
    const address = newAddress();
    await logIn('ada', address, 'wrong password');
    await post('/sign-in/email', { email: 'ada@example.com', password: 'wrong password' }, { address });
    await countMany(LIMITS['login-address'].max - 2, 'login-address', address);

    await expectTooMany(await logIn('ada', address));
    await expectTooMany(await post('/sign-in/email', { email: 'grace@example.com', password: PASSWORD }, { address }));
    expect((await logIn('ada')).status).toBe(200);

    await letTimePass('login-address', address);
    expect((await logIn('ada', address)).status).toBe(200);
  });

  it('sign up stops after too many attempts, and works again later', async () => {
    const address = newAddress();
    await signUp('first', {}, { address });
    await countMany(LIMITS['sign-up-address'].max - 1, 'sign-up-address', address);

    await expectTooMany(await signUp('second', {}, { address }));
    expect((await signUp('second')).status).toBe(200);

    await letTimePass('sign-up-address', address);
    expect((await signUp('third', {}, { address })).status).toBe(200);
  });

  it('IPv6 addresses of one network count together', async () => {
    await countMany(LIMITS['login-address'].max - 1, 'login-address', '2001:0db8:0001:0002:0000:0000:0000:0000');
    expect((await logIn('ada', '2001:db8:1:2::1')).status).toBe(200);
    await expectTooMany(await logIn('ada', '2001:db8:1:2:ffff::9'));
    expect((await logIn('ada', '2001:db8:1:3::1')).status).toBe(200);
  });

  it('refused attempts do not count against the account', async () => {
    const address = newAddress();
    await countMany(LIMITS['login-address'].max, 'login-address', address);
    await logIn('ada', address);
    const rows = await database.select().from(rateLimits).where(eq(rateLimits.key, limitKey('login-name', 'ada')));
    expect(rows).toEqual([]);
  });

  it('two full hours leave room for the owner of the account', () => {
    expect(LIMITS['login-name'].seconds).toBe(LIMITS['login-address'].seconds);
    expect(2 * LIMITS['login-address'].max).toBeLessThan(LIMITS['login-name'].max);
  });
});

describe('for one account name', () => {
  it('log in stops after too many attempts from many addresses, and works again later', async () => {
    await logIn('ada', undefined, 'wrong password');
    await countMany(LIMITS['login-name'].max - 1, 'login-name', 'ada');

    await expectTooMany(await logIn('ada'));
    await expectTooMany(await logIn(' ADA '));
    expect((await logIn('grace')).status).toBe(200);

    await letTimePass('login-name', 'ada');
    expect((await logIn('ada')).status).toBe(200);
  });

  it('gives the same answer when there is no such user', async () => {
    await countMany(LIMITS['login-name'].max, 'login-name', 'nobody');
    await expectTooMany(await logIn('nobody'));
  });
});

describe('the address', () => {
  it('counts for everybody together when the header is not one address', async () => {
    await countMany(LIMITS['login-address'].max, 'login-address', '127.0.0.1');
    await expectTooMany(await logIn('ada', '1.2.3.4, 5.6.7.8'));
    await expectTooMany(await logIn('ada', 'made up'));
  });

  it('is not read from the header outside Vercel, where a client could forge it', async () => {
    vi.stubEnv('VERCEL', '');
    vi.resetModules();
    const { POST } = await import('../../app/api/auth/[...all]/route');
    await countMany(LIMITS['login-address'].max, 'login-address', '127.0.0.1');
    const response = await POST(
      new Request('http://localhost:5173/api/auth/sign-in/username', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': newAddress() },
        body: JSON.stringify({ username: 'ada', password: PASSWORD }),
      }),
    );
    vi.stubEnv('VERCEL', '1');
    await expectTooMany(response);
  });
});

describe('counting', () => {
  it('lets no extra attempt through when many arrive at once', async () => {
    const { max } = LIMITS['login-address'];
    const waits = await Promise.all(Array.from({ length: max + 10 }, () => countAttempt('login-address', 'crowd')));
    expect(waits.filter((wait) => wait === null)).toHaveLength(max);
  });

  it('does not start the time again with every attempt', async () => {
    const mine = eq(rateLimits.key, limitKey('login-address', 'steady'));
    await countAttempt('login-address', 'steady');
    const [first] = await database.select().from(rateLimits).where(mine);
    await countMany(LIMITS['login-address'].max + 5, 'login-address', 'steady');
    const [last] = await database.select().from(rateLimits).where(mine);
    expect(last?.endsAt).toEqual(first?.endsAt);
  });

  it('is not touched by another site, which could use up the attempts of its visitors', async () => {
    const body = { username: 'new', email: 'ada@example.com', password: PASSWORD, code: '123456' };
    for (const path of ['/sign-up', '/confirm-email', '/send-confirmation', '/forgot-password', '/new-password', '/sign-in/email', '/sign-in/username']) {
      expect((await post(path, body, { origin: 'https://evil.example' })).status).toBe(403);
      // Also before the input is checked.
      expect((await post(path, {}, { origin: 'https://evil.example' })).status).toBe(403);
    }
    expect(await database.select().from(rateLimits)).toEqual([]);
  });

  it('forgets what is over, also sessions, but not with every request', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60 * 1000);
    try {
      await countAttempt('login-address', 'first');
      await letTimePass('login-address', 'first');
      await countAttempt('login-address', 'second');
      expect(await database.select().from(rateLimits)).toHaveLength(2);

      const [ada] = await database.select().from(users).where(eq(users.username, 'ada'));
      await database.insert(sessions).values({ id: 'old', token: 'old', userId: ada?.id ?? '', expiresAt: new Date(0) });
      const before = await database.$count(sessions);
      clock.mockReturnValue(Date.now() + 60 * 60 * 1000);
      await countAttempt('login-address', 'new');
      expect(await database.$count(sessions)).toBe(before - 1);
    } finally {
      clock.mockRestore();
    }
    await database.delete(rateLimits).where(eq(rateLimits.key, limitKey('login-address', 'second')));
    expect((await database.select().from(rateLimits)).map(({ key }) => key)).toEqual([limitKey('login-address', 'new')]);
  });

  // After the test above, because the clock of the clean-up only goes forward.
  it('goes on when the clean-up fails', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60 * 60 * 1000);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await database.execute(sql`alter table sessions rename to missing`);
    try {
      expect(await countAttempt('login-address', 'somebody')).toBeNull();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('The clean-up failed. Failed query: delete from "sessions"'));
    } finally {
      await database.execute(sql`alter table missing rename to sessions`);
      log.mockRestore();
      clock.mockRestore();
    }
  });

  it('deletes old sessions also when old limits can not be deleted', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60 * 60 * 1000);
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await database.execute(sql`create function refuse() returns trigger language plpgsql as 'begin raise exception ''no''; end'`);
    await database.execute(sql`create trigger refuse before delete on rate_limits for each statement execute function refuse()`);
    try {
      const [ada] = await database.select().from(users).where(eq(users.username, 'ada'));
      await database.insert(sessions).values({ id: 'old', token: 'old', userId: ada?.id ?? '', expiresAt: new Date(0) });
      expect(await countAttempt('login-address', 'somebody')).toBeNull();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Failed query: delete from "rate_limits"'));
      expect(await database.select().from(sessions).where(eq(sessions.id, 'old'))).toEqual([]);
    } finally {
      await database.execute(sql`drop function refuse cascade`);
      log.mockRestore();
      clock.mockRestore();
    }
  });

  it('skips a log-in without a name or a password, which tries nothing', async () => {
    for (const body of [{}, { username: 'ada' }, { username: 'ada', password: 5 }, { password: PASSWORD }]) {
      expect((await post('/sign-in/username', body)).status).toBe(400);
    }
    expect(await database.select().from(rateLimits)).toEqual([]);
  });

  it('keeps neither names nor addresses readable', async () => {
    await logIn('ada', '10.1.2.3');
    for (const { key } of await database.select().from(rateLimits)) expect(key).not.toMatch(/ada|10\.1/);
  });

  it('keeps names and addresses in a form that nobody can guess without the secret', () => {
    const plainHash = createHash('sha256').update('10.1.2.3').digest('hex');
    const key = limitKey('login-address', '10.1.2.3');
    expect(key).toMatch(/^login-address:[0-9a-f]{64}$/);
    expect(key).not.toContain(plainHash);
    expect(limitKey('login-address', '10.1.2.3')).toBe(key);

    vi.stubEnv('BETTER_AUTH_SECRET', 'another secret with enough characters');
    expect(limitKey('login-address', '10.1.2.3')).not.toBe(key);
    vi.stubEnv('BETTER_AUTH_SECRET', '');
  });
});
