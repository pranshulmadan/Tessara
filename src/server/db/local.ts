import 'server-only';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Database } from './client';
import * as schema from './schema';

/** A Postgres inside this process, for development (in the folder `.pglite`) and for tests (in memory). */
export async function openLocalDatabase(place: 'folder' | 'memory'): Promise<Database> {
  const client = place === 'folder' ? new PGlite(join(process.cwd(), '.pglite')) : new PGlite();
  const database = drizzle({ client, schema });
  try {
    await migrate(database, { migrationsFolder: join(process.cwd(), 'src/server/db/migrations') });
  } catch (error) {
    // The next request opens the folder again, and two PGlites must not share it.
    await client.close();
    throw error;
  }
  return database;
}
