// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDatabase, type Database } from '../db/client';
import { accounts, codes, rateLimits, sessions, users } from '../db/schema';
import { outbox } from '../mail/local';
import { finishTasks, tasks } from '../test/after-answer';
import { setCode } from '../test/codes';
import { expectNoSecrets, recordLog } from '../test/log';
import { PASSWORD, codeFor, confirm, cookieOf, get, newUser, post, signUp } from '../test/requests';

const NEW_PASSWORD = 'another long password';

// A new Postgres and scrambling many passwords take a while on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let database: Database;
let logged: string[];

beforeAll(async () => {
  vi.stubEnv('VERCEL', '1');
  logged = recordLog();
  database = await getDatabase();
});

beforeEach(() => {
  outbox.length = 0;
});

afterEach(async () => {
  tasks.length = 0;
  await database.delete(rateLimits);
});

afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await expectNoSecrets(logged);
  expect(logged.join('\n')).not.toContain(NEW_PASSWORD);
});

const logIn = (username: string, password: string) => post('/sign-in/username', { username, password });
const sessionOf = async (cookie: string) => (await (await get('/get-session', { cookie })).json()) as unknown;

async function askForReset(name: string): Promise<void> {
  outbox.length = 0;
  expect((await post('/forgot-password', { email: `${name}@example.com` })).status).toBe(200);
  await finishTasks();
}

/** Asks for a reset and returns the code in the email. */
async function askForCode(name: string): Promise<string> {
  await askForReset(name);
  return codeFor(name);
}

function reset(name: string, code: string, password: unknown = NEW_PASSWORD): Promise<Response> {
  return post('/new-password', { email: `${name}@example.com`, code, password });
}

/** Stands in for a reset that ends just before a session is stored. The hash is of no password. */
async function whilePasswordChanges(logIn: () => Promise<Response>): Promise<Response> {
  await database.execute(sql`create function reset() returns trigger language plpgsql as
    'begin
       update accounts set password = ''00:00'', updated_at = now()
       where user_id = new.user_id and provider_id = ''credential'';
       return new;
     end'`);
  await database.execute(sql`create trigger reset before insert on sessions for each row execute function reset()`);
  try {
    return await logIn();
  } finally {
    await database.execute(sql`drop function reset cascade`);
  }
}

async function expectError(response: Response, status: number, code: string): Promise<void> {
  expect(await response.json()).toMatchObject({ code });
  expect(response.status).toBe(status);
}

describe('ask for a password reset', () => {
  it('writes to a user after the answer, and to nobody else', async () => {
    await newUser('known');
    await signUp('waiting');
    await finishTasks();
    outbox.length = 0;
    for (const name of ['KNOWN', 'waiting', 'unknown']) {
      const response = await post('/forgot-password', { email: ` ${name}@example.com` });
      expect(await response.json()).toEqual({ success: true });
    }
    expect(outbox).toEqual([]);
    await finishTasks();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: 'known@example.com', subject: 'Your code to set a new password for Tessara' });
  });

  it.each([{}, { email: 5 }, { email: '' }, { email: 'plain' }])('refuses the body %j', async (body) => {
    expect((await post('/forgot-password', body)).status).toBe(400);
    expect(tasks).toEqual([]);
  });
});

describe('set a new password', () => {
  it('ends every session, code and the old password, and does not log in', async () => {
    const cookie = await newUser('owner');
    const second = cookieOf(await logIn('owner', PASSWORD));
    const bystander = await newUser('bystander');
    await signUp('intruder', { email: 'owner@example.com' });
    await finishTasks();
    const logInCode = codeFor('owner');

    const response = await reset('owner', await askForCode('owner'));
    expect(await response.json()).toEqual({ success: true });
    expect(response.headers.getSetCookie()).toEqual([]);

    expect(await sessionOf(cookie)).toBeNull();
    expect(await sessionOf(second)).toBeNull();
    expect(await sessionOf(bystander)).not.toBeNull();
    await expectError(await confirm('owner', { code: logInCode }), 400, 'INVALID_CODE');
    expect((await logIn('owner', PASSWORD)).status).toBe(401);
    expect((await logIn('owner', NEW_PASSWORD)).status).toBe(200);
  });

  it('works once, also when it is sent twice at once', async () => {
    await newUser('hasty');
    const code = await askForCode('hasty');
    const passwords = ['first new password', 'second new password'];
    const responses = await Promise.all(passwords.map((password) => reset('hasty', code, password)));
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 400]);
    const logins = await Promise.all(passwords.map((password) => logIn('hasty', password)));
    expect(logins.map(({ status }) => status)).toEqual(responses.map(({ status }) => (status === 200 ? 200 : 401)));
    await expectError(await reset('hasty', code), 400, 'INVALID_CODE');
  });

  it('refuses an old code, one for another address and one that logs in', async () => {
    await newUser('locked');
    await newUser('other');
    await askForReset('other');
    await askForReset('locked');
    await signUp('visitor', { email: 'locked@example.com' });
    await finishTasks();
    await setCode('reset-password', 'locked@example.com', '111111');
    await setCode('reset-password', 'other@example.com', '222222');
    await setCode('sign-up', 'locked@example.com', '333333');
    for (const code of ['222222', '333333']) await expectError(await reset('locked', code), 400, 'INVALID_CODE');
    await expectError(await confirm('locked', { code: '111111' }), 400, 'INVALID_CODE');
    await database.update(codes).set({ expiresAt: sql`now()` });
    await expectError(await reset('locked', '111111'), 400, 'INVALID_CODE');
    expect((await logIn('locked', PASSWORD)).status).toBe(200);
  });

  it('is impossible before the address is confirmed, even with the code', async () => {
    await signUp('unconfirmed');
    await finishTasks();
    await askForReset('unconfirmed');
    expect(outbox).toEqual([]);
    await setCode('reset-password', 'unconfirmed@example.com', '123456');
    await expectError(await reset('unconfirmed', '123456'), 400, 'INVALID_CODE');
    expect((await logIn('unconfirmed', NEW_PASSWORD)).status).toBe(401);
  });

  it('follows the rules of a sign-up, and a refused password does not use up the code', async () => {
    const cookie = await newUser('Password-Owner');
    const code = await askForCode('password-owner');
    for (const [password, problem] of [
      ['short7!', 'PASSWORD_TOO_SHORT'],
      ['x'.repeat(129), 'PASSWORD_TOO_LONG'],
      ['Password-owner@example.com', 'PASSWORD_TOO_EASY'],
      ['password-OWNER', 'PASSWORD_TOO_EASY'],
      [null, 'MISSING_FIELD'],
      [12345678, 'MISSING_FIELD'],
    ] as const) {
      await expectError(await reset('password-owner', code, password), 400, problem);
      await expectError(await signUp('password-owner', { password }), 400, problem);
    }
    expect(await sessionOf(cookie)).not.toBeNull();
    expect((await reset('password-owner', code)).status).toBe(200);
  });

  it('changes nothing when a part of it fails', async () => {
    const cookie = await newUser('halfway');
    const code = await askForCode('halfway');
    await database.execute(sql`create function refuse() returns trigger language plpgsql as 'begin raise exception ''no''; end'`);
    await database.execute(sql`create trigger refuse before delete on sessions for each statement execute function refuse()`);
    try {
      await expectError(await reset('halfway', code), 500, 'SERVER_ERROR');
    } finally {
      await database.execute(sql`drop function refuse cascade`);
    }
    expect(await sessionOf(cookie)).not.toBeNull();
    expect((await logIn('halfway', PASSWORD)).status).toBe(200);
    expect((await reset('halfway', code)).status).toBe(200);
  });

  it('also ends a log-in with a code that has no session yet', async () => {
    await newUser('visited');
    await signUp('visiting', { email: 'visited@example.com' });
    await finishTasks();
    const [user] = await database.select().from(users).where(eq(users.username, 'visited'));
    await database.delete(sessions).where(eq(sessions.userId, user?.id ?? ''));
    const response = await whilePasswordChanges(() => confirm('visited'));
    expect(response.headers.getSetCookie()).toEqual([]);
    await expectError(response, 401, 'PASSWORD_CHANGED');
    expect(await database.$count(sessions, eq(sessions.userId, user?.id ?? ''))).toBe(0);
  });

  it('is what such a log-in is told, also when a sign-up with the old password waits', async () => {
    await newUser('patient');
    await signUp('waiter', { email: 'patient@example.com' });
    const response = await whilePasswordChanges(() =>
      post('/sign-in/email', { email: 'patient@example.com', password: PASSWORD }),
    );
    await expectError(response, 401, 'PASSWORD_CHANGED');
  });

  it('also ends a log-in that has checked the old password but has no session yet', async () => {
    await newUser('racer');
    const [user] = await database.select().from(users).where(eq(users.username, 'racer'));
    // Another way to log in, which has no password. Stored first, so the database finds it first.
    const other = { id: 'other', userId: user?.id ?? '', providerId: 'elsewhere', accountId: 'racer' };
    const own = await database.delete(accounts).where(eq(accounts.userId, other.userId)).returning();
    await database.insert(accounts).values(other);
    await database.insert(accounts).values(own);
    await database.delete(sessions).where(eq(sessions.userId, user?.id ?? ''));
    const response = await whilePasswordChanges(() => logIn('racer', PASSWORD));
    expect(response.headers.getSetCookie()).toEqual([]);
    await expectError(response, 401, 'PASSWORD_CHANGED');
    expect(await database.$count(sessions, eq(sessions.userId, user?.id ?? ''))).toBe(0);
  });
});
