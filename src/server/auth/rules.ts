/** Names that could pass for a part of the site or for its staff. */
const RESERVED_USERNAMES = new Set([
  'about', 'account', 'admin', 'administrator', 'api', 'app', 'auth', 'blog', 'contact', 'demo',
  'document', 'documents', 'help', 'home', 'login', 'logout', 'mail', 'moderator', 'new',
  'null', 'official', 'privacy', 'register', 'root', 'security', 'settings', 'share', 'signin',
  'signout', 'signup', 'staff', 'status', 'support', 'system', 'team', 'terms', 'tessara',
  'undefined', 'user', 'users', 'webmaster', 'www',
]);

const MAX_EMAIL_LENGTH = 254;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;

/** 3 to 30 letters, digits, `_` and `-`, starting with a letter. An email address never fits, because of its `@`. */
export function isValidUsername(username: string): boolean {
  return /^[a-z][a-z0-9_-]{2,29}$/i.test(username);
}

export interface Problem {
  readonly code: string;
  readonly message: string;
}

export const PASSWORD_TOO_LONG: Problem = { code: 'PASSWORD_TOO_LONG', message: 'Password too long' };

/** The first of our rules that a sign-up breaks. */
export function findSignUpProblem(input: {
  readonly username: string;
  readonly email: string;
  readonly password: string;
}): Problem | null {
  // As it was typed: some other letters, such as the Kelvin sign, turn into a plain one in lower case.
  if (!isValidUsername(input.username)) {
    return {
      code: 'INVALID_USERNAME',
      message: 'A username has 3 to 30 letters, digits, _ or -, and starts with a letter.',
    };
  }
  const username = input.username.toLowerCase();
  if (RESERVED_USERNAMES.has(username)) {
    return { code: 'USERNAME_RESERVED', message: 'This username is not available.' };
  }
  if (!isEmailAddress(input.email)) {
    return { code: 'INVALID_EMAIL', message: 'This is not an email address.' };
  }
  return findPasswordProblem(input.password, [username, input.email]);
}

/** For every new password, at sign-up and later. `names` are those of its owner. */
export function findPasswordProblem(password: string, names: readonly string[]): Problem | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { code: 'PASSWORD_TOO_SHORT', message: 'Password too short' };
  }
  if (password.length > MAX_PASSWORD_LENGTH) return PASSWORD_TOO_LONG;
  if (names.some((name) => name.toLowerCase() === password.toLowerCase())) {
    return { code: 'PASSWORD_TOO_EASY', message: 'The password must differ from the username and the email address.' };
  }
  return null;
}

/** The usual form of an address. Unusual ones, such as those with quotes or other alphabets, are refused. */
export function isEmailAddress(text: string): boolean {
  return text.length <= MAX_EMAIL_LENGTH && /^[\w'+-]+(\.[\w'+-]+)*@([a-z0-9-]+\.)+[a-z]{2,}$/i.test(text);
}
