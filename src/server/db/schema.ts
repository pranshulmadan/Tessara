import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

// Better Auth decides the columns of the first four tables. After a change here, run `pnpm db:generate`.

const time = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    /** Lower case, so two names that differ only in case can't both exist. */
    username: text('username').notNull().unique(),
    /** The username as its owner wrote it. */
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    /** Always true for new users, see `signUps`. Users from before that who never confirmed can't log in. */
    emailVerified: boolean('email_verified').notNull().default(false),
    /** Better Auth expects this column. It stays empty. */
    image: text('image'),
    createdAt: time('created_at').notNull().defaultNow(),
    updatedAt: time('updated_at').notNull().defaultNow(),
  },
  (table) => [
    check('users_username_lower_case', sql`${table.username} = lower(${table.username})`),
    check('users_email_lower_case', sql`${table.email} = lower(${table.email})`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    expiresAt: time('expires_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: time('created_at').notNull().defaultNow(),
    updatedAt: time('updated_at').notNull().defaultNow(),
  },
  (table) => [index('sessions_user_id').on(table.userId), index('sessions_expires_at').on(table.expiresAt)],
);

/** How a user logs in. Today each user has one row, with the password hash. */
export const accounts = pgTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    accountId: text('account_id').notNull(),
    password: text('password'),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: time('access_token_expires_at'),
    refreshTokenExpiresAt: time('refresh_token_expires_at'),
    scope: text('scope'),
    createdAt: time('created_at').notNull().defaultNow(),
    updatedAt: time('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('accounts_user_id').on(table.userId),
    uniqueIndex('accounts_provider_account').on(table.providerId, table.accountId),
  ],
);

/** Better Auth expects this table. It stays empty: our codes need more columns (`codes`). */
export const verifications = pgTable(
  'verifications',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: time('expires_at').notNull(),
    createdAt: time('created_at').notNull().defaultNow(),
    updatedAt: time('updated_at').notNull().defaultNow(),
  },
  (table) => [index('verifications_identifier').on(table.identifier)],
);

/**
 * Sign-ups that wait for their code, one per email address. They become a user only when the address is
 * confirmed. An address that already has a user gets a row too, so that nothing shows the difference.
 * That row changes nothing about the user, and goes away with the code.
 */
export const signUps = pgTable(
  'sign_ups',
  {
    /** Lower case, like the username. */
    email: text('email').primaryKey(),
    /** Unique, so a username is reserved until the sign-up is over. */
    username: text('username').notNull().unique(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    expiresAt: time('expires_at').notNull(),
  },
  (table) => [
    check('sign_ups_username_lower_case', sql`${table.username} = lower(${table.username})`),
    check('sign_ups_email_lower_case', sql`${table.email} = lower(${table.email})`),
  ],
);

/** The newest code for each purpose and address, see `auth/codes.ts`. */
export const codes = pgTable(
  'codes',
  {
    purpose: text('purpose').notNull(),
    email: text('email').notNull(),
    /** Set when the code of a sign-up logs in to an account that already exists. */
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    triesLeft: integer('tries_left').notNull(),
    expiresAt: time('expires_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.purpose, table.email] })],
);

/** Attempts and emails per client address, account name or email address, see `auth/limits.ts`. */
export const rateLimits = pgTable(
  'rate_limits',
  {
    key: text('key').primaryKey(),
    count: integer('count').notNull(),
    endsAt: time('ends_at').notNull(),
  },
  (table) => [index('rate_limits_ends_at').on(table.endsAt)],
);
