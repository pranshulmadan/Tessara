import 'server-only';
import { createHmac, randomInt } from 'node:crypto';
import { and, eq, gt, lte, sql, type SQL } from 'drizzle-orm';
import { getDatabase, type Database } from '../db/client';
import { codes } from '../db/schema';
import { authSettings } from '../settings';

/** What a code is for. It works for nothing else. */
export type Purpose = 'sign-up' | 'reset-password';

export const TRIES = 5;
const MINUTES = 10;

/**
 * Makes a new code of 6 digits. It replaces the older one for the same purpose and address. With a
 * user, the code of a sign-up logs in to that account. Without one, it can only create an account.
 */
export function createCode(purpose: Purpose, email: string, userId: string | null = null): Promise<string> {
  return storeCode(purpose, email, userId);
}

/**
 * When no code can be sent. One that still works stays, because it may be in somebody's mailbox.
 * Otherwise the address gets one that nobody knows, so that a wrong try takes the same work as ever.
 */
export async function keepCode(purpose: Purpose, email: string): Promise<void> {
  await storeCode(purpose, email, null, lte(codes.expiresAt, sql`now()`));
}

async function storeCode(
  purpose: Purpose,
  email: string,
  userId: string | null,
  mayReplace: SQL = sql`true`,
): Promise<string> {
  const code = String(randomInt(1_000_000)).padStart(6, '0');
  const row = {
    userId,
    codeHash: hashCode(purpose, email, code),
    triesLeft: TRIES,
    expiresAt: sql`now() + make_interval(mins => ${MINUTES})`,
  };
  const database = await getDatabase();
  await database
    .insert(codes)
    .values({ purpose, email, ...row })
    .onConflictDoUpdate({ target: [codes.purpose, codes.email], set: row, setWhere: mayReplace });
  return code;
}

/**
 * Returns what the code belongs to, or null when it is wrong. Uses up one of its tries, also when it
 * is right. One statement counts and reads, so many tries at the same moment can't slip through.
 */
export async function tryCode(
  purpose: Purpose,
  email: string,
  code: string,
): Promise<{ readonly userId: string | null } | null> {
  const database = await getDatabase();
  const [row] = await database
    .update(codes)
    .set({ triesLeft: sql`${codes.triesLeft} - 1` })
    .where(and(isCurrent(purpose, email), gt(codes.triesLeft, 0)))
    .returning({ codeHash: codes.codeHash, userId: codes.userId });
  return row?.codeHash === hashCode(purpose, email, code) ? { userId: row.userId } : null;
}

/** Uses up a code that `tryCode` found right. Of two requests at once, only one gets true. */
export async function spendCode(database: Database, purpose: Purpose, email: string, code: string): Promise<boolean> {
  const spent = await database
    .delete(codes)
    .where(and(isCurrent(purpose, email), eq(codes.codeHash, hashCode(purpose, email, code))))
    .returning({ email: codes.email });
  return spent.length === 1;
}

function isCurrent(purpose: Purpose, email: string) {
  return and(eq(codes.purpose, purpose), eq(codes.email, email), gt(codes.expiresAt, sql`now()`));
}

/** With the secret: there are so few codes that a plain hash could be guessed at once. */
function hashCode(purpose: Purpose, email: string, code: string): string {
  return createHmac('sha256', authSettings().secret).update(`code:${purpose}:${email}:${code}`).digest('hex');
}
