import 'server-only';
import { DrizzleQueryError } from 'drizzle-orm/errors';

/**
 * Describes an error for the log. The message of a failed query contains its values, such as email
 * addresses, password hashes and session tokens, so only the SQL and the error code are kept.
 * Never log an error from the database in another way.
 */
export function describeError(error: unknown): string {
  const seen: Error[] = [];
  for (let next = error; next instanceof Error && !seen.includes(next); next = next.cause) {
    seen.push(next);
  }

  const failedQuery = seen.find((item) => item instanceof DrizzleQueryError);
  if (failedQuery) {
    const code = seen.map((item) => ('code' in item ? item.code : undefined)).find((item) => typeof item === 'string');
    return `Failed query: ${failedQuery.query} (${code ?? 'no code'})`;
  }
  return seen.map((item) => `${item.name}: ${item.message || findCode(item)}`).join(', caused by ') || 'Unknown error';
}

/** When every address of a host fails, the message is empty and only the code says why. */
function findCode(error: Error): string {
  return 'code' in error && typeof error.code === 'string' ? error.code : 'no message';
}
