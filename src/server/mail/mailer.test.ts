// @vitest-environment node
import type { createTransport, SendMailOptions } from 'nodemailer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { outbox } from './local';
import { sendMail, type Mail } from './mailer';
import { confirmationMail, escapeHtml, existingAccountMail, resetMail } from './messages';

const ada = { name: 'Ada', email: 'ada@example.com' };
const mail = confirmationMail(ada, '012345');

const { transports, sent } = vi.hoisted(() => ({ transports: [] as unknown[], sent: vi.fn() }));
vi.mock('nodemailer', () => ({
  createTransport: (options: unknown) => {
    transports.push(options);
    return { sendMail: sent };
  },
}));

let log: string[];

beforeEach(() => {
  log = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      log.push(args.map(String).join(' '));
    });
  }
  transports.length = 0;
  outbox.length = 0;
  sent.mockReset().mockResolvedValue({});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function useGmail(environment = 'production'): void {
  vi.stubEnv('NODE_ENV', environment);
  vi.stubEnv('GMAIL_USER', 'tessara@gmail.example');
  vi.stubEnv('GMAIL_APP_PASSWORD', 'abcd efgh ijkl mnop');
}

describe('sendMail', () => {
  it('sends through Gmail in production, encrypted from the start', async () => {
    useGmail();
    await sendMail(mail);
    expect(transports).toEqual([
      {
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: { user: 'tessara@gmail.example', pass: 'abcdefghijklmnop' },
      },
    ]);
    expect(sent).toHaveBeenCalledOnce();
    const message = sent.mock.calls[0]?.[0] as SendMailOptions;
    // So a server that doesn't answer can't keep the function awake.
    expect(message).toMatchObject({ signal: expect.any(AbortSignal) as unknown });
    expect(log).toEqual([]);

    // What nodemailer makes of it.
    const nodemailer = await vi.importActual<{ createTransport: typeof createTransport }>('nodemailer');
    const transport = nodemailer.createTransport({ streamTransport: true, buffer: true });
    const { message: built, envelope } = await transport.sendMail(message);
    const lines = (built as Buffer).toString().split(/\r?\n/);
    expect(envelope).toEqual({ from: 'tessara@gmail.example', to: ['ada@example.com'] });
    expect(lines).toContain('From: Tessara <tessara@gmail.example>');
    expect(lines).toContain('To: ada@example.com');
    expect(lines).toContain('Auto-Submitted: auto-generated');
  });

  it('logs only codes when Gmail refuses, never the address, the code or the password', async () => {
    useGmail();
    const refusal = new Error(`550 <${mail.to}> does not exist: ${mail.text} abcdefghijklmnop`);
    sent.mockRejectedValue(Object.assign(refusal, { code: 'EENVELOPE', responseCode: 550, response: mail.to }));
    await sendMail(mail);
    expect(log).toEqual(['[mail] An email was not sent. Error (EENVELOPE 550)']);
  });

  it.each([
    [{}, 'GMAIL_USER and GMAIL_APP_PASSWORD are not set.'],
    [{ GMAIL_USER: 'tessara@gmail.example' }, 'GMAIL_APP_PASSWORD is not set, only GMAIL_USER.'],
    [{ GMAIL_APP_PASSWORD: 'abcd' }, 'GMAIL_USER is not set, only GMAIL_APP_PASSWORD.'],
  ])('in production with only %j says what is missing, and nothing of the email', async (settings, message) => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
    await sendMail(mail);
    expect(log).toEqual([`[mail] An email was not sent. ${message}`]);
    expect(sent).not.toHaveBeenCalled();
  });

  it('shows the email in the terminal in development', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    await sendMail(mail);
    expect(log.join('\n')).toContain('To: ada@example.com');
    expect(log.join('\n')).toContain('012345');
    expect(sent).not.toHaveBeenCalled();
  });

  it('sends nothing in a test, whatever is set', async () => {
    useGmail('test');
    await sendMail(mail);
    expect(sent).not.toHaveBeenCalled();
    expect(outbox).toEqual([mail]);
  });
});

describe('the messages', () => {
  const all: Mail[] = [mail, resetMail(ada, '012345'), existingAccountMail(ada, '012345')];

  it.each(all)('"$subject" says who it is for and what to do, without links or pictures', ({ to, text, html, subject }) => {
    expect(to).toBe('ada@example.com');
    expect(text).toContain('Hi Ada,');
    expect(text).toMatch(/^012345$/m);
    expect(text).toMatch(/Never tell it to anybody/);
    expect(text).toMatch(/ignore this email/);
    expect(text).toMatch(/Replies are not read\.$/);
    expect(html).toMatch(/<p style="[^"]+">012345<\/p>/);
    expect(`${text}${html}`).not.toMatch(/http|src=|<a |<img|url\(/);
    // It would show on a locked phone.
    expect(subject).not.toContain('012345');
  });

  it('for an address with an account say that there is no second one', () => {
    const { text } = existingAccountMail(ada, '012345');
    expect(text).toContain('Somebody started to sign up');
    expect(text).toContain('No new account was made.');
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
