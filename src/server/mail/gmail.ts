import 'server-only';
import { createTransport } from 'nodemailer';
import type { MailSettings } from '../settings';
import type { Mailer } from './mailer';

const LONGEST_WAIT = 20_000;

/** Sends through a Gmail account. Vercel blocks port 25, but not this one. */
export function createGmailMailer({ user, password }: MailSettings): Mailer {
  const transport = createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass: password },
  });
  return {
    async send({ to, subject, text, html }) {
      await transport.sendMail({
        from: { name: 'Tessara', address: user },
        // As an object, so it is never read as a list of addresses.
        to: { name: '', address: to },
        subject,
        text,
        html,
        // Asks other mail programs not to answer with "out of office".
        headers: { 'Auto-Submitted': 'auto-generated' },
        signal: AbortSignal.timeout(LONGEST_WAIT),
      });
    },
  };
}
