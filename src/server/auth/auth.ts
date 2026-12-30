import 'server-only';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError, createAuthMiddleware, formCsrfMiddleware, getIP } from 'better-auth/api';
// Without Kysely, the library's own way to a database. We bring Drizzle.
import { betterAuth } from 'better-auth/minimal';
import { username } from 'better-auth/plugins/username';
import { getDatabase } from '../db/client';
import { accounts, sessions, users, verifications } from '../db/schema';
import { describeError } from '../log';
import { authSettings, readSetting } from '../settings';
import { countAttempt, type LIMITS } from './limits';
import { findSignUpProblem, isValidUsername } from './rules';

const DAY = 24 * 60 * 60;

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
      // A sign-up writes a user, a password hash and a session: all of them or none.
      transaction: true,
    }),
    emailAndPassword: { enabled: true, minPasswordLength: 8, maxPasswordLength: 128 },
    plugins: [username({ usernameValidator: isValidUsername, displayUsername: false })],
    session: { expiresIn: 30 * DAY, updateAge: DAY },
    // Replaced by our own limits (`limits.ts`), which also count per account name.
    rateLimit: { enabled: false },
    advanced: {
      cookiePrefix: 'tessara',
      useSecureCookies: process.env.NODE_ENV === 'production',
      // Better Auth turns this check off in tests unless told otherwise.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      // Vercel overwrites this header, so a client can't forge it there. Anywhere else it proves nothing.
      ipAddress: { ipAddressHeaders: onVercel ? ['x-forwarded-for'] : [] },
    },
    telemetry: { enabled: false },
    logger: {
      // At `info` it logs the email address of a second sign-up.
      level: 'warn',
      log(level, message, ...details) {
        const errors = details.filter((detail) => detail instanceof Error).map(describeError);
        console[level](['[auth]', message, ...errors].join(' '));
      },
    },
    // Otherwise it prints failed queries with their values. `handler.ts` logs them without.
    onAPIError: { throw: true },
    hooks: { before: checkRequest, after: keepResponseSmall },
  });
}

/** Runs before every endpoint: cleans the input, applies our rules and counts attempts. */
const checkRequest = createAuthMiddleware(async (ctx) => {
  const body = ctx.body as Record<string, unknown> | undefined;
  const isLogIn = ctx.path === '/sign-in/email' || ctx.path === '/sign-in/username';

  // Better Auth checks a request without a cookie late, and not at all at /sign-in/username. Before
  // anything is counted, so another site can't use up the attempts of the people who visit it.
  if (isLogIn || ctx.path === '/sign-up/email') await formCsrfMiddleware(ctx);

  if (ctx.path === '/sign-up/email') {
    const { username, email, password } = keepFields(body, ['username', 'email', 'password']);
    if (typeof username !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
      throw APIError.from('BAD_REQUEST', {
        code: 'MISSING_FIELD',
        message: 'Send a username, an email address and a password.',
      });
    }
    const problem = findSignUpProblem({ username, email: email.trim(), password });
    if (problem) throw APIError.from('BAD_REQUEST', problem);
    Object.assign(ctx.body as object, { email: email.trim(), name: username });
    await limitAttempts('sign-up-address', clientAddress(ctx));
  }

  if (isLogIn) {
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
  if (ctx.request && returned && typeof returned === 'object' && 'user' in returned) {
    return await ctx.json({ user: toSignedInUser(returned.user as Parameters<typeof toSignedInUser>[0]) });
  }
});

export interface SignedInUser {
  readonly id: string;
  /** As its owner wrote it. */
  readonly username: string;
  readonly email: string;
}

export function toSignedInUser(user: { id: string; name: string; email: string }): SignedInUser {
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

type Context = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** Without an address, all clients share one limit. */
function clientAddress(ctx: Context): string {
  return getIP(ctx.request ?? ctx.headers ?? new Headers(), ctx.context.options) ?? 'unknown';
}

async function limitAttempts(kind: keyof typeof LIMITS, who: string): Promise<void> {
  const wait = await countAttempt(kind, who);
  if (wait === null) return;
  throw new APIError(
    'TOO_MANY_REQUESTS',
    { code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts. Try again later.' },
    { 'Retry-After': String(wait) },
  );
}
