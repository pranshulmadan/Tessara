// Brings the database in DATABASE_URL up to date. Run it with `pnpm db:migrate` before a new version goes online.
// Use Neon's direct connection string for this, the one without `-pooler`.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

// Settings that are already in the environment win over the file.
if (existsSync('.env.local')) process.loadEnvFile('.env.local');

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is not set. The local database needs no script: the app migrates it.');
  process.exit(1);
}

/** Only the message or the code: the error itself can contain the connection string. */
function findReason(error) {
  if (!(error instanceof Error)) return '';
  // When every address of a host fails, the message is empty and only the code says why.
  return findReason(error.cause) || error.message || error.code || '';
}

const migrationsFolder = fileURLToPath(new URL('../src/server/db/migrations', import.meta.url));

try {
  // One connection, as a migration needs a single session.
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await migrate(drizzle({ client }), { migrationsFolder });
  } finally {
    await client.end();
  }
  console.log('The database is up to date.');
} catch (error) {
  console.error(`The migration failed. ${findReason(error)}`);
  process.exitCode = 1;
}
