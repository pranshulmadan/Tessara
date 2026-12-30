import { createHmac } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Purpose } from '../auth/codes';
import { getDatabase } from '../db/client';
import { codes } from '../db/schema';
import { authSettings } from '../settings';

/** Changes the code of an address to one that the test knows, for codes that are in no email. */
export async function setCode(purpose: Purpose, email: string, code: string): Promise<void> {
  const codeHash = createHmac('sha256', authSettings().secret).update(`code:${purpose}:${email}:${code}`).digest('hex');
  const database = await getDatabase();
  const changed = await database
    .update(codes)
    .set({ codeHash })
    .where(sql`${codes.purpose} = ${purpose} and ${codes.email} = ${email}`)
    .returning();
  if (changed.length !== 1) throw new Error('The address has no code.');
}
