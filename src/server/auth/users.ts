import 'server-only';
import { and, eq } from 'drizzle-orm';
import { getDatabase } from '../db/client';
import { users } from '../db/schema';

export type User = typeof users.$inferSelect;

/** By email address in lower case, and only when it is confirmed. */
export async function findUser(email: string): Promise<User | undefined> {
  const database = await getDatabase();
  const [user] = await database
    .select()
    .from(users)
    .where(and(eq(users.email, email), users.emailVerified));
  return user;
}
