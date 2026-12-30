import { GET, POST } from '../../app/api/auth/[...all]/route';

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
    '/sign-up/email',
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

/** Signs up a user and returns the session cookie. */
export async function newUser(username: string): Promise<string> {
  const response = await signUp(username);
  if (!response.ok) throw new Error(`Sign up failed with ${String(response.status)}.`);
  return cookieOf(response);
}
