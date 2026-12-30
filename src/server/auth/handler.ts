import 'server-only';
import { describeError } from '../log';
import { getAuth } from './auth';

/** Better Auth has many more endpoints. Everything that isn't listed here answers 404. */
const ENDPOINTS = new Set([
  'POST /api/auth/sign-up',
  'POST /api/auth/confirm-email',
  'POST /api/auth/send-confirmation',
  'POST /api/auth/sign-in/email',
  'POST /api/auth/sign-in/username',
  'POST /api/auth/sign-out',
  'GET /api/auth/get-session',
  'POST /api/auth/forgot-password',
  'POST /api/auth/new-password',
]);

export async function handleAuthRequest(request: Request): Promise<Response> {
  if (!ENDPOINTS.has(`${request.method} ${new URL(request.url).pathname}`)) {
    return Response.json({ code: 'NOT_FOUND', message: 'Not found.' }, { status: 404 });
  }
  try {
    const auth = await getAuth();
    return await auth.handler(request);
  } catch (error) {
    console.error(`[auth] ${describeError(error)}`);
    return Response.json({ code: 'SERVER_ERROR', message: 'Something went wrong.' }, { status: 500 });
  }
}
