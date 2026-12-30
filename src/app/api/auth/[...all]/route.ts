import { handleAuthRequest } from '../../../../server/auth/handler';

/** In seconds. Emails are sent after the answer, and a slow mail server gets 20 of them (`mail/gmail.ts`). */
export const maxDuration = 60;

export { handleAuthRequest as GET, handleAuthRequest as POST };
