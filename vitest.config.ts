import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  // Next.js resolves this import itself. In a test it does nothing.
  resolve: { alias: { 'server-only': 'next/dist/compiled/server-only/empty.js' } },
  test: {
    environment: 'jsdom',
    globals: false,
    // Tests never use the settings of the machine they run on, above all not its database and mail account.
    env: {
      DATABASE_URL: '',
      BETTER_AUTH_SECRET: '',
      BETTER_AUTH_URL: '',
      GMAIL_USER: '',
      GMAIL_CLIENT_ID: '',
      GMAIL_CLIENT_SECRET: '',
      GMAIL_REFRESH_TOKEN: '',
      VERCEL: '',
    },
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // In CI, list every test by name in the log and keep the job summary.
    reporters: process.env.GITHUB_ACTIONS
      ? ['verbose', 'github-actions']
      : ['default'],
  },
});
