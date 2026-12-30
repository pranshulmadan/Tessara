/** Names that could pass for a part of the site or for its staff. */
const RESERVED_USERNAMES = new Set([
  'about', 'account', 'admin', 'administrator', 'api', 'app', 'auth', 'blog', 'contact', 'demo',
  'document', 'documents', 'help', 'home', 'login', 'logout', 'mail', 'moderator', 'new',
  'null', 'official', 'privacy', 'register', 'root', 'security', 'settings', 'share', 'signin',
  'signout', 'signup', 'staff', 'status', 'support', 'system', 'team', 'terms', 'tessara',
  'undefined', 'user', 'users', 'webmaster', 'www',
]);

const MAX_EMAIL_LENGTH = 254;

/** 3 to 30 letters, digits, `_` and `-`, starting with a letter. An email address never fits, because of its `@`. */
export function isValidUsername(username: string): boolean {
  return /^[a-z][a-z0-9_-]{2,29}$/i.test(username);
}

export interface Problem {
  readonly code: string;
  readonly message: string;
}

/** The first of our own rules that a sign-up breaks. Better Auth checks the form of the email and the password's length. */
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
  const email = input.email.toLowerCase();
  const password = input.password.toLowerCase();

  if (RESERVED_USERNAMES.has(username)) {
    return { code: 'USERNAME_RESERVED', message: 'This username is not available.' };
  }
  if (email.length > MAX_EMAIL_LENGTH) {
    return { code: 'INVALID_EMAIL', message: 'This email address is too long.' };
  }
  if (password === username || password === email) {
    return { code: 'PASSWORD_TOO_EASY', message: 'The password must differ from the username and the email address.' };
  }
  return null;
}
