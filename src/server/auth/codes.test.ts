// @vitest-environment node
import { createHash } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDatabase, type Database } from '../db/client';
import { codes } from '../db/schema';
import { createCode, spendCode, tryCode, TRIES } from './codes';
import { LIMITS } from './limits';

const EMAIL = 'ada@example.com';

// A new Postgres and scrambling many passwords take a while on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let database: Database;

beforeAll(async () => {
  database = await getDatabase();
});

beforeEach(async () => {
  await database.delete(codes);
});

const isRight = async (code: string) => (await tryCode('sign-up', EMAIL, code)) !== null;

describe('a code', () => {
  it('has 6 digits, works for 10 minutes, and is stored in a form nobody can guess without the secret', async () => {
    const code = await createCode('sign-up', EMAIL);
    expect(code).toMatch(/^\d{6}$/);
    const [row] = await database.select().from(codes);
    const minutes = ((row?.expiresAt.getTime() ?? 0) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9.5);
    expect(minutes).toBeLessThan(10.5);

    for (const text of [code, `${EMAIL}:${code}`, `code:sign-up:${EMAIL}:${code}`]) {
      expect(row?.codeHash).not.toBe(createHash('sha256').update(text).digest('hex'));
    }
    vi.stubEnv('BETTER_AUTH_SECRET', 'another secret with enough characters');
    expect(await isRight(code)).toBe(false);
    vi.unstubAllEnvs();
    expect(await isRight(code)).toBe(true);
  });

  it('works only for its purpose and address', async () => {
    const code = await createCode('sign-up', EMAIL);
    const [mine] = await database.select().from(codes);
    await createCode('reset-password', EMAIL);
    await createCode('sign-up', 'grace@example.com');
    // Even if the others had the same hash.
    await database.update(codes).set({ codeHash: mine?.codeHash ?? '' });
    expect(await tryCode('reset-password', EMAIL, code)).toBeNull();
    expect(await tryCode('sign-up', 'grace@example.com', code)).toBeNull();
    expect(await isRight(code)).toBe(true);
  });

  it('stops working after 5 tries, also when many arrive at once', async () => {
    const code = await createCode('sign-up', EMAIL);
    for (let i = 1; i < TRIES; i++) expect(await isRight('wrong')).toBe(false);
    expect(await isRight(code)).toBe(true);
    expect(await isRight(code)).toBe(false);

    const next = await createCode('sign-up', EMAIL);
    const tries = await Promise.all(Array.from({ length: 20 }, () => isRight(next)));
    expect(tries.filter(Boolean)).toHaveLength(TRIES);
  });

  it('is replaced by a newer one, which has all its tries', async () => {
    const old = await createCode('sign-up', EMAIL);
    for (let i = 0; i < TRIES; i++) await isRight('wrong');
    const code = await createCode('sign-up', EMAIL);
    if (old !== code) expect(await spendCode(database, 'sign-up', EMAIL, old)).toBe(false);
    expect(await isRight(code)).toBe(true);
    expect(await database.$count(codes)).toBe(1);
  });

  it('can be used up once', async () => {
    const code = await createCode('sign-up', EMAIL);
    const spent = await Promise.all([1, 2, 3].map(() => spendCode(database, 'sign-up', EMAIL, code)));
    expect(spent.filter(Boolean)).toHaveLength(1);
  });

  it('can hardly be guessed, however many are asked for', () => {
    const windows = (365 * 24 * 3600) / LIMITS['sign-up-receiver'].seconds;
    const codesInADay = LIMITS['sign-up-receiver'].max + LIMITS['reset-password-receiver'].max;
    expect(LIMITS['reset-password-receiver'].seconds).toBe(LIMITS['sign-up-receiver'].seconds);
    // The numbers in D-013: 50 tries a day, and below 2 % for somebody who goes on for a year.
    expect(codesInADay * TRIES).toBe(50);
    expect((codesInADay * TRIES * windows) / 1_000_000).toBeLessThan(0.02);
  });
});
