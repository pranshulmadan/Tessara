// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDatabase, type Database } from '../db/client';
import { codes, rateLimits, signUps } from '../db/schema';
import { outbox } from '../mail/local';
import { finishTasks, tasks } from '../test/after-answer';
import { expectNoSecrets, recordLog } from '../test/log';
import { codeFor, confirm, newAddress, newUser, post, signUp } from '../test/requests';
import { countAttempt, LIMITS, limitKey, type LimitKind } from './limits';

// A new Postgres and scrambling many passwords take a while on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let database: Database;
let logged: string[];

beforeAll(async () => {
  vi.stubEnv('VERCEL', '1');
  logged = recordLog();
  database = await getDatabase();
  await newUser('ada');
});

beforeEach(async () => {
  tasks.length = 0;
  outbox.length = 0;
  await database.delete(rateLimits);
});

afterEach(async () => {
  await database.delete(signUps);
});

afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await signUp('last');
  await expectNoSecrets(logged);
});

async function useUp(kind: LimitKind, who: string): Promise<void> {
  for (let i = 0; i < LIMITS[kind].max; i++) await countAttempt(kind, who);
}

async function expectTooMany(response: Response, hours = 5): Promise<void> {
  expect(response.status).toBe(429);
  expect(await response.json()).toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
  expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(hours * 3600);
}

describe('limits for emails', () => {
  it('stop one client address, for every email address alike', async () => {
    const address = newAddress();
    await useUp('email-client', address);
    for (const email of ['ada@example.com', 'nobody@example.com']) {
      await expectTooMany(await post('/forgot-password', { email }, { address }));
      await expectTooMany(await post('/send-confirmation', { email }, { address }));
      await expectTooMany(await signUp('somebody', { email }, { address }));
    }
    expect(tasks).toEqual([]);
    expect(await database.$count(signUps)).toBe(0);
  });

  it('count every request for an email', async () => {
    const address = newAddress();
    await signUp('counted', {}, { address });
    await post('/forgot-password', { email: 'nobody@example.com' }, { address });
    await post('/send-confirmation', { email: 'nobody@example.com' }, { address });
    const [row] = await database.select().from(rateLimits).where(eq(rateLimits.key, limitKey('email-client', address)));
    expect(row?.count).toBe(3);
  });

  it('stop codes for one email address, apart for each purpose', async () => {
    const email = 'ada@example.com';
    expect((await signUp('flooder', { email })).status).toBe(200);
    for (let i = 1; i < LIMITS['sign-up-receiver'].max; i++) {
      expect((await post('/send-confirmation', { email })).status).toBe(200);
    }
    await expectTooMany(await post('/send-confirmation', { email }));
    await expectTooMany(await signUp('flooder', { email }));

    for (let i = 0; i < LIMITS['reset-password-receiver'].max; i++) {
      expect((await post('/forgot-password', { email })).status).toBe(200);
    }
    await expectTooMany(await post('/forgot-password', { email }));
    await finishTasks();
    expect(outbox).toHaveLength(LIMITS['sign-up-receiver'].max + LIMITS['reset-password-receiver'].max);
  });

  it('for everybody together stop the email but not the answer, and say so in the log', async () => {
    await useUp('sign-up-total', 'everybody');
    expect((await signUp('later')).status).toBe(200);
    await finishTasks();
    expect(outbox).toEqual([]);
    expect(logged.at(-1)).toBe('[mail] An email was not sent, because the limit sign-up-total is reached.');

    // Many sign-ups don't keep others from resetting a password.
    await post('/forgot-password', { email: 'ada@example.com' });
    await finishTasks();
    expect(outbox).toHaveLength(1);

    await useUp('reset-password-total', 'everybody');
    expect((await post('/forgot-password', { email: 'ada@example.com' })).status).toBe(200);
    await finishTasks();
    expect(outbox).toHaveLength(1);
  });

  it('for everybody together leave the code that somebody already has', async () => {
    await signUp('ready');
    await post('/forgot-password', { email: 'ada@example.com' });
    await finishTasks();
    const code = codeFor('ada');
    await useUp('sign-up-total', 'everybody');
    await useUp('reset-password-total', 'everybody');

    await post('/send-confirmation', { email: 'ready@example.com' });
    await post('/forgot-password', { email: 'ada@example.com' });
    await finishTasks();
    expect((await confirm('ready')).status).toBe(200);
    const input = { email: 'ada@example.com', code, password: 'another long password' };
    expect((await post('/new-password', input)).status).toBe(200);
  });

  it('for everybody together change the codes of every address alike', async () => {
    const rowOf = async (email: string) =>
      (await database.select().from(codes).where(eq(codes.email, email)))[0];
    const emails = ['nobody@example.com', 'ada@example.com'];
    const ask = async () => {
      for (const email of emails) await post('/forgot-password', { email });
      await finishTasks();
      return Promise.all(emails.map(rowOf));
    };

    await database.delete(codes);
    await useUp('reset-password-total', 'everybody');
    // Without a code, a wrong try would take less work.
    const first = await ask();
    expect(first.map((row) => row?.triesLeft)).toEqual([5, 5]);
    expect(await ask()).toEqual(first);

    await database.update(codes).set({ expiresAt: sql`now()` });
    const second = await ask();
    expect(second.map((row, i) => row?.codeHash === first[i]?.codeHash)).toEqual([false, false]);

    await database.update(rateLimits).set({ endsAt: sql`now()` });
    const third = await ask();
    expect(third.map((row, i) => row?.codeHash === second[i]?.codeHash)).toEqual([false, false]);
  });

  it('count for everybody only what is sent', async () => {
    await post('/forgot-password', { email: 'nobody@example.com' });
    await post('/send-confirmation', { email: 'nobody@example.com' });
    await finishTasks();
    const keys = (await database.select().from(rateLimits)).map(({ key }) => key);
    expect(keys.length).toBeGreaterThan(0);
    expect(keys.filter((key) => key.includes('total'))).toEqual([]);
  });

  it('keep all emails of any 24 hours below what Gmail allows', () => {
    const totals = [LIMITS['sign-up-total'], LIMITS['reset-password-total']];
    const most = totals.map(({ max, seconds }) => max * (Math.ceil((24 * 3600) / seconds) + 1));
    expect(most.reduce((sum, count) => sum + count)).toBeLessThanOrEqual(400);
  });

  it('leave something for others when one client address uses up its own', () => {
    for (const total of [LIMITS['sign-up-total'], LIMITS['reset-password-total']]) {
      expect(total.seconds).toBe(LIMITS['email-client'].seconds);
      expect(2 * LIMITS['email-client'].max).toBeLessThan(total.max);
    }
  });
});

describe('the limit for typing in codes', () => {
  it('stops one client address before a code is tried, for every email address alike', async () => {
    await signUp('typist');
    await finishTasks();
    const address = newAddress();
    const password = 'another long password';
    await post('/confirm-email', { email: 'typist@example.com', code: '000000', password }, { address });
    await post('/new-password', { email: 'nobody@example.com', code: '000000', password }, { address });
    for (let i = 2; i < LIMITS['code-client'].max; i++) await countAttempt('code-client', address);

    const before = await database.select().from(codes).orderBy(codes.email, codes.purpose);
    for (const email of ['typist@example.com', 'ada@example.com', 'nobody@example.com']) {
      const input = { email, code: codeFor('typist'), password };
      await expectTooMany(await post('/confirm-email', input, { address }), 0.9);
      await expectTooMany(await post('/new-password', input, { address }), 0.9);
    }
    expect(await database.select().from(codes).orderBy(codes.email, codes.purpose)).toEqual(before);
    expect((await confirm('typist')).status).toBe(200);
  });
});
