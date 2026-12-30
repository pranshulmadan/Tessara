import 'server-only';
import { createHmac } from 'node:crypto';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { getDatabase, type Database } from '../db/client';
import { codes, rateLimits, sessions, signUps } from '../db/schema';
import { describeError } from '../log';
import { authSettings } from '../settings';

interface Limit {
  readonly max: number;
  readonly seconds: number;
}

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

/**
 * An hour of one account name overlaps at most two hours of one address, so a single address makes
 * at most 40 of the 50 attempts and can't lock the account's owner out.
 */
export const LIMITS = {
  'login-address': { max: 20, seconds: HOUR },
  'login-name': { max: 50, seconds: HOUR },
  'sign-up-address': { max: 20, seconds: HOUR },

  /**
   * Codes typed in from one client address. Enough for people who share one, and it keeps a single
   * address from using up the tries of many codes: at 5 for each, that is 6 codes an hour.
   */
  'code-client': { max: 30, seconds: HOUR },
  /** Emails asked for by one client address, so nobody can use up a total alone. */
  'email-client': { max: 10, seconds: 6 * HOUR },
  /**
   * Codes for one address, whether it has an account or not. Each code allows 5 tries, so this also
   * limits guessing: to 25 tries out of a million codes in one of these days (D-013).
   */
  'sign-up-receiver': { max: 5, seconds: DAY },
  'reset-password-receiver': { max: 5, seconds: DAY },
  /**
   * For everybody. Any 24 hours touch at most five of these times, so at most 400 emails. Gmail stops
   * at about 500. Two totals, so that many sign-ups can't keep others from resetting a password.
   */
  'sign-up-total': { max: 50, seconds: 6 * HOUR },
  'reset-password-total': { max: 30, seconds: 6 * HOUR },
} as const satisfies Record<string, Limit>;

export type LimitKind = keyof typeof LIMITS;

/**
 * Counts an attempt, also one over the limit. Returns null when it is allowed, otherwise the
 * seconds until the next one is. One statement counts and decides, so attempts at the same moment
 * can't slip through.
 */
export async function countAttempt(kind: LimitKind, who: string): Promise<number | null> {
  const { max, seconds } = LIMITS[kind];
  const database = await getDatabase();
  const isOver = lte(rateLimits.endsAt, sql`now()`);

  const [attempt] = await database
    .insert(rateLimits)
    .values({
      key: limitKey(kind, who),
      count: 1,
      endsAt: sql`now() + make_interval(secs => ${seconds})`,
    })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${isOver} then 1 else ${rateLimits.count} + 1 end`,
        endsAt: sql`case when ${isOver} then excluded.ends_at else ${rateLimits.endsAt} end`,
      },
    })
    .returning({
      count: rateLimits.count,
      wait: sql<number>`ceil(extract(epoch from ${rateLimits.endsAt} - now()))::int`,
    });
  if (!attempt) throw new Error('The attempt was not counted.');

  await cleanUp(database);

  return attempt.count > max ? Math.max(1, attempt.wait) : null;
}

/** Whether `countAttempt` would refuse the next attempt. Counts nothing. */
export async function isUsedUp(kind: LimitKind, who: string): Promise<boolean> {
  const database = await getDatabase();
  const [attempts] = await database
    .select({ count: rateLimits.count })
    .from(rateLimits)
    .where(and(eq(rateLimits.key, limitKey(kind, who)), gt(rateLimits.endsAt, sql`now()`)));
  return (attempts?.count ?? 0) >= LIMITS[kind].max;
}

let lastCleanUp = 0;

/** Deletes limits, sessions, sign-ups and codes that are over, at most once an hour in each server process. */
async function cleanUp(database: Database): Promise<void> {
  if (Date.now() - lastCleanUp < HOUR * 1000) return;
  lastCleanUp = Date.now();
  const deletes = [
    database.delete(rateLimits).where(lte(rateLimits.endsAt, sql`now()`)),
    database.delete(sessions).where(lte(sessions.expiresAt, sql`now()`)),
    database.delete(signUps).where(lte(signUps.expiresAt, sql`now()`)),
    database.delete(codes).where(lte(codes.expiresAt, sql`now()`)),
  ];
  for (const rowsThatAreOver of deletes) {
    try {
      await rowsThatAreOver;
    } catch (error) {
      // The attempt itself was counted. The next clean-up tries again.
      console.error(`[auth] The clean-up failed. ${describeError(error)}`);
    }
  }
}

/**
 * Hashed, because people type passwords into the wrong field, and so that every key has the same
 * length. The secret keeps anyone who sees the table from guessing what was hashed.
 */
export function limitKey(kind: LimitKind, who: string): string {
  return `${kind}:${createHmac('sha256', authSettings().secret).update(who).digest('hex')}`;
}
