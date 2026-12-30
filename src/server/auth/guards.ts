import 'server-only';
import { APIError, getIP, type createAuthMiddleware } from 'better-auth/api';
import { countAttempt, type LimitKind } from './limits';

export type Context = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** Without an address, all clients share one limit. */
export function clientAddress(ctx: Pick<Context, 'request' | 'headers' | 'context'>): string {
  return getIP(ctx.request ?? ctx.headers ?? new Headers(), ctx.context.options) ?? 'unknown';
}

/** Counts an attempt, and answers with 429 when it is one too many. */
export async function limitAttempts(kind: LimitKind, who: string): Promise<void> {
  const wait = await countAttempt(kind, who);
  if (wait === null) return;
  throw new APIError(
    'TOO_MANY_REQUESTS',
    { code: 'TOO_MANY_ATTEMPTS', message: 'Too many attempts. Try again later.' },
    { 'Retry-After': String(wait) },
  );
}
