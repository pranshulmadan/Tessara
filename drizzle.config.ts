import { defineConfig } from 'drizzle-kit';

/** Used only by `pnpm db:generate`, which compares the schema with the last migration and needs no database. */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/server/db/schema.ts',
  out: './src/server/db/migrations',
});
