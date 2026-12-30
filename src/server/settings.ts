import 'server-only';

/** A setting is missing or wrong. The message names the setting and never contains its value. */
export class SettingError extends Error {
  override name = 'SettingError';
}

/** The value of a setting. One that is set but empty, as in `.env.example`, counts as not set. */
export function readSetting(name: string): string | undefined {
  const value = process.env[name];
  return value === '' ? undefined : value;
}

const SECRET_LENGTH = 32;
const DEVELOPMENT_SECRET = 'only-for-development-never-used-in-production';

export interface AuthSettings {
  readonly secret: string;
  /** Where the app runs, such as `https://tessara.example`. */
  readonly url: string;
  /** Other origins that may send requests. */
  readonly trustedOrigins: string[];
}

/** Only an origin: Better Auth would look for a path in every request, and browsers send a Secure cookie only over HTTPS. */
function isAddress(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { origin, protocol, hostname } = new URL(url);
  // `pnpm start` on a developer's computer is production too, but Vercel never runs at localhost.
  const isLocal = protocol === 'http:' && hostname === 'localhost' && readSetting('VERCEL') !== '1';
  return (protocol === 'https:' || isLocal) && (url === origin || url === `${origin}/`);
}

/** Settings are read on first use, not on import, so the app builds without them. */
export function authSettings(): AuthSettings {
  const secret = readSetting('BETTER_AUTH_SECRET');
  const url = readSetting('BETTER_AUTH_URL');

  if (process.env.NODE_ENV === 'production') {
    if (!secret) throw new SettingError('BETTER_AUTH_SECRET is not set.');
    if (secret.length < SECRET_LENGTH) {
      throw new SettingError(`BETTER_AUTH_SECRET needs at least ${String(SECRET_LENGTH)} characters.`);
    }
    if (!url) throw new SettingError('BETTER_AUTH_URL is not set.');
    if (!isAddress(url)) {
      throw new SettingError('BETTER_AUTH_URL is not an address such as https://tessara.example.');
    }
    return { secret, url, trustedOrigins: [] };
  }

  return {
    secret: secret ?? DEVELOPMENT_SECRET,
    url: url ?? 'http://localhost:5173',
    // The development server can run on another port.
    trustedOrigins: ['http://localhost:*'],
  };
}

export interface MailSettings {
  /** The address of the Gmail account that sends the emails. */
  readonly user: string;
  readonly password: string;
}

/** Null when no account is set. */
export function mailSettings(): MailSettings | null {
  const user = readSetting('GMAIL_USER');
  const password = readSetting('GMAIL_APP_PASSWORD');
  if (!user && !password) return null;
  if (!user) throw new SettingError('GMAIL_USER is not set, only GMAIL_APP_PASSWORD.');
  if (!password) throw new SettingError('GMAIL_APP_PASSWORD is not set, only GMAIL_USER.');
  // Google shows it in groups of four letters. The spaces don't belong to it.
  return { user, password: password.replaceAll(/\s/g, '') };
}
