import 'server-only';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { runAfterAnswer } from '../after-answer';
import { tryCode, type Purpose } from './codes';
import { emailReset, emailSignUp } from './emails';
import { clientAddress, limitAttempts, type Context } from './guards';
import { endSessionIfPasswordChanged, resetPassword } from './passwords';
import {
  findPasswordProblem,
  findSignUpProblem,
  isEmailAddress,
  MAX_PASSWORD_LENGTH,
  PASSWORD_TOO_LONG,
  type Problem,
} from './rules';
import { findSignUp, finishSignUp, isUsernameTaken, storeSignUp } from './sign-ups';
import { findUser } from './users';

const USERNAME_TAKEN = { code: 'USERNAME_IS_ALREADY_TAKEN', message: 'This username is already taken.' };

/** The same for a wrong, used, replaced and old code, and for an address without one. */
const INVALID_CODE = {
  code: 'INVALID_CODE',
  message: 'This code is wrong or no longer works. Check it, or ask for a new one.',
};

/**
 * Our own way to sign up and to reset a password. Nothing in an answer, or in the time it takes, may
 * depend on whether an email address has an account. That part runs after the answer.
 */
export const endpoints = {
  id: 'tessara',
  endpoints: {
    signUp: createAuthEndpoint('/sign-up', { method: 'POST' }, async (ctx) => {
      const input = readText(ctx.body, ['username', 'email', 'password']);
      const email = readEmail(input.email);
      const problem = findSignUpProblem({ ...input, email });
      if (problem) throw refuse(problem);
      await limitAttempts('sign-up-address', clientAddress(ctx));

      // Before anything looks at the address, so the answer is the same for every one.
      const username = input.username.toLowerCase();
      if (await isUsernameTaken(username, email)) throw refuse(USERNAME_TAKEN);
      await limitEmails(ctx, 'sign-up', email);
      const passwordHash = await ctx.context.password.hash(input.password);
      const stored = await storeSignUp({ email, username, name: input.username, passwordHash });
      if (!stored) throw refuse(USERNAME_TAKEN);

      runAfterAnswer(() => emailSignUp(email));
      return ctx.json({ success: true });
    }),

    sendConfirmation: createAuthEndpoint('/send-confirmation', { method: 'POST' }, async (ctx) => {
      const email = readEmail(readText(ctx.body, ['email']).email);
      await limitEmails(ctx, 'sign-up', email);
      runAfterAnswer(() => emailSignUp(email));
      return ctx.json({ success: true });
    }),

    /**
     * Ends a sign-up and logs in: to a new account, or to the one that the address already has. Asks
     * for the password of the sign-up too. Somebody else can sign up with the same address, and then
     * the newest code belongs to theirs. It must not work for a person who typed another password.
     */
    confirmEmail: createAuthEndpoint('/confirm-email', { method: 'POST' }, async (ctx) => {
      const input = readText(ctx.body, ['email', 'code', 'password']);
      const email = readEmail(input.email);
      const code = readCode(input.code);
      // No sign-up has such a password, and hashing it would take long.
      if (input.password.length > MAX_PASSWORD_LENGTH) throw refuse(PASSWORD_TOO_LONG);
      await limitAttempts('code-client', clientAddress(ctx));

      const found = await tryCode('sign-up', email, code);
      if (!found) throw refuse(INVALID_CODE);
      const signUp = await findSignUp(email);
      if (!signUp) throw refuse(INVALID_CODE);
      if (!(await ctx.context.password.verify({ hash: signUp.passwordHash, password: input.password }))) {
        throw refuse({
          code: 'WRONG_PASSWORD',
          message: 'This is not the password of the newest sign-up with this address. Check it, or sign up again.',
        });
      }
      const finished = await finishSignUp(signUp, code, found.userId);
      if (!finished) throw refuse(INVALID_CODE);

      const { user, passwordHash } = finished;
      const session = await ctx.context.internalAdapter.createSession(user.id);
      await endSessionIfPasswordChanged(session, passwordHash);
      await setSessionCookie(ctx, { session, user });
      // Only somebody with the code sees this.
      return ctx.json({ user, isNewAccount: found.userId === null });
    }),

    forgotPassword: createAuthEndpoint('/forgot-password', { method: 'POST' }, async (ctx) => {
      const email = readEmail(readText(ctx.body, ['email']).email);
      await limitEmails(ctx, 'reset-password', email);
      runAfterAnswer(() => emailReset(email));
      return ctx.json({ success: true });
    }),

    newPassword: createAuthEndpoint('/new-password', { method: 'POST' }, async (ctx) => {
      const input = readText(ctx.body, ['email', 'code', 'password']);
      const email = readEmail(input.email);
      const code = readCode(input.code);
      // Before the code, so that most mistakes in a password take no try.
      const problem = findPasswordProblem(input.password, [email]);
      if (problem) throw refuse(problem);
      await limitAttempts('code-client', clientAddress(ctx));

      if (!(await tryCode('reset-password', email, code))) throw refuse(INVALID_CODE);
      const user = await findUser(email);
      if (!user) throw refuse(INVALID_CODE);
      const sameAsName = findPasswordProblem(input.password, [user.username]);
      if (sameAsName) throw refuse(sameAsName);

      const passwordHash = await ctx.context.password.hash(input.password);
      if (!(await resetPassword(user, code, passwordHash))) throw refuse(INVALID_CODE);
      return ctx.json({ success: true });
    }),
  },
} satisfies BetterAuthPlugin;

/** Counts for every address alike, so reaching a limit says nothing about it. */
async function limitEmails(ctx: Pick<Context, 'request' | 'headers' | 'context'>, purpose: Purpose, email: string) {
  await limitAttempts('email-client', clientAddress(ctx));
  await limitAttempts(`${purpose}-receiver`, email);
}

function refuse(problem: Problem) {
  return APIError.from('BAD_REQUEST', problem);
}

function readText<Name extends string>(body: unknown, names: readonly Name[]): Record<Name, string> {
  const fields = (body && typeof body === 'object' ? body : {}) as Record<Name, unknown>;
  const missing = names.filter((name) => typeof fields[name] !== 'string');
  if (missing.length > 0) {
    throw refuse({ code: 'MISSING_FIELD', message: `Send as text: ${missing.join(', ')}.` });
  }
  return fields as Record<Name, string>;
}

function readEmail(text: string): string {
  const email = text.trim().toLowerCase();
  if (!isEmailAddress(email)) throw refuse({ code: 'INVALID_EMAIL', message: 'This is not an email address.' });
  return email;
}

/** People may type or copy spaces along with it. */
function readCode(text: string): string {
  const code = text.replaceAll(/\s/g, '');
  if (!/^\d{6}$/.test(code)) throw refuse(INVALID_CODE);
  return code;
}
