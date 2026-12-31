// @vitest-environment node
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDatabase, type Database } from '../db/client';
import { accounts, codes, rateLimits, sessions, signUps, users } from '../db/schema';
import { outbox, testMailer } from '../mail/local';
import { finishTasks, tasks } from '../test/after-answer';
import { setCode } from '../test/codes';
import { expectNoSecrets, recordLog } from '../test/log';
import { PASSWORD, codeFor, confirm, cookieOf, get, newUser, post, signUp } from '../test/requests';
import { countAttempt } from './limits';

const OTHER_PASSWORD = 'chosen by somebody else';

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
});

const findUser = async (username: string) =>
  (await database.select().from(users).where(eq(users.username, username)))[0];
const findSignUp = async (username: string) =>
  (await database.select().from(signUps).where(eq(signUps.username, username)))[0];
const logIn = (username: string, password = PASSWORD) => post('/sign-in/username', { username, password });
const sessionOf = async (cookie: string) => (await (await get('/get-session', { cookie })).json()) as unknown;

/** Signs up and lets the email go out. */
async function begin(username: string, more: Record<string, unknown> = {}): Promise<void> {
  expect((await signUp(username, more)).status).toBe(200);
  await finishTasks();
}

async function expectError(response: Response, status: number, code: string): Promise<void> {
  expect(response.headers.getSetCookie()).toEqual([]);
  expect(await response.json()).toMatchObject({ code });
  expect(response.status).toBe(status);
}

/** The SQL that runs during the callback, and how many rows each statement returns. */
async function watchQueries(run: () => Promise<unknown>): Promise<unknown[]> {
  const queries = vi.spyOn(PGlite.prototype, 'query');
  try {
    await run();
    const seen = [];
    for (const [i, [statement]] of queries.mock.calls.entries()) {
      const { rows } = (await queries.mock.results[i]?.value) as { rows: unknown[] };
      seen.push([statement, rows.length]);
    }
    return seen;
  } finally {
    queries.mockRestore();
  }
}

describe('sign up', () => {
  it('creates no user and no session, only sends a code after the answer', async () => {
    const response = await signUp('Grace_Hopper-1', { email: '  Grace@Example.com ' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(outbox).toEqual([]);

    await finishTasks();
    expect(outbox.map(({ to }) => to)).toEqual(['grace@example.com']);
    expect(outbox[0]?.text).toContain('Hi Grace_Hopper-1,');
    expect(await findUser('grace_hopper-1')).toBeUndefined();
    expect(await database.$count(sessions)).toBe(0);
  });

  it('ignores every other field', async () => {
    await begin('modest', { name: 'Somebody Else', emailVerified: true, id: 'chosen', passwordHash: 'x' });
    expect((await confirm('modest')).status).toBe(200);
    expect(await findUser('modest')).toMatchObject({ name: 'modest', image: null });
    expect((await findUser('modest'))?.id).not.toBe('chosen');
  });

  it.each([
    'ab', 'a'.repeat(31), '1abc', '_abc', 'has space', ' padded', 'dot.dot', 'me@example.com', 'ünicode', '', 'line\n', 'Admin', 'LOGIN', 'api', 5, null,
  ])('refuses the username %j', async (username) => {
    expect((await signUp('x', { username, email: 'name@example.com' })).status).toBe(400);
  });

  it.each([
    '', 'plain', '@example.com', 'a@b', 'a b@example.com', 'a,b@example.com', '"a"@example.com', 'a@b@example.com', 'a..b@example.com', `${'a'.repeat(250)}@example.com`, 5, null,
  ])('refuses the email %j', async (email) => {
    expect((await signUp('mailer', { email })).status).toBe(400);
    expect(await findSignUp('mailer')).toBeUndefined();
  });

  it.each(['short7!', 'x'.repeat(129), 'Password-User', 'PASSWORD-user@example.com', '', 5, null])(
    'refuses the password %j',
    async (password) => {
      expect((await signUp('password-user', { password })).status).toBe(400);
      expect(await findSignUp('password-user')).toBeUndefined();
    },
  );

  it.each(['', '{', '[]', '"text"', 'null'])('refuses the body %j', async (body) => {
    for (const path of ['/sign-up', '/confirm-email', '/send-confirmation', '/forgot-password', '/new-password']) {
      const response = await post(path, body);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    }
    expect(tasks).toEqual([]);
  });

  it('says when the username belongs to a user or to another sign-up', async () => {
    await newUser('owner');
    await begin('waiting');
    for (const username of ['owner', 'OWNER', 'waiting', 'Waiting']) {
      await expectError(await signUp(username, { email: 'new@example.com' }), 400, 'USERNAME_IS_ALREADY_TAKEN');
    }
    expect(tasks).toEqual([]);
  });

  it('gives a username to one person when it is sent several times at once', async () => {
    const emails = ['one@example.com', 'two@example.com', 'three@example.com'];
    const responses = await Promise.all(emails.map((email) => signUp('Twin', { email })));
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 400, 400]);
    expect(await database.$count(signUps, eq(signUps.username, 'twin'))).toBe(1);
  });

  it('releases a username after a day without a confirmation', async () => {
    await begin('squatted', { email: 'squatter@example.com' });
    const hours = (((await findSignUp('squatted'))?.expiresAt.getTime() ?? 0) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThan(24.1);
    await expectError(await signUp('squatted'), 400, 'USERNAME_IS_ALREADY_TAKEN');

    await database.update(signUps).set({ expiresAt: sql`now()` }).where(eq(signUps.username, 'squatted'));
    await expectError(await confirm('squatter'), 400, 'INVALID_CODE');
    await expectError(await logIn('squatted'), 401, 'INVALID_USERNAME_OR_PASSWORD');
    await begin('squatted');
    expect((await confirm('squatted')).status).toBe(200);
  });

  it('works when the email can not be sent, and the person can ask again', async () => {
    const send = vi.spyOn(testMailer, 'send').mockRejectedValueOnce(
      Object.assign(new Error('550 No such user <unlucky@example.com>'), { code: 'EENVELOPE', responseCode: 550 }),
    );
    await begin('unlucky');
    send.mockRestore();
    expect(logged.at(-1)).toBe('[mail] An email was not sent. Error (EENVELOPE 550)');
    expect((await post('/send-confirmation', { email: 'unlucky@example.com' })).status).toBe(200);
    await finishTasks();
    expect((await confirm('unlucky')).status).toBe(200);
  });

  it('does not wait for a slow mail server', async () => {
    const send = vi.spyOn(testMailer, 'send').mockReturnValue(new Promise(() => undefined));
    try {
      expect((await signUp('patient')).status).toBe(200);
      expect(send).not.toHaveBeenCalled();
      void finishTasks();
      await vi.waitFor(() => {
        expect(send).toHaveBeenCalledOnce();
      });
      expect((await signUp('patient-too')).status).toBe(200);
    } finally {
      send.mockRestore();
    }
  });
});

describe('confirm', () => {
  it('creates the user, logs in, and answers with only what the user may see', async () => {
    await begin('Ada');
    const code = ` ${codeFor('ada').slice(0, 3)} ${codeFor('ada').slice(3)} `;
    const response = await confirm('ada', { email: ' ADA@example.com', code });
    expect(response.status).toBe(200);
    const user = await findUser('ada');
    expect(await response.json()).toEqual({
      user: { id: user?.id, username: 'Ada', email: 'ada@example.com' },
      isNewAccount: true,
    });
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^tessara\.session_token=.+; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/);
    expect(await sessionOf(cookieOf(response))).toMatchObject({ user: { username: 'Ada' } });

    expect((await logIn('ada')).status).toBe(200);
    const [account] = await database.select().from(accounts).where(eq(accounts.userId, user?.id ?? ''));
    expect(account?.password).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
    expect(await findSignUp('ada')).toBeUndefined();
  });

  it('works once, also when it is sent several times at once', async () => {
    await begin('hasty');
    const responses = await Promise.all([1, 2, 3].map(() => confirm('hasty')));
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 400, 400]);
    await expectError(await confirm('hasty'), 400, 'INVALID_CODE');
    expect(await database.$count(users, eq(users.username, 'hasty'))).toBe(1);
  });

  it('refuses a wrong code, an old one, and one for another address or purpose', async () => {
    await newUser('member');
    await begin('careful');
    await begin('neighbour');
    await post('/forgot-password', { email: 'member@example.com' });
    await finishTasks();
    await setCode('sign-up', 'careful@example.com', '111111');
    await setCode('sign-up', 'neighbour@example.com', '222222');
    for (const code of ['333333', '222222', '', '1111111']) {
      await expectError(await confirm('careful', { code }), 400, 'INVALID_CODE');
    }
    await expectError(await confirm('member'), 400, 'INVALID_CODE');
    await database.update(codes).set({ triesLeft: 5, expiresAt: sql`now()` });
    await expectError(await confirm('careful', { code: '111111' }), 400, 'INVALID_CODE');
    expect(await findUser('careful')).toBeUndefined();
  });

  it('refuses what can not be a code or a password without asking the database', async () => {
    await begin('strict');
    const queries = await watchQueries(async () => {
      for (const code of ['', '12345', '1234567', 'abcdef', '12345a', '１２３４５６']) {
        const input = { email: 'strict@example.com', code, password: PASSWORD };
        await expectError(await post('/confirm-email', input), 400, 'INVALID_CODE');
        await expectError(await post('/new-password', input), 400, 'INVALID_CODE');
      }
      await expectError(await confirm('strict', { password: 'x'.repeat(129) }), 400, 'PASSWORD_TOO_LONG');
      await expectError(await confirm('strict', { password: 'short7!' }), 400, 'PASSWORD_TOO_SHORT');
    });
    expect(queries).toEqual([]);
    expect((await confirm('strict')).status).toBe(200);
  });

  it('leaves everything as it was when a part of it fails', async () => {
    await begin('halfway');
    await database.execute(sql`alter table accounts rename to missing`);
    try {
      await expectError(await confirm('halfway'), 500, 'SERVER_ERROR');
    } finally {
      await database.execute(sql`alter table missing rename to accounts`);
    }
    expect(await findUser('halfway')).toBeUndefined();
    expect((await confirm('halfway')).status).toBe(200);
  });
});

describe('an email address that has an account', () => {
  it('gets a code that logs in to that account, which stays as it was', async () => {
    const cookie = await newUser('Resident');
    const user = await findUser('resident');
    const account = await database.select().from(accounts).where(eq(accounts.userId, user?.id ?? ''));
    outbox.length = 0;

    await begin('newcomer', { email: 'resident@example.com', password: OTHER_PASSWORD });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: 'resident@example.com', subject: 'Your code to log in to Tessara' });
    expect(outbox[0]?.text).toContain('already has a Tessara account, with the username Resident');
    expect(outbox[0]?.text).not.toContain('newcomer');

    const response = await confirm('resident', { password: OTHER_PASSWORD });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: { id: user?.id, username: 'Resident', email: 'resident@example.com' },
      isNewAccount: false,
    });
    expect(cookieOf(response)).not.toBe(cookie);
    expect(await sessionOf(cookieOf(response))).toMatchObject({ user: { username: 'Resident' } });
    expect(await sessionOf(cookie)).toMatchObject({ user: { username: 'Resident' } });

    // What was typed at the sign-up is gone.
    expect(await findUser('resident')).toEqual(user);
    expect(await database.select().from(accounts).where(eq(accounts.userId, user?.id ?? ''))).toEqual(account);
    expect(await findSignUp('newcomer')).toBeUndefined();
    for (const name of ['resident', 'newcomer']) expect((await logIn(name, OTHER_PASSWORD)).status).toBe(401);
    expect((await logIn('resident')).status).toBe(200);
    await expectError(await confirm('resident', { password: OTHER_PASSWORD }), 400, 'INVALID_CODE');
  });

  it('is known to nobody else: every answer, query and limit is the same as for other addresses', async () => {
    await newUser('confirmed');
    await begin('unconfirmed', { password: PASSWORD });
    await database.delete(rateLimits);
    const seen = [];
    for (const name of ['confirmed', 'unconfirmed', 'nobody']) {
      const email = `${name}@example.com`;
      const input = { email, code: '000000', password: OTHER_PASSWORD };
      const answers: unknown[] = [];
      const record = async (send: () => Promise<Response>, detail?: 'count only') => {
        const queries = await watchQueries(async () => {
          const response = await send();
          const body = (await response.text()).replace(email, 'ADDRESS');
          answers.push([response.status, [...response.headers].filter(([header]) => header !== 'retry-after'), body]);
        });
        // For a user, Better Auth looks for the account. For nobody, we look for a user again instead.
        answers.push(detail ? queries.length : queries, tasks.length);
        await finishTasks();
      };
      // The username of somebody else, then a free one, which is reserved from then on.
      await record(() => signUp('confirmed', input));
      await signUp(`guess-${name}`, input);
      await finishTasks();
      await record(() => signUp(`guess-${name}`, { email: 'third@example.com' }));
      await record(() => logIn(`guess-${name}`, OTHER_PASSWORD));
      await record(() => post('/sign-in/email', input), 'count only');
      await record(() => post('/confirm-email', input));
      await record(() => post('/send-confirmation', input));
      await record(() => post('/forgot-password', input));
      await record(() => post('/new-password', input));
      for (let i = 0; i < 4; i++) await record(() => signUp(`guess-${name}`, input));
      seen.push(answers);
    }
    expect(seen[0]).toEqual(seen[2]);
    expect(seen[1]).toEqual(seen[2]);
    const statuses = seen[0]?.filter(Array.isArray).map(([status]) => status as unknown).filter(Number.isInteger);
    expect(statuses).toEqual([400, 400, 403, 403, 400, 200, 200, 400, 200, 200, 200, 429]);
  });

  it('needs the password of the sign-up too, like every code of a sign-up', async () => {
    await newUser('protected');
    await begin('visitor', { email: 'protected@example.com', password: OTHER_PASSWORD });
    await expectError(await confirm('protected'), 400, 'WRONG_PASSWORD');
  });

  it('says that the own username is taken, too', async () => {
    await newUser('myself');
    await expectError(await signUp('myself'), 400, 'USERNAME_IS_ALREADY_TAKEN');
  });
});

describe('an account that appears after the code was made', () => {
  it('is not changed by that code, which was for a new account', async () => {
    await begin('late', { email: 'shared@example.com', password: OTHER_PASSWORD });
    const [mail] = outbox;
    // Stands in for another sign-up with this address, confirmed at the same moment.
    const user = { id: 'first', username: 'first', name: 'first', email: 'shared@example.com', emailVerified: true };
    await database.insert(users).values(user);
    const before = await findUser('first');

    const code = /^\d{6}$/m.exec(mail?.text ?? '')?.[0];
    await expectError(await confirm('shared', { code, password: OTHER_PASSWORD }), 400, 'INVALID_CODE');
    expect(await findUser('first')).toEqual(before);
    expect(await findUser('late')).toBeUndefined();
    expect(await database.$count(accounts, eq(accounts.userId, 'first'))).toBe(0);

    // A new code logs in to the account that exists by now.
    await post('/send-confirmation', { email: 'shared@example.com' });
    await finishTasks();
    const response = await confirm('shared', { password: OTHER_PASSWORD });
    expect(await response.json()).toMatchObject({ user: { username: 'first' }, isNewAccount: false });
    expect(await database.$count(accounts, eq(accounts.userId, 'first'))).toBe(0);
  });

  it('is the only one when two sign-ups with one address are confirmed at once', async () => {
    await begin('left', { email: 'both@example.com' });
    await begin('right', { email: 'both@example.com' });
    const responses = await Promise.all([confirm('both'), confirm('both')]);
    expect(responses.map(({ status }) => status).sort()).toEqual([200, 400]);
    expect(await findUser('left')).toBeUndefined();
    expect(await findUser('right')).toBeDefined();
  });

  it('can not be reached with a code for it once it is gone', async () => {
    await newUser('leaver');
    await begin('stays', { email: 'leaver@example.com' });
    await database.delete(users).where(eq(users.username, 'leaver'));
    await expectError(await confirm('leaver'), 400, 'INVALID_CODE');
    expect(await findUser('stays')).toBeUndefined();
  });
});

describe('two sign-ups with one address', () => {
  const email = 'victim@example.com';

  afterEach(async () => {
    await database.delete(users).where(eq(users.email, email));
    await database.delete(signUps);
  });

  it('keep only the newer one, and the older password never works', async () => {
    await begin('attacker', { email, password: OTHER_PASSWORD });
    await setCode('sign-up', email, '111111');
    await begin('victim');
    await setCode('sign-up', email, '222222');
    await expectError(await confirm('victim', { code: '111111', password: OTHER_PASSWORD }), 400, 'INVALID_CODE');
    expect((await confirm('victim', { code: '222222' })).status).toBe(200);
    expect(await findUser('victim')).toBeDefined();
    expect(await findUser('attacker')).toBeUndefined();
    for (const name of ['attacker', 'victim']) expect((await logIn(name, OTHER_PASSWORD)).status).toBe(401);
    // The name of the replaced sign-up is free again.
    expect((await signUp('attacker', { email: 'free@example.com' })).status).toBe(200);
  });

  it('never confirm the one of a stranger, whose code arrives last', async () => {
    await begin('victim');
    await begin('attacker', { email, password: OTHER_PASSWORD });
    // The newest email shows a name that the victim doesn't know.
    expect(outbox.at(-1)?.text).toContain('Hi attacker,');
    await expectError(await confirm('victim'), 400, 'WRONG_PASSWORD');
    expect(await findUser('attacker')).toBeUndefined();

    await begin('victim');
    expect((await confirm('victim')).status).toBe(200);
    expect((await logIn('attacker', OTHER_PASSWORD)).status).toBe(401);
  });

  it('are safe when their emails are sent in the other order', async () => {
    await signUp('victim');
    const [first] = tasks.splice(0);
    await begin('attacker', { email, password: OTHER_PASSWORD });
    await first?.();
    expect(outbox.at(-1)?.text).toContain('Hi attacker,');
    await expectError(await confirm('victim'), 400, 'WRONG_PASSWORD');
  });

  it('are safe when one replaces the other while its code is checked', async () => {
    await begin('victim');
    // Stands in for a sign-up that is stored just after the password was checked.
    await database.execute(sql`create function replace_it() returns trigger language plpgsql as
      'begin update sign_ups set username = ''attacker'', password_hash = ''00:00''; return old; end'`);
    await database.execute(sql`create trigger replace_it before delete on codes for each row execute function replace_it()`);
    try {
      await expectError(await confirm('victim'), 400, 'INVALID_CODE');
    } finally {
      await database.execute(sql`drop function replace_it cascade`);
    }
    expect(await findUser('attacker')).toBeUndefined();
    expect(await findUser('victim')).toBeUndefined();
  });
});

describe('log in before the address is confirmed', () => {
  it('says so only with the right password, with either name, and starts no session', async () => {
    await begin('Early');
    const before = await database.$count(sessions);
    const names = [
      ['/sign-in/username', { username: ' EARLY ' }, { username: 'nobody' }],
      ['/sign-in/email', { email: 'Early@example.com' }, { email: 'nobody@example.com' }],
    ] as const;
    for (const [path, name, unknown] of names) {
      const response = await post(path, { ...name, password: PASSWORD });
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        code: 'EMAIL_NOT_CONFIRMED',
        message: 'Type in the code from the email first. If none arrives, sign up again.',
        email: 'early@example.com',
      });

      const wrong = await post(path, { ...name, password: OTHER_PASSWORD });
      const nobody = await post(path, { ...unknown, password: OTHER_PASSWORD });
      expect(wrong.status).toBe(401);
      expect(nobody.status).toBe(401);
      expect(await wrong.json()).toEqual(await nobody.json());
    }
    // Asking for a new code is up to the person.
    expect(tasks).toEqual([]);
    expect(await database.$count(sessions)).toBe(before);
  });

  it('takes the same time for a wrong password whether or not there is a sign-up', async () => {
    await begin('timed');
    const times: number[] = [];
    for (const username of ['timed', 'nobody', 'timed', 'nobody', 'timed', 'nobody']) {
      const start = performance.now();
      expect((await logIn(username, OTHER_PASSWORD)).status).toBe(401);
      times.push(performance.now() - start);
    }
    const fastest = (first: number) => Math.min(...times.filter((_, i) => i % 2 === first));
    // Two hashes take nearly all of the time. With one less, the time would be about half.
    expect(fastest(1)).toBeGreaterThan(fastest(0) * 0.7);
  });
});

describe('send the code again', () => {
  it('replaces the older code', async () => {
    await begin('again');
    await setCode('sign-up', 'again@example.com', '111111');
    const response = await post('/send-confirmation', { email: ' Again@example.com' });
    expect(await response.json()).toEqual({ success: true });
    expect(outbox).toHaveLength(1);
    await finishTasks();
    expect(outbox).toHaveLength(2);
    expect(codeFor('again')).not.toBe('111111');
    await expectError(await confirm('again', { code: '111111' }), 400, 'INVALID_CODE');
    expect((await confirm('again')).status).toBe(200);
  });

  it('sends nothing when nobody waits for one', async () => {
    await newUser('settled');
    outbox.length = 0;
    for (const name of ['settled', 'stranger']) {
      expect((await post('/send-confirmation', { email: `${name}@example.com` })).status).toBe(200);
    }
    await finishTasks();
    expect(outbox).toEqual([]);
  });
});

it('sign-ups and codes are deleted once they are over', async () => {
  await begin('forgotten');
  await database.update(signUps).set({ expiresAt: sql`now()` }).where(eq(signUps.username, 'forgotten'));
  await database.update(codes).set({ expiresAt: sql`now()` }).where(eq(codes.email, 'forgotten@example.com'));
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60 * 1000 + 1);
  await countAttempt('login-address', 'anybody');
  clock.mockRestore();
  expect(await findSignUp('forgotten')).toBeUndefined();
  expect(await database.$count(codes, eq(codes.email, 'forgotten@example.com'))).toBe(0);
});

it('GET changes nothing', async () => {
  await begin('scanned');
  const query = `?email=scanned@example.com&code=${codeFor('scanned')}&password=${encodeURIComponent(PASSWORD)}`;
  for (const path of ['sign-up', 'confirm-email', 'send-confirmation', 'forgot-password', 'new-password']) {
    expect((await get(`/${path}${query}`)).status).toBe(404);
  }
  expect(tasks).toEqual([]);
  expect((await confirm('scanned')).status).toBe(200);
});
