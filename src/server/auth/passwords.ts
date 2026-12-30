import 'server-only';
import { APIError } from 'better-auth/api';
import { and, eq, gt, sql } from 'drizzle-orm';
import { getDatabase, type Database } from '../db/client';
import { accounts, codes, sessions, users } from '../db/schema';
import { spendCode } from './codes';
import type { Context } from './guards';

interface SessionOfUser {
  readonly id: string;
  readonly userId: string;
}

/**
 * Sets a new password and ends every session and code of the user. Returns false when the code was
 * used meanwhile.
 */
export async function resetPassword(
  user: { readonly id: string; readonly email: string },
  code: string,
  passwordHash: string,
): Promise<boolean> {
  const database = await getDatabase();
  return database.transaction(async (transaction) => {
    if (!(await spendCode(transaction, 'reset-password', user.email, code))) return false;
    // Before the user is locked, because a new code waits for the user too.
    await transaction.delete(codes).where(eq(codes.email, user.email));
    // A new session has to wait for this lock, so none can appear while the others are deleted.
    await transaction.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for('update');

    const changed = await transaction
      .update(accounts)
      .set({ password: passwordHash, updatedAt: sql`now()` })
      .where(isPasswordOf(user.id))
      .returning({ id: accounts.id });
    if (changed.length !== 1) throw new Error('The user has no password to replace.');
    await transaction.delete(sessions).where(eq(sessions.userId, user.id));
    return true;
  });
}

/**
 * Runs after a session is created. A log-in checks the password first and creates its session a moment
 * later. If the password was reset in between, that session would outlive the reset, so it ends here.
 */
export async function endSessionOfOldPassword(
  session: SessionOfUser,
  ctx: Pick<Context, 'path' | 'body' | 'context'> | null,
): Promise<void> {
  if (!ctx?.path.startsWith('/sign-in/')) return;
  const database = await getDatabase();
  const [changed] = await database
    .select({ hash: accounts.password })
    .from(accounts)
    .where(and(isPasswordOf(session.userId), gt(accounts.updatedAt, sql`now() - interval '5 minutes'`)));
  if (!changed?.hash) return;

  const { password } = ctx.body as { password: string };
  if (!(await ctx.context.password.verify({ hash: changed.hash, password }))) await endSession(session);
}

/**
 * The same for a log-in with a code, which knows the hash from the moment its code was used up. The
 * session has to exist already: a reset from now on deletes it.
 */
export async function endSessionIfPasswordChanged(session: SessionOfUser, passwordHash: string | null): Promise<void> {
  if ((await findPasswordHash(await getDatabase(), session.userId)) !== passwordHash) await endSession(session);
}

/** Null when the user has no password. */
export async function findPasswordHash(database: Database, userId: string): Promise<string | null> {
  const [account] = await database.select({ hash: accounts.password }).from(accounts).where(isPasswordOf(userId));
  return account?.hash ?? null;
}

async function endSession(session: SessionOfUser): Promise<never> {
  const database = await getDatabase();
  await database.delete(sessions).where(eq(sessions.id, session.id));
  throw APIError.from('UNAUTHORIZED', {
    code: 'PASSWORD_CHANGED',
    message: 'The password has just been changed. Log in with the new one.',
  });
}

function isPasswordOf(userId: string) {
  return and(eq(accounts.userId, userId), eq(accounts.providerId, 'credential'));
}
