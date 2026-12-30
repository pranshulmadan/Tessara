import { GET, POST } from '../../app/api/auth/[...all]/route';
import { outbox } from '../mail/local';
import { finishTasks } from './after-answer';

export const APP = 'http://localhost:5173';
export const PASSWORD = 'a long enough password';

interface Options {
  readonly cookie?: string;
  readonly origin?: string | null;
  /** The client's address, as Vercel reports it. By default each request comes from a new one. */
  readonly address?: string;
}

let addresses = 0;
export function newAddress(): string {
  addresses += 1;
  return `10.0.${String(Math.floor(addresses / 250))}.${String((addresses % 250) + 1)}`;
}

function headers({ cookie, origin = APP, address = newAddress() }: Options): Headers {
  const result = new Headers({ 'x-forwarded-for': address });
  if (cookie) result.set('cookie', cookie);
  if (origin) result.set('origin', origin);
  return result;
}

export function get(path: string, options: Options = {}): Promise<Response> {
  return GET(new Request(`${APP}/api/auth${path}`, { headers: headers(options) }));
}

export function post(path: string, body?: unknown, options: Options = {}): Promise<Response> {
  const init = { method: 'POST', headers: headers(options) };
  if (body === undefined) return POST(new Request(`${APP}/api/auth${path}`, init));
  init.headers.set('content-type', 'application/json');
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return POST(new Request(`${APP}/api/auth${path}`, { ...init, body: text }));
}

export function signUp(username: string, more: Record<string, unknown> = {}, options?: Options): Promise<Response> {
  return post(
    '/sign-up',
    { username, email: `${username}@example.com`, password: PASSWORD, ...more },
    options,
  );
}

/** The cookies of a response, as the browser would send them back. */
export function cookieOf(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0] ?? '')
    .join('; ');
}

/** The code in the newest email to a user of `signUp`. */
export function codeFor(username: string): string {
  const mail = outbox.findLast(({ to }) => to === `${username.toLowerCase()}@example.com`);
  const code = /^\d{6}$/m.exec(mail?.text ?? '')?.[0];
  if (!code) throw new Error('There is no email with a code.');
  return code;
}

export function confirm(username: string, more: Record<string, unknown> = {}): Promise<Response> {
  return post('/confirm-email', {
    email: `${username}@example.com`,
    code: codeFor(username),
    password: PASSWORD,
    ...more,
  });
}

/** Signs up a user, confirms the address and returns the session cookie. */
export async function newUser(username: string): Promise<string> {
  const signedUp = await signUp(username);
  await finishTasks();
  const response = signedUp.ok ? await confirm(username) : signedUp;
  if (!response.ok) throw new Error(`Sign up failed with ${String(response.status)}.`);
  return cookieOf(response);
}
