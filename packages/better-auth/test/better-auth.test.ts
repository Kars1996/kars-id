import { DatabaseSync } from 'node:sqlite';

import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { karsId, type KarsIdPluginOptions } from '../src/index.ts';
import { startKarsId, type TestKarsId } from '@kars/test-server';

const APP = 'http://localhost:9999';
const LOGOUT = `${APP}/api/auth/kars-id/logout`;
// KARS ID posts logouts to https addresses only. The test catches the ones for this address.
const LOGOUT_URI = 'https://app.example.com/logout';

let server: TestKarsId;
let wren: Awaited<ReturnType<TestKarsId['addPerson']>>;
let keys: { clientId: string; clientSecret: string };
let posted: string[];

beforeAll(async () => {
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) !== LOGOUT_URI) return realFetch(input, init);
    posted.push(new URLSearchParams(String(init?.body)).get('logout_token') ?? '');
    return new Response(null, { status: 200 });
  });
  server = await startKarsId();
  wren = await server.addPerson('wren');
  keys = await server.addApp({ redirectUri: `${APP}/api/auth/callback/kars`, logoutUri: LOGOUT_URI }, wren.cookie);
});

beforeEach(() => {
  posted = [];
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await server.stop();
});

async function startApp(options: KarsIdPluginOptions = {}) {
  const auth = betterAuth({
    baseURL: APP,
    secret: 'only-for-tests-only-for-tests-only-for-tests',
    database: new DatabaseSync(':memory:'),
    logger: { level: 'error' },
    rateLimit: { enabled: false },
    emailAndPassword: { enabled: true },
    plugins: [karsId({ ...keys, issuer: server.url, ...options })]
  });
  await (await getMigrations(auth.options)).runMigrations();

  function send(path: string, body: unknown, cookie = '') {
    return auth.handler(
      new Request(`${APP}/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: APP, cookie },
        body: JSON.stringify(body)
      })
    );
  }

  async function signIn(browser: string, extra: Record<string, unknown> = {}) {
    const started = await send('/sign-in/social', { provider: 'kars', callbackURL: '/', ...extra });
    const landed = await server.visit((await started.json()).url, browser);
    const done = await auth.handler(new Request(landed, { headers: { cookie: cookiesOf(started) } }));
    return { cookie: cookiesOf(done), location: done.headers.get('location') ?? '' };
  }

  async function session(cookie: string) {
    return auth.api.getSession({ headers: new Headers({ cookie }) });
  }

  function logout(token: string) {
    return auth.handler(new Request(LOGOUT, { method: 'POST', body: new URLSearchParams({ logout_token: token }) }));
  }

  return { auth, send, signIn, session, logout };
}

function cookiesOf(response: Response) {
  return response.headers
    .getSetCookie()
    .map((line) => line.split(';')[0])
    .join('; ');
}

describe('new accounts', () => {
  it('stops at the question about an old account, then makes one', async () => {
    const app = await startApp();
    expect((await app.signIn(wren.cookie)).location).toContain('signup_disabled');
    const { cookie } = await app.signIn(wren.cookie, { requestSignUp: true });
    expect((await app.session(cookie))?.user).toMatchObject({ name: 'wren', email: wren.email });
  });

  it('makes one at once with instant', async () => {
    const app = await startApp({ newAccounts: 'instant' });
    const { cookie } = await app.signIn(wren.cookie);
    expect(await app.session(cookie)).not.toBeNull();
  });

  it('makes none with closed, even when asked', async () => {
    const app = await startApp({ newAccounts: 'closed' });
    const { cookie } = await app.signIn(wren.cookie, { requestSignUp: true });
    expect(await app.session(cookie)).toBeNull();
  });

  it('refuses a direct request to the email sign-up', async () => {
    const app = await startApp();
    const body = { name: 'ren', email: 'ren@example.com', password: 'a-long-test-password' };
    const refused = await app.send('/sign-up/email', body);
    expect(refused.status).toBe(403);
    const open = await startApp({ keepEmailSignUp: true });
    expect((await open.send('/sign-up/email', body)).status).toBe(200);
  });

  it('does not join an old account whose email was never verified', async () => {
    const app = await startApp({ newAccounts: 'instant', keepEmailSignUp: true });
    const body = { name: 'old', email: wren.email, password: 'a-long-test-password' };
    await app.send('/sign-up/email', body);
    const { cookie } = await app.signIn(wren.cookie);
    expect(await app.session(cookie)).toBeNull();
  });
});

describe('old accounts', () => {
  it('connect from settings under another email and keep the same account', async () => {
    const app = await startApp({ keepEmailSignUp: true });
    const body = { name: 'old', email: 'old@example.com', password: 'a-long-test-password' };
    const old = cookiesOf(await app.send('/sign-up/email', body));
    const before = await app.session(old);

    const started = await app.send('/link-social', { provider: 'kars', callbackURL: '/' }, old);
    const landed = await server.visit((await started.json()).url, wren.cookie);
    const cookie = `${old}; ${cookiesOf(started)}`;
    await app.auth.handler(new Request(landed, { headers: { cookie } }));

    const signedIn = await app.session((await app.signIn(wren.cookie)).cookie);
    expect(signedIn?.user.id).toBe(before?.user.id);
  });
});

describe('logout from KARS ID', () => {
  it('ends the session it started and leaves the others', async () => {
    const app = await startApp({ newAccounts: 'instant' });
    const laptop = await server.signInAgain('wren');
    const phone = await server.signInAgain('wren');
    const onLaptop = (await app.signIn(laptop)).cookie;
    const onPhone = (await app.signIn(phone)).cookie;

    await server.signOut(laptop);
    await expect.poll(() => posted.length).toBe(1);
    expect((await app.logout(posted[0]!)).status).toBe(200);
    expect(await app.session(onLaptop)).toBeNull();
    expect(await app.session(onPhone)).not.toBeNull();
  });

  it('refuses a token that KARS ID did not sign', async () => {
    const app = await startApp({ newAccounts: 'instant' });
    const { cookie } = await app.signIn(wren.cookie);
    expect((await app.logout('eyJhbGciOiJub25lIn0.e30.')).status).toBe(400);
    expect(await app.session(cookie)).not.toBeNull();
  });
});

describe('without keys', () => {
  it('leaves the app as it was', async () => {
    const app = await startApp({ clientId: '', clientSecret: '' });
    const body = { name: 'ren', email: 'ren@example.com', password: 'a-long-test-password' };
    expect((await app.send('/sign-up/email', body)).status).toBe(200);
    expect((await app.send('/sign-in/social', { provider: 'kars' })).status).toBe(404);
  });
});

  it.each(['closed', 'ask'] as const)('leaves email sign-up to the app with %s', async (newAccounts) => {
    const app = await startApp({ clientId: '', clientSecret: '', newAccounts });
    const body = { name: 'ren', email: 'ren@example.com', password: 'a-long-test-password' };
    expect((await app.send('/sign-up/email', body)).status).toBe(200);
  });

  it('stops the app when only one is set', () => {
    expect(() => karsId({ clientId: 'one', clientSecret: '' })).toThrow('KARS_ID_CLIENT_SECRET');
    expect(() => karsId({ clientId: '', clientSecret: 'one' })).toThrow('KARS_ID_CLIENT_ID');
  });
