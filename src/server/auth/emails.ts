import 'server-only';
import { sendMail, type Mail } from '../mail/mailer';
import { confirmationMail, existingAccountMail, resetMail } from '../mail/messages';
import { createCode, keepCode, type Purpose } from './codes';
import { countAttempt, isUsedUp } from './limits';
import { findSignUp } from './sign-ups';
import { findUser } from './users';

// These run after the answer (`runAfterAnswer`), because what they do depends on whether an address has
// an account. Both do the same to the codes of every address, also when they send none: otherwise the
// time of a wrong try would show for which addresses there is one.

/**
 * For a new sign-up, and when somebody asks for its code again. When the address already has an
 * account, the code logs in to that one.
 */
export async function emailSignUp(email: string): Promise<void> {
  const user = await findUser(email);
  const signUp = await findSignUp(email);
  await sendCode(
    'sign-up',
    email,
    user?.id,
    signUp && ((code) => (user ? existingAccountMail(user, code) : confirmationMail(signUp, code))),
  );
}

export async function emailReset(email: string): Promise<void> {
  const user = await findUser(email);
  await sendCode('reset-password', email, undefined, user && ((code) => resetMail(user, code)));
}

/** Without `write` there is nobody to write to. */
async function sendCode(
  purpose: Purpose,
  email: string,
  userId: string | undefined,
  write: ((code: string) => Mail) | undefined,
): Promise<void> {
  const total = `${purpose}-total` as const;
  // Only emails count. The others have to stop at the same time, though.
  const isStopped = write ? (await countAttempt(total, 'everybody')) !== null : await isUsedUp(total, 'everybody');
  if (isStopped) {
    if (write) console.warn(`[mail] An email was not sent, because the limit ${total} is reached.`);
    await keepCode(purpose, email);
    return;
  }
  const code = await createCode(purpose, email, userId);
  if (write) await sendMail(write(code));
}
