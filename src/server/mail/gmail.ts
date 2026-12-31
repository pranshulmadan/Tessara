import 'server-only';
import { createTransport } from 'nodemailer';
import { SettingError, type MailSettings } from '../settings';
import type { Mail, Mailer } from './mailer';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const LONGEST_WAIT = 20_000;

/** Sends through a Gmail account. Its owner has allowed Tessara to send, and nothing else (`scripts/connect-gmail.js`). */
export function createGmailMailer(settings: MailSettings): Mailer {
  return {
    async send(mail) {
      const signal = AbortSignal.timeout(LONGEST_WAIT);
      const raw = (await writeMessage(settings.user, mail)).toString('base64url');
      const token = await fetchAccessToken(settings, signal);
      const response = await fetch(SEND_URL, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ raw }),
        signal,
      });
      if (!response.ok) throw new GmailError('send', response.status, findReason(await readJson(response)));
    },
  };
}

/** What Google answered, without its message, which can contain an email address. */
export class GmailError extends Error {
  override name = 'GmailError';
  readonly code: string;

  constructor(
    step: 'token' | 'send',
    readonly responseCode: number,
    reason: string,
  ) {
    super('Google refused.');
    this.code = `${step} ${reason}`;
  }
}

/** Works for an hour. Each email gets its own, because a function on Vercel keeps no memory. */
async function fetchAccessToken(settings: MailSettings, signal: AbortSignal): Promise<string> {
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: settings.clientId,
      client_secret: settings.clientSecret,
      refresh_token: settings.refreshToken,
    }),
    signal,
  });
  const answer = await readJson(response);
  if (response.ok && typeof answer.access_token === 'string') return answer.access_token;

  const reason = findReason(answer);
  if (reason === 'invalid_grant') {
    throw new SettingError('Google no longer accepts GMAIL_REFRESH_TOKEN. Run `pnpm gmail:connect` again.');
  }
  throw new GmailError('token', response.status, reason);
}

/** Nodemailer only writes the message, which has old and strict rules. It sends nothing. */
async function writeMessage(from: string, { to, subject, text, html }: Mail): Promise<Buffer> {
  // An email needs Windows line ends everywhere, also in its text.
  const writer = createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  const { message } = await writer.sendMail({
    from: { name: 'Tessara', address: from },
    // As an object, so it is never read as a list of addresses.
    to: { name: '', address: to },
    subject,
    text,
    html,
    // Asks other mail programs not to answer with "out of office".
    headers: { 'Auto-Submitted': 'auto-generated' },
  });
  return message as Buffer;
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  const answer: unknown = await response.json().catch((error: unknown) => {
    // Not JSON. Anything else, such as no answer in time, is a reason of its own.
    if (error instanceof SyntaxError) return null;
    throw error;
  });
  return answer && typeof answer === 'object' ? (answer as Record<string, unknown>) : {};
}

/**
 * The short code in an answer. `{ error: 'invalid_client' }` for a token. For an email `{ error: { status, details } }`,
 * where a detail can say more than the status: `SERVICE_DISABLED` when the Gmail API is not turned on.
 */
function findReason({ error }: Record<string, unknown>): string {
  if (!error || typeof error !== 'object') return isReason(error) ? error : 'unknown';
  const { status, details } = error as { status?: unknown; details?: unknown };
  const reasons = Array.isArray(details) ? details.map((detail: { reason?: unknown } | null) => detail?.reason) : [];
  return [...reasons, status].find(isReason) ?? 'unknown';
}

function isReason(value: unknown): value is string {
  return typeof value === 'string' && /^\w{1,40}$/.test(value);
}
