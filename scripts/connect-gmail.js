// Lets Tessara send emails from a Gmail account. Run it with `pnpm gmail:connect` on your own computer.
// It asks Google for permission to send, not to read, and keeps the answer in .env.local.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

const FILE = '.env.local';
const SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const MINUTES = 10;

if (!existsSync(FILE)) {
  console.error(`There is no ${FILE} here. Copy .env.example to ${FILE} first and follow its steps.`);
  process.exit(1);
}
process.loadEnvFile(FILE);
const clientId = process.env.GMAIL_CLIENT_ID?.trim();
const clientSecret = process.env.GMAIL_CLIENT_SECRET?.trim();
if (!process.env.GMAIL_USER?.trim() || !clientId || !clientSecret) {
  console.error(`Fill in GMAIL_USER, GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in ${FILE} first. See .env.example.`);
  process.exit(1);
}

// Google sends the browser back to this computer with a code. Only this program can use it: `state` shows
// that the answer belongs to our question, and `verifier` that the code is used by who asked for it.
const state = randomBytes(32).toString('base64url');
const verifier = randomBytes(32).toString('base64url');

let answered = false;
const server = createServer((request, response) => {
  const [path, query] = (request.url ?? '').split('?');
  const answer = new URLSearchParams(query);
  // Only the first answer counts, because the code in it works once.
  if (path !== '/' || answer.get('state') !== state || answered) {
    response.writeHead(404, { connection: 'close' }).end();
    return;
  }
  answered = true;
  clearTimeout(timer);
  finish(answer)
    .then(
      () => 'Tessara can send emails now. You can close this page.',
      (error) => {
        process.exitCode = 1;
        return `It did not work. ${error instanceof Error ? error.message : ''}`;
      },
    )
    .then((message) => {
      console.log(`\n${message}`);
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end(message);
      server.close();
    });
});

const timer = setTimeout(() => {
  console.error(`\nNo answer within ${MINUTES} minutes. Run it again.`);
  process.exit(1);
}, MINUTES * 60_000);


let redirectUri = '';
server.listen(0, '127.0.0.1', () => {
  redirectUri = `http://127.0.0.1:${server.address().port}`;
  const question = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    // Both, or Google may leave out the refresh token.
    access_type: 'offline',
    prompt: 'consent',
  });
  console.log('Open this address in your browser and log in with the Gmail account that sends the emails:\n');
  console.log(`https://accounts.google.com/o/oauth2/v2/auth?${question}`);
});

async function finish(answer) {
  const code = answer.get('code');
  if (!code) throw new Error('Google did not get your permission.');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const { refresh_token: token, scope, error } = (await response.json().catch(() => null)) ?? {};
  if (!response.ok) {
    const reason = typeof error === 'string' ? error : response.status;
    throw new Error(`Google refused (${reason}). Check the client ID and secret in ${FILE}, then run it again.`);
  }
  if (!String(scope).split(' ').includes(SCOPE)) throw new Error('The permission to send emails is missing. Tick it, too.');
  if (typeof token !== 'string' || !/^\S+$/.test(token)) throw new Error('Google sent no refresh token.');
  saveSetting('GMAIL_REFRESH_TOKEN', token);
}

/** Never shown, only written: whoever has it can send emails from the account. */
function saveSetting(name, value) {
  const text = readFileSync(FILE, 'utf8');
  const line = `${name}=${value}`;
  const old = new RegExp(`^${name}=.*$`, 'gm');
  // As a function, because a `$` in a text would have a meaning of its own.
  writeFileSync(FILE, text.match(old) ? text.replace(old, () => line) : `${text.trimEnd()}\n${line}\n`);
}
