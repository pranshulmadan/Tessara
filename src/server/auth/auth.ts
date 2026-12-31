import 'server-only';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createAuthMiddleware, formCsrfMiddleware, isAPIError, type APIError } from 'better-auth/api';
// Without Kysely, the library's own way to a database. We bring Drizzle.
import { betterAuth } from 'better-auth/minimal';
import { username } from 'better-auth/plugins/username';
import { getDatabase } from '../db/client';
import { accounts, sessions, users, verifications } from '../db/schema';
import { describeError } from '../log';
import { authSettings, readSetting } from '../settings';
import { endpoints } from './endpoints';
import { clientAddress, limitAttempts, type Context } from './guards';
import { endSessionOfOldPassword } from './passwords';
import { isValidUsername, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from './rules';
import { findSignUp } from './sign-ups';
import { findUser } from './users';

const DAY = 24 * 60 * 60;

/** Better Auth's messages for these say whether there is an account. The log doesn't need to know. */
const LOG_IN_REFUSED = new Set(['User not found', 'Password not found', 'Invalid password']);

type Auth = Awaited<ReturnType<typeof createAuth>>;
let auth: Promise<Auth> | undefined;

/** Better Auth, set up on first use, because it needs the settings and the database. */
export function getAuth(): Promise<Auth> {
  auth ??= createAuth().catch((error: unknown) => {
    auth = undefined;
    throw error;
  });
  return auth;
}

async function createAuth() {
  const { secret, url, trustedOrigins } = authSettings();
  const database = await getDatabase();
  const onVercel = readSetting('VERCEL') === '1';
  if (process.env.NODE_ENV === 'production' && !onVercel) {
    console.warn('[auth] VERCEL is not set, so client addresses are unknown and all clients share one limit.');
  }

  return betterAuth({
    appName: 'Tessara',
    secret,
    baseURL: url,
    trustedOrigins,
    database: drizzleAdapter(database, {
      provider: 'pg',
      schema: { user: users, session: sessions, account: accounts, verification: verifications },
      transaction: true,
    }),
    emailAndPassword: {
      enabled: true,
      // Our own sign-up (`endpoints.ts`) makes users only once their address is confirmed.
      disableSignUp: true,
      requireEmailVerification: true,
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
    },
    plugins: [username({ usernameValidator: isValidUsername, displayUsername: false }), endpoints],
    session: { expiresIn: 30 * DAY, updateAge: DAY },
    databaseHooks: { session: { create: { after: endSessionOfOldPassword } } },
    // Replaced by our own limits (`limits.ts`), which also count per account name.
    rateLimit: { enabled: false },
    advanced: {
      cookiePrefix: 'tessara',
      // Not for `pnpm start` at http://localhost, where some browsers would drop such a cookie.
      useSecureCookies: process.env.NODE_ENV === 'production' && url.startsWith('https:'),
      // Better Auth turns this check off in tests unless told otherwise.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      // Vercel overwrites this header, so a client can't forge it there. Anywhere else it proves nothing.
      ipAddress: { ipAddressHeaders: onVercel ? ['x-forwarded-for'] : [] },
    },
    telemetry: { enabled: false },
    logger: {
      // At `info` it can log email addresses.
      level: 'warn',
      log(level, message, ...details) {
        const errors = details.filter((detail) => detail instanceof Error).map(describeError);
        const text = LOG_IN_REFUSED.has(message) ? 'A log-in was refused.' : message;
        console[level](['[auth]', text, ...errors].join(' '));
      },
    },
    // Otherwise it prints failed queries with their values. `handler.ts` logs them without.
    onAPIError: { throw: true },
    hooks: { before: checkRequest, after: keepResponseSmall },
  });
}

function isLogIn(path: string): boolean {
  return path === '/sign-in/email' || path === '/sign-in/username';
}

/** Runs before every endpoint: checks where a request comes from, cleans log-ins and counts them. */
const checkRequest = createAuthMiddleware(async (ctx) => {
  const body = ctx.body as Record<string, unknown> | undefined;

  // Better Auth checks a request without a cookie late, and not at all at /sign-in/username. Before
  // anything is counted, so another site can't use up the attempts of the people who visit it.
  if (ctx.request?.method === 'POST') await formCsrfMiddleware(ctx);

  if (isLogIn(ctx.path)) {
    const field = ctx.path === '/sign-in/email' ? 'email' : 'username';
    const { [field]: name, password } = keepFields(body, [field, 'password']);
    // Better Auth refuses these. They try no password, so they don't count.
    if (typeof name !== 'string' || typeof password !== 'string') return;
    Object.assign(ctx.body as object, { [field]: name.trim() });
    // An address over its limit no longer counts against the account.
    await limitAttempts('login-address', clientAddress(ctx));
    // By what was typed, not by the user it belongs to: that would show which email a username has.
    await limitAttempts('login-name', name.trim().toLowerCase());
  }

  if (ctx.path === '/sign-out') {
    // Better Auth answers with success even when it can't delete the session. Here that is an error,
    // and the browser keeps its cookie, so the user can try again.
    const { authCookies, secret, internalAdapter } = ctx.context;
    const token = await ctx.getSignedCookie(authCookies.sessionToken.name, secret);
    if (token) await internalAdapter.deleteSession(token);
  }
});

/** Better Auth answers with the session token and everything it knows about the user. Browsers get only this. */
const keepResponseSmall = createAuthMiddleware(async (ctx) => {
  const { returned } = ctx.context;
  if (!ctx.request || !returned || typeof returned !== 'object') return;
  if (isLogIn(ctx.path) && isAPIError(returned)) return await explainRefusal(ctx, returned);
  if ('user' in returned) {
    const user = returned.user as KnownUser;
    const more = 'isNewAccount' in returned ? { isNewAccount: returned.isNewAccount } : {};
    return await ctx.json(user.emailVerified ? { user: toSignedInUser(user), ...more } : null);
  }
});

const WRONG_NAME_OR_PASSWORD = new Set(['INVALID_EMAIL_OR_PASSWORD', 'INVALID_USERNAME_OR_PASSWORD']);
const HASH_OF_NOTHING = `${'0'.repeat(32)}:${'0'.repeat(128)}`;

/** Somebody who types the right password of a sign-up learns that it waits for its code. Nobody else does. */
async function explainRefusal(ctx: Context, refusal: APIError): Promise<Response | undefined> {
  // Not an error: thrown from here, it would keep the status of the refusal that it replaces.
  const explain = (more: { readonly email?: string }) => {
    const message = 'Type in the code from the email first. If none arrives, sign up again.';
    return Response.json({ code: 'EMAIL_NOT_CONFIRMED', message, ...more }, { status: 403 });
  };
  // A user from before sign-ups were kept apart.
  if (refusal.body?.code === 'EMAIL_NOT_VERIFIED') return explain({});
  // Not for PASSWORD_CHANGED: that password was right a moment ago.
  if (!WRONG_NAME_OR_PASSWORD.has(refusal.body?.code ?? '')) return;

  const { email, username, password } = ctx.body as { email?: string; username?: string; password: string };
  // Better Auth asks the database once more for an address with an account. This evens it out.
  if (email && !(await findUser(email.toLowerCase()))) await findUser(email.toLowerCase());

  const signUp = await findSignUp((email ?? username ?? '').toLowerCase());
  // Also without a sign-up, so the time doesn't show whether there is one.
  const isRight = await ctx.context.password.verify({ hash: signUp?.passwordHash ?? HASH_OF_NOTHING, password });
  // With the address, which the person needs for the code and typed in at the sign-up.
  if (signUp && isRight) return explain({ email: signUp.email });
}

export interface SignedInUser {
  readonly id: string;
  /** As its owner wrote it. */
  readonly username: string;
  readonly email: string;
}

interface KnownUser {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

export function toSignedInUser(user: KnownUser): SignedInUser {
  return { id: user.id, username: user.name, email: user.email };
}

/** Removes every other field, so nobody can set more than we ask for. */
function keepFields(body: Record<string, unknown> | undefined, names: readonly string[]): Record<string, unknown> {
  if (!body || typeof body !== 'object') return {};
  for (const name of Object.keys(body)) {
    if (!names.includes(name)) Reflect.deleteProperty(body, name);
  }
  return body;
}
