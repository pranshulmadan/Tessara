import 'server-only';
import type { Mail } from './mailer';

interface Receiver {
  /** The username. It is shown, so that people notice a sign-up or an account that isn't theirs. */
  readonly name: string;
  readonly email: string;
}

const KEEP_IT_SECRET =
  'It works once, for 10 minutes. Type it in only on the Tessara website. Never give it to anybody who asks for it, even if they say they are from Tessara.';
const CODE_STYLE = ' style="font-size: 1.5em; font-weight: bold"';

export function confirmationMail({ name, email }: Receiver, code: string): Mail {
  return write(email, 'Your code to sign up for Tessara', [
    `Hi ${name},`,
    'Welcome to Tessara! To finish your sign-up, type in this code, together with the password you chose:',
    code,
    KEEP_IT_SECRET,
    `If you didn't sign up as ${name}, please ignore this email. Without the code there will be no account.`,
  ]);
}

export function resetMail({ name, email }: Receiver, code: string): Mail {
  return write(email, 'Your code to set a new password for Tessara', [
    `Hi ${name},`,
    'We received a request to reset the password of your Tessara account. To choose a new password, enter this code:',
    code,
    `${KEEP_IT_SECRET} A new password logs you out on every device.`,
    "If you didn't ask for this, you can ignore this email. Your password stays the same.",
  ]);
}

/** For a sign-up with an address that already has an account. The sign-up itself doesn't say so. */
export function existingAccountMail({ name, email }: Receiver, code: string): Mail {
  return write(email, 'Your code to log in to Tessara', [
    `Hi ${name},`,
    `Somebody started to sign up for Tessara with this email address, but it already has an account with the username ${name}. No new account was made. If it was you, type in this code on the page where you just tried to sign up, to log in to your account:`,
    code,
    KEEP_IT_SECRET,
    "Your username and your password have not changed. If it wasn't you, please ignore this email.",
  ]);
}

function write(to: string, subject: string, content: readonly string[]): Mail {
  const paragraphs = [...content, 'This is an automatic email. Replies are not read.'];
  return {
    to,
    subject,
    text: paragraphs.join('\n\n'),
    html: [
      '<!doctype html>',
      '<html lang="en"><body style="font-family: sans-serif; line-height: 1.5">',
      ...paragraphs.map((text) => `<p${/^\d{6}$/.test(text) ? CODE_STYLE : ''}>${escapeHtml(text)}</p>`),
      '</body></html>',
    ].join('\n'),
  };
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
