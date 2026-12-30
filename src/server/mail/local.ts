import 'server-only';
import type { Mail, Mailer } from './mailer';

/** For development: shows the email, with its code, instead of sending it. */
export const terminalMailer: Mailer = {
  send({ to, subject, text }) {
    console.log(`\n[mail] Not sent, because no mail account is set.\nTo: ${to}\nSubject: ${subject}\n\n${text}\n`);
    return Promise.resolve();
  },
};

/** The emails of a test, oldest first. */
export const outbox: Mail[] = [];

export const testMailer: Mailer = {
  send(mail) {
    outbox.push(mail);
    return Promise.resolve();
  },
};
