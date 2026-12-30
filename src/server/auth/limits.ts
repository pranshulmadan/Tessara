import 'server-only';
import { createHmac } from 'node:crypto';
import { lte, sql } from 'drizzle-orm';
import { getDatabase, type Database } from '../db/client';
import { rateLimits, sessions } from '../db/schema';
import { describeError } from '../log';
import { authSettings } from '../settings';

interface Limit {
  readonly max: number;
  readonly seconds: number;
}

const HOUR = 60 * 60;

/**
 * An hour of one account name overlaps at most two hours of one address, so a single address makes
 * at most 40 of the 50 attempts and can't lock the account's owner out.
 */
export const LIMITS = {
  'login-address': { max: 20, seconds: HOUR },
  'login-name': { max: 50, seconds: HOUR },
  'sign-up-address': { max: 20, seconds: HOUR },
} as const satisfies Record<string, Limit>;

/**
 * Counts an attempt, also one over the limit. Returns null when it is allowed, otherwise the
 * seconds until the next one is. One statement counts and decides, so attempts at the same moment
 * can't slip through.
 */
export async function countAttempt(kind: keyof typeof LIMITS, who: string): Promise<number | null> {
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

let lastCleanUp = 0;

/** Deletes limits and sessions that are over, at most once an hour in each server process. */
async function cleanUp(database: Database): Promise<void> {
  if (Date.now() - lastCleanUp < HOUR * 1000) return;
  lastCleanUp = Date.now();
  const deletes = [
    database.delete(rateLimits).where(lte(rateLimits.endsAt, sql`now()`)),
    database.delete(sessions).where(lte(sessions.expiresAt, sql`now()`)),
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
export function limitKey(kind: keyof typeof LIMITS, who: string): string {
  return `${kind}:${createHmac('sha256', authSettings().secret).update(who).digest('hex')}`;
}
