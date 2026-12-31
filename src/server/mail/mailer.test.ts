// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outbox } from './local';
import { sendMail, type Mail } from './mailer';
import { confirmationMail, escapeHtml, existingAccountMail, resetMail } from './messages';

const ada = { name: 'Ada', email: 'ada@example.com' };
const mail = confirmationMail(ada, '012345');
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

/** Stands in for Google. */
const google = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
let log: string[];

beforeEach(() => {
  log = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      log.push(args.map(String).join(' '));
    });
  }
  outbox.length = 0;
  google.mockReset();
  vi.stubGlobal('fetch', google);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function useGmail(environment = 'production'): void {
  vi.stubEnv('NODE_ENV', environment);
  vi.stubEnv('GMAIL_USER', ' tessara@gmail.example ');
  vi.stubEnv('GMAIL_CLIENT_ID', 'client-id');
  vi.stubEnv('GMAIL_CLIENT_SECRET', 'client-secret');
  vi.stubEnv('GMAIL_REFRESH_TOKEN', 'refresh-token');
}

const giveToken = () => Response.json({ access_token: 'access-token', expires_in: 3599 });

describe('sendMail', () => {
  it('sends through the Gmail API in production, with a new access token', async () => {
    useGmail();
    google.mockResolvedValueOnce(giveToken()).mockResolvedValueOnce(Response.json({ id: '1' }));
    await sendMail(mail);
    expect(log).toEqual([]);

    const [[tokenUrl, tokenRequest] = [], [sendUrl, sendRequest] = []] = google.mock.calls;
    expect(tokenUrl).toBe(TOKEN_URL);
    expect(Object.fromEntries(tokenRequest?.body as URLSearchParams)).toEqual({
      grant_type: 'refresh_token',
      client_id: 'client-id',
      client_secret: 'client-secret',
      refresh_token: 'refresh-token',
    });
    expect(sendUrl).toBe(SEND_URL);
    expect(sendRequest).toMatchObject({ method: 'POST', headers: { authorization: 'Bearer access-token' } });
    // So a server that doesn't answer can't keep the function awake.
    expect(tokenRequest?.signal).toBeInstanceOf(AbortSignal);
    expect(sendRequest?.signal).toBe(tokenRequest?.signal);

    const { raw } = JSON.parse(sendRequest?.body as string) as { raw: string };
    expect(raw).toMatch(/^[\w-]+$/);
    const message = Buffer.from(raw, 'base64url').toString();
    expect(message).not.toMatch(/(?<!\r)\n/);
    const lines = message.split('\r\n');
    expect(lines).toContain('From: Tessara <tessara@gmail.example>');
    expect(lines).toContain('To: ada@example.com');
    expect(lines).toContain('Subject: Your code to sign up for Tessara');
    expect(lines).toContain('Auto-Submitted: auto-generated');
    expect(lines.filter((line) => line === '012345')).toHaveLength(1);
  });

  it('says what to do when Google no longer accepts the permission', async () => {
    useGmail();
    google.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }));
    await sendMail(mail);
    expect(google).toHaveBeenCalledOnce();
    expect(log).toEqual([
      '[mail] An email was not sent. Google no longer accepts GMAIL_REFRESH_TOKEN. Run `pnpm gmail:connect` again.',
    ]);
  });

  const secrets = `${mail.to} ${mail.text} client-secret refresh-token access-token`;
  it.each([
    ['the client is wrong', [Response.json({ error: 'invalid_client', error_description: secrets }, { status: 401 })], 'GmailError (token invalid_client 401)'],
    ['the token answer makes no sense', [new Response(secrets)], 'GmailError (token unknown 200)'],
    [
      'sending is refused',
      [giveToken(), Response.json({ error: { code: 403, message: secrets, status: 'PERMISSION_DENIED' } }, { status: 403 })],
      'GmailError (send PERMISSION_DENIED 403)',
    ],
    [
      'the Gmail API is not turned on',
      [
        giveToken(),
        Response.json(
          { error: { message: secrets, status: 'PERMISSION_DENIED', details: [{ links: [] }, { reason: 'SERVICE_DISABLED' }] } },
          { status: 403 },
        ),
      ],
      'GmailError (send SERVICE_DISABLED 403)',
    ],
    ['the reason is a text', [giveToken(), Response.json({ error: secrets }, { status: 500 })], 'GmailError (send unknown 500)'],
  ])('logs only codes when %s, never the address, the code or a secret', async (_, answers, reason) => {
    useGmail();
    for (const answer of answers) google.mockResolvedValueOnce(answer);
    await sendMail(mail);
    expect(log).toEqual([`[mail] An email was not sent. ${reason}`]);
  });

  it('says so when an answer stops halfway', async () => {
    useGmail();
    const body = new ReadableStream({ pull: (stream) => { stream.error(new DOMException(secrets, 'TimeoutError')); } });
    google.mockResolvedValueOnce(new Response(body));
    await sendMail(mail);
    expect(log).toEqual([expect.stringMatching(/^\[mail\] An email was not sent\. TimeoutError \(\d+\)$/)]);
  });

  it('logs no details when Google can not be reached', async () => {
    useGmail();
    google.mockRejectedValue(new TypeError(`fetch failed: ${secrets}`));
    await sendMail(mail);
    expect(log).toEqual(['[mail] An email was not sent. TypeError (no code)']);
  });

  it.each([
    [{}, 'The Gmail settings are not set.'],
    [{ GMAIL_USER: 'tessara@gmail.example', GMAIL_CLIENT_ID: 'client-id' }, 'Not set: GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN.'],
    [{ GMAIL_USER: ' ' }, 'The Gmail settings are not set.'],
  ])('in production with only %j says what is missing, and nothing of the email', async (settings, message) => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    await sendMail(mail);
    expect(log).toEqual([`[mail] An email was not sent. ${message}`]);
    expect(google).not.toHaveBeenCalled();
  });

  it('shows the email in the terminal in development', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    await sendMail(mail);
    expect(log.join('\n')).toContain('To: ada@example.com');
    expect(log.join('\n')).toContain('012345');
    expect(google).not.toHaveBeenCalled();
  });

  it('sends nothing in a test, whatever is set', async () => {
    useGmail('test');
    await sendMail(mail);
    expect(google).not.toHaveBeenCalled();
    expect(outbox).toEqual([mail]);
  });
});

describe('the messages', () => {
  const all: Mail[] = [mail, resetMail(ada, '012345'), existingAccountMail(ada, '012345')];

  it.each(all)('"$subject" says who it is for and what to do, without links or pictures', ({ to, text, html, subject }) => {
    expect(to).toBe('ada@example.com');
    expect(text).toContain('Hi Ada,');
    expect(text).toMatch(/^012345$/m);
    expect(text).toMatch(/Never give it to anybody/);
    expect(text).toMatch(/ignore this email/);
    expect(text).toMatch(/Replies are not read\.$/);
    expect(text).toContain('Type it in only on the Tessara website.');
    expect(html).toMatch(/<p style="[^"]+">012345<\/p>/);
    expect(`${text}${html}`).not.toMatch(/http|src=|<a |<img|url\(/);
    // It would show on a locked phone.
    expect(subject).not.toContain('012345');
  });

  it('for an address with an account say that there is no second one', () => {
    const { text } = existingAccountMail(ada, '012345');
    expect(text).toContain('already has a Tessara account, with the username Ada');
    expect(text).toContain("we didn't create a new one");
    expect(text).toContain('on the page where you just tried to sign up');
    expect(text).toContain('Your username and your password have not changed.');
  });

  it('escape everything in HTML', () => {
    expect(escapeHtml(`<a href="x" title='y'>&`)).toBe('&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;');
    const { html } = resetMail({ name: '<script>', email: 'x@example.com' }, '012345');
    expect(html).toContain('Hi &lt;script&gt;,');
    expect(html).not.toContain('<script>');
  });
});
