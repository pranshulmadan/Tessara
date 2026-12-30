import 'server-only';
import { attachDatabasePool } from '@vercel/functions/db-connections';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { Pool } from 'pg';
import { describeError } from '../log';
import { readSetting, SettingError } from '../settings';
import * as schema from './schema';

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

// Kept outside this module, because hot reload runs it again, and two PGlites must not share a folder.
const shared = globalThis as { tessaraDatabase?: Promise<Database> };

/** The database, opened on first use. Every query goes through here. */
export function getDatabase(): Promise<Database> {
  shared.tessaraDatabase ??= openDatabase().catch((error: unknown) => {
    delete shared.tessaraDatabase;
    throw error;
  });
  return shared.tessaraDatabase;
}

async function openDatabase(): Promise<Database> {
  const url = readSetting('DATABASE_URL');
  if (url) return openPool(url);

  // The build replaces NODE_ENV, so PGlite is left out of the production server.
  if (process.env.NODE_ENV !== 'production') {
    const { openLocalDatabase } = await import('./local');
    return openLocalDatabase(process.env.NODE_ENV === 'test' ? 'memory' : 'folder');
  }
  throw new SettingError('DATABASE_URL is not set.');
}

function openPool(connectionString: string): Database {
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 5_000,
  });
  // Without a listener, a lost idle connection would end the process.
  pool.on('error', (error) => {
    console.error(`[database] Lost a connection. ${describeError(error)}`);
  });
  // Lets Vercel close idle connections before it pauses the function. Does nothing elsewhere.
  attachDatabasePool(pool);
  return drizzle({ client: pool, schema });
}
