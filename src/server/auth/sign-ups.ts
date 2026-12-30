import 'server-only';
import { randomUUID } from 'node:crypto';
import { and, eq, gt, lte, ne, or, sql } from 'drizzle-orm';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { getDatabase } from '../db/client';
import { accounts, signUps, users } from '../db/schema';
import { spendCode } from './codes';
import { findPasswordHash } from './passwords';
import type { User } from './users';

// A sign-up waits in a table of its own until its email address is confirmed. So every user is
// confirmed, and nobody can take an address or a username for good without reading the mailbox.

export type SignUp = Omit<typeof signUps.$inferSelect, 'expiresAt'>;

const HOURS = 24;

/** Whether somebody else has the username, or a sign-up that isn't over yet. */
export async function isUsernameTaken(username: string, email: string): Promise<boolean> {
  const database = await getDatabase();
  const byUser = database
    .select({ found: sql`1` })
    .from(users)
    .where(and(eq(users.username, username), users.emailVerified));
  const bySignUp = database
    .select({ found: sql`1` })
    .from(signUps)
    .where(and(eq(signUps.username, username), ne(signUps.email, email), gt(signUps.expiresAt, sql`now()`)));
  return (await byUser.unionAll(bySignUp)).length > 0;
}

/**
 * Keeps a sign-up until its code is typed in. It replaces an earlier one for the same address, whose
 * password then never works. Returns false when somebody took the username at the same moment.
 */
export async function storeSignUp(signUp: SignUp): Promise<boolean> {
  const database = await getDatabase();
  await database
    .delete(signUps)
    .where(and(eq(signUps.username, signUp.username), lte(signUps.expiresAt, sql`now()`)));
  const expiresAt = sql`now() + make_interval(hours => ${HOURS})`;
  try {
    await database
      .insert(signUps)
      .values({ ...signUp, expiresAt })
      .onConflictDoUpdate({ target: signUps.email, set: { ...signUp, expiresAt } });
    return true;
  } catch (error) {
    if (isDuplicate(error)) return false;
    throw error;
  }
}

/** By email address or username, in lower case. */
export async function findSignUp(name: string): Promise<SignUp | undefined> {
  const database = await getDatabase();
  const [signUp] = await database
    .select()
    .from(signUps)
    .where(and(or(eq(signUps.email, name), eq(signUps.username, name)), gt(signUps.expiresAt, sql`now()`)));
  return signUp;
}

/**
 * Ends a sign-up with its right code. Without an existing user, the sign-up becomes one. With one, that
 * user is returned unchanged, and what was typed at the sign-up is forgotten. Returns null when the code
 * was used, the sign-up replaced, or the address or username taken meanwhile. The hash is that of the
 * user's password at this moment.
 */
export async function finishSignUp(
  signUp: SignUp,
  code: string,
  userId: string | null,
): Promise<{ readonly user: User; readonly passwordHash: string | null } | null> {
  const { email, username, name, passwordHash } = signUp;
  const database = await getDatabase();
  return database
    .transaction(async (transaction) => {
      if (!(await spendCode(transaction, 'sign-up', email, code))) throw new NotFinished();
      const kept = await transaction
        .delete(signUps)
        // Each hash is different, so this is the very sign-up whose password was checked.
        .where(and(eq(signUps.email, email), eq(signUps.passwordHash, passwordHash)))
        .returning({ email: signUps.email });
      if (kept.length !== 1) throw new NotFinished();

      if (userId) {
        const [existing] = await transaction.select().from(users).where(and(eq(users.id, userId), users.emailVerified));
        if (!existing) throw new NotFinished();
        // A reset deletes the code first, so it is either over by now or waits for this transaction.
        return { user: existing, passwordHash: await findPasswordHash(transaction, existing.id) };
      }

      // Users from before sign-ups were kept apart, who never confirmed.
      await transaction
        .delete(users)
        .where(and(eq(users.emailVerified, false), or(eq(users.email, email), eq(users.username, username))));
      const [user] = await transaction
        .insert(users)
        .values({ id: randomUUID(), email, username, name, emailVerified: true })
        .onConflictDoNothing()
        .returning();
      // Never changes a user that exists by now: the password may be somebody else's.
      if (!user) throw new NotFinished();
      await transaction.insert(accounts).values({
        id: randomUUID(),
        userId: user.id,
        providerId: 'credential',
        accountId: user.id,
        password: passwordHash,
      });
      return { user, passwordHash };
    })
    .catch((error: unknown) => {
      if (error instanceof NotFinished) return null;
      throw error;
    });
}

/** Undoes everything in the transaction. */
class NotFinished extends Error {}

function isDuplicate(error: unknown): boolean {
  const cause = error instanceof DrizzleQueryError ? error.cause : undefined;
  return cause !== undefined && 'code' in cause && cause.code === '23505';
}
