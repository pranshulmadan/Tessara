import 'server-only';
import { mailSettings, SettingError } from '../settings';

export interface Mail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** Sends an email. A failure is only logged: what the person did has worked, and they can ask for the email again. */
export async function sendMail(mail: Mail): Promise<void> {
  try {
    const mailer = await findMailer();
    await mailer.send(mail);
  } catch (error) {
    console.error(`[mail] An email was not sent. ${describeMailError(error)}`);
  }
}

async function findMailer(): Promise<Mailer> {
  // The build replaces NODE_ENV, so these two are left out of the production server.
  if (process.env.NODE_ENV === 'test') return (await import('./local')).testMailer;

  const settings = mailSettings();
  if (settings) return (await import('./gmail')).createGmailMailer(settings);

  if (process.env.NODE_ENV !== 'production') return (await import('./local')).terminalMailer;
  throw new SettingError('GMAIL_USER and GMAIL_APP_PASSWORD are not set.');
}

/** Only codes: the message of a mail server often repeats the address it refused. */
function describeMailError(error: unknown): string {
  if (error instanceof SettingError) return error.message;
  if (!(error instanceof Error)) return 'Unknown error';
  const { code, responseCode } = error as { code?: unknown; responseCode?: unknown };
  const codes = [code, responseCode].filter((item) => typeof item === 'string' || typeof item === 'number');
  return `${error.name} (${codes.join(' ') || 'no code'})`;
}
