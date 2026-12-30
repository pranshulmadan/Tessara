import 'server-only';
import { getAuth, toSignedInUser, type SignedInUser } from './auth';

/**
 * Returns the signed-in user, or the 401 response to send. Every route that needs a user starts with:
 *
 *     const user = await requireUser(request);
 *     if (user instanceof Response) return user;
 */
export async function requireUser(request: Request): Promise<SignedInUser | Response> {
  const auth = await getAuth();
  const session = await auth.api
    .getSession({
      headers: request.headers,
      // Only /api/auth/get-session renews a session, because it can also renew the cookie.
      query: { disableRefresh: true },
    })
    .catch(() => {
      // Better Auth has logged it. Its error contains the session token, so it goes no further.
      throw new Error('The session could not be read.');
    });
  // Every new user is confirmed. An older one may still have a session from before.
  if (!session?.user.emailVerified) {
    return Response.json({ code: 'UNAUTHORIZED', message: 'You are not logged in.' }, { status: 401 });
  }
  return toSignedInUser(session.user);
}
