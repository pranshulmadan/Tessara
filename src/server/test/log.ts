import { expect, vi } from 'vitest';
import { getDatabase } from '../db/client';
import { accounts, codes, sessions, signUps } from '../db/schema';
import { outbox } from '../mail/local';
import { PASSWORD } from './requests';

/** Collects everything that is logged, instead of printing it. */
export function recordLog(): string[] {
  const lines: string[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
  }
  return lines;
}

/** Call it at the end of a file, when every test has written to the log. */
export async function expectNoSecrets(lines: readonly string[]): Promise<void> {
  const database = await getDatabase();
  const secrets = [
    PASSWORD,
    '@example.com',
    ...(await database.select().from(accounts)).flatMap(({ password }) => password ?? []),
    ...(await database.select().from(sessions)).map(({ token }) => token),
    ...(await database.select().from(signUps)).map(({ passwordHash }) => passwordHash),
    ...(await database.select().from(codes)).map(({ codeHash }) => codeHash),
  ];
  const log = lines.join('\n');
  expect(secrets.length).toBeGreaterThan(4);
  expect(secrets.filter((secret) => log.includes(secret))).toEqual([]);
  const sent = outbox.flatMap(({ text }) => /^\d{6}$/m.exec(text)?.[0] ?? []);
  expect(sent.filter((code) => new RegExp(`\\b${code}\\b`).test(log))).toEqual([]);
  // Also none that was never stored: a hash, or the values that Drizzle adds to its errors.
  expect(log).not.toMatch(/[0-9a-f]{32}|params:/);
}
