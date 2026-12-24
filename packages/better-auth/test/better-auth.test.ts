import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';

import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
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

async function startApp(options: KarsIdPluginOptions = {}, settings: BetterAuthOptions = {}) {
  const auth = betterAuth({
    baseURL: APP,
    secret: 'only-for-tests-only-for-tests-only-for-tests',
    database: new DatabaseSync(':memory:'),
    logger: { level: 'error' },
    rateLimit: { enabled: false },
    emailAndPassword: { enabled: true },
    plugins: [karsId({ ...keys, issuer: server.url, ...options })],
    ...settings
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

  function open(cookie = '', query = '') {
    const headers = { cookie, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' };
    return auth.handler(new Request(`${APP}/api/auth/kars-id/start${query}`, { headers }));
  }

  async function arrive(browser: string) {
    const started = await open();
    const landed = await server.visit(started.headers.get('location')!, browser);
    const done = await auth.handler(new Request(landed, { headers: { cookie: cookiesOf(started) } }));
    return { cookie: cookiesOf(done), location: done.headers.get('location') };
  }

  async function link(cookie: string, browser: string) {
    const started = await send('/link-social', { provider: 'kars', callbackURL: '/' }, cookie);
    const landed = await server.visit((await started.json()).url, browser);
    await auth.handler(new Request(landed, { headers: { cookie: `${cookie}; ${cookiesOf(started)}` } }));
  }

  async function session(cookie: string) {
    return auth.api.getSession({ headers: new Headers({ cookie }) });
  }

  function logout(token: string) {
    return auth.handler(new Request(LOGOUT, { method: 'POST', body: new URLSearchParams({ logout_token: token }) }));
  }

  return { auth, send, signIn, open, arrive, link, session, logout };
}

async function signOutOfKarsId(browser: string) {
  const before = posted.length;
  await server.signOut(browser);
  await expect.poll(() => posted.length).toBe(before + 1);
  return posted.at(-1)!;
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    get: async (key: string) => values.get(key) ?? null,
    set: async (key: string, value: string) => void values.set(key, value),
    delete: async (key: string) => void values.delete(key)
  };
}

function cookiesOf(response: Response) {
  return response.headers
    .getSetCookie()
    .filter((line) => !/max-age=0/i.test(line))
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

describe('a visit from the KARS ID dashboard', () => {
  it('signs in and ends on the home page, wherever the link asks to go', async () => {
    const app = await startApp({ newAccounts: 'instant' });
    const started = await app.open('', '?callbackURL=https://evil.example&errorCallbackURL=https://evil.example');
    expect(started.status).toBe(302);
    const landed = await server.visit(started.headers.get('location')!, wren.cookie);
    const done = await app.auth.handler(new Request(landed, { headers: { cookie: cookiesOf(started) } }));
    expect(done.headers.get('location')).toBe('/');
    expect((await app.session(cookiesOf(done)))?.user.email).toBe(wren.email);
  });

  it('leaves a session that is there alone', async () => {
    const app = await startApp({ keepEmailSignUp: true });
    const body = { name: 'old', email: 'old@example.com', password: 'a-long-test-password' };
    const old = cookiesOf(await app.send('/sign-up/email', body));
    const answer = await app.open(old);
    expect([answer.status, answer.headers.get('location'), cookiesOf(answer)]).toEqual([302, '/', '']);
    expect((await app.session(old))?.user.email).toBe(body.email);
  });

  it('does not trust a cached session of the last person', async () => {
    const app = await startApp(
      { newAccounts: 'instant' },
      { session: { cookieCache: { enabled: true, maxAge: 300 } } }
    );
    const browser = await server.signInAgain('wren');
    const { cookie } = await app.signIn(browser);
    expect((await app.open(cookie)).headers.get('location')).toBe('/');
    expect((await app.logout(await signOutOfKarsId(browser))).status).toBe(200);
    expect((await app.open(cookie)).headers.get('location')).toContain(server.url);
  });

  it('goes to the error page while KARS ID is away', async () => {
    const app = await startApp({ issuer: 'http://localhost:9' }, { onAPIError: { errorURL: '/welcome?from=kars' } });
    const answer = await app.open();
    expect(answer.status).toBe(302);
    expect(answer.headers.get('location')).toBe('/welcome?from=kars&error=kars_id_unavailable');
  });

  it('sends someone new to the error page of the app, or to the login page', async () => {
    const app = await startApp();
    expect(await app.arrive(wren.cookie)).toMatchObject({ location: '/login?error=signup_disabled' });
    const other = await startApp({}, { onAPIError: { errorURL: '/welcome' } });
    expect(await other.arrive(wren.cookie)).toMatchObject({ location: '/welcome?error=signup_disabled' });
  });
});

describe('the sign-in card', () => {
  it('comes from KARS ID, for this app on this address', async () => {
    const app = await startApp();
    const answer = await app.auth.handler(new Request(`${APP}/api/auth/kars-id/card?origin=https://evil.example`));
    const card = new URL(answer.headers.get('location')!);
    expect([answer.status, card.origin, card.pathname]).toEqual([302, server.url, '/one-tap']);
    expect(Object.fromEntries(card.searchParams)).toEqual({ client_id: keys.clientId, origin: APP });
  });

  it('does not come for someone who is signed in', async () => {
    const app = await startApp({ newAccounts: 'instant' });
    const { cookie } = await app.signIn(wren.cookie);
    const answer = await app.auth.handler(new Request(`${APP}/api/auth/kars-id/card`, { headers: { cookie } }));
    expect(answer.status).toBe(204);
  });
});

describe('old accounts', () => {
  it('connect from settings under another email and keep the same account', async () => {
    const app = await startApp({ keepEmailSignUp: true });
    const body = { name: 'old', email: 'old@example.com', password: 'a-long-test-password' };
    const old = cookiesOf(await app.send('/sign-up/email', body));
    const before = await app.session(old);

    await app.link(old, wren.cookie);
    const signedIn = await app.session((await app.signIn(wren.cookie)).cookie);
    expect(signedIn?.user.id).toBe(before?.user.id);
  });
});

describe.each<[string, () => BetterAuthOptions]>([
  ['the database', () => ({})],
  ['secondary storage', () => ({ secondaryStorage: memoryStorage() })],
  [
    'both',
    () => ({
      secondaryStorage: memoryStorage(),
      session: { storeSessionInDatabase: true },
      verification: { storeInDatabase: true }
    })
  ]
])('logout from KARS ID with sessions in %s', (_, settings) => {
  it('ends the sessions it started and leaves the others', async () => {
    const app = await startApp({ newAccounts: 'instant' }, settings());
    const laptop = await server.signInAgain('wren');
    const phone = await server.signInAgain('wren');
    const onLaptop = (await app.signIn(laptop)).cookie;
    const onLaptopAgain = (await app.signIn(laptop)).cookie;
    const onPhone = (await app.signIn(phone)).cookie;
    expect(await app.session(onLaptop)).not.toBeNull();

    expect((await app.logout(await signOutOfKarsId(laptop))).status).toBe(200);
    expect(await app.session(onLaptop)).toBeNull();
    expect(await app.session(onLaptopAgain)).toBeNull();
    expect(await app.session(onPhone)).not.toBeNull();
  });

  it('knows which of two connected KARS IDs signed in', async () => {
    const app = await startApp({ newAccounts: 'instant' }, settings());
    const other = `other-${crypto.randomUUID()}`;
    await server.addPerson(other);
    const [first, second] = [await server.signInAgain('wren'), await server.signInAgain(other)];
    const onFirst = (await app.signIn(first)).cookie;
    await app.link(onFirst, second);
    const onSecond = (await app.signIn(second)).cookie;
    expect((await app.session(onSecond))?.user.id).toBe((await app.session(onFirst))?.user.id);

    expect((await app.logout(await signOutOfKarsId(second))).status).toBe(200);
    expect(await app.session(onSecond)).toBeNull();
    expect(await app.session(onFirst)).not.toBeNull();
  });

  it('ends a session that is still being made', async () => {
    const browser = await server.signInAgain('wren');
    // KARS ID runs in this process too, and must not see the request that the app is busy with.
    const fromOutside = AsyncLocalStorage.snapshot();
    const signOutHalfway = vi.fn(() =>
      fromOutside(async () => {
        expect((await app.logout(await signOutOfKarsId(browser))).status).toBe(200);
      })
    );
    const app = await startApp(
      { newAccounts: 'instant' },
      { ...settings(), databaseHooks: { session: { create: { after: signOutHalfway } } } }
    );
    const { cookie } = await app.signIn(browser);
    expect(signOutHalfway).toHaveBeenCalledOnce();
    expect(cookie).toContain('session_token');
    expect(await app.session(cookie)).toBeNull();
  });

  it('remembers where a session came from for as long as it lasts', async () => {
    const app = await startApp({ newAccounts: 'instant' }, settings());
    const { cookie } = await app.signIn(wren.cookie);
    const { internalAdapter } = await app.auth.$context;
    async function expiries() {
      const { session } = (await app.session(cookie))!;
      const mark = await internalAdapter.findVerificationValue(`kars-id:${session.token}`);
      return [new Date(session.expiresAt).getTime(), new Date(mark!.expiresAt).getTime()] as const;
    }
    const [firstEnd, firstMark] = await expiries();
    expect(firstMark).toBe(firstEnd);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 24 * 60 * 60 * 1000 });
    const [laterEnd, laterMark] = await expiries();
    vi.useRealTimers();
    expect(laterEnd).toBeGreaterThan(firstEnd);
    expect(laterMark).toBe(laterEnd);
  });

  it('finds the session among more than a hundred', async () => {
    const app = await startApp({ newAccounts: 'instant' }, settings());
    const browser = await server.signInAgain('wren');
    const userId = (await app.session((await app.signIn(wren.cookie)).cookie))!.user.id;
    const { internalAdapter } = await app.auth.$context;
    for (let count = 0; count < 120; count += 1) await internalAdapter.createSession(userId);
    const { cookie } = await app.signIn(browser);

    expect((await app.logout(await signOutOfKarsId(browser))).status).toBe(200);
    expect(await app.session(cookie)).toBeNull();
  });
});

/** Signs logouts for wren without a session, which the test server cannot send itself. */
async function startSigning() {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA');
  const extraKey = { ...(await exportJWK(publicKey)), kid: 'extra', alg: 'EdDSA' };
  const otherFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const answer = await otherFetch(input, init);
    if (!String(input).endsWith('/jwks')) return answer;
    return Response.json({ keys: [...(await answer.json()).keys, extraKey] });
  });

  function sign(issuedAt = Math.floor(Date.now() / 1000)) {
    return new SignJWT({ events: { 'http://schemas.openid.net/event/backchannel-logout': {} } })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'extra', typ: 'logout+jwt' })
      .setIssuer(`${server.url}/api/auth`)
      .setAudience(keys.clientId)
      .setSubject(wren.id)
      .setJti('one')
      .setIssuedAt(issuedAt)
      .setExpirationTime('2 minutes')
      .sign(privateKey);
  }

  return { sign, stop: () => vi.stubGlobal('fetch', otherFetch) };
}

describe('a logout with no session', () => {
  it('ends every session that KARS ID started, and no other', { timeout: 30_000 }, async () => {
    const { sign, stop } = await startSigning();
    const app = await startApp({ newAccounts: 'instant', keepEmailSignUp: true });
    const body = { name: 'old', email: 'old@example.com', password: 'a-long-test-password' };
    const withPassword = cookiesOf(await app.send('/sign-up/email', body));
    await app.link(withPassword, wren.cookie);
    const cookies = [];
    for (let count = 0; count < 105; count += 1) cookies.push((await app.signIn(wren.cookie)).cookie);

    expect((await app.logout(await sign())).status).toBe(200);
    stop();

    const left = await Promise.all(cookies.map((cookie) => app.session(cookie)));
    expect(left.filter(Boolean)).toHaveLength(0);
    expect(await app.session(withPassword)).not.toBeNull();
  });
});

describe('a logout that cannot be checked', () => {
  it('is refused when KARS ID did not sign it', async () => {
    const app = await startApp({ newAccounts: 'instant' });
    const { cookie } = await app.signIn(wren.cookie);
    expect((await app.logout('eyJhbGciOiJub25lIn0.e30.')).status).toBe(400);
    expect(await app.session(cookie)).not.toBeNull();
  });

  it('asks KARS ID to try again when its keys are out of reach', async () => {
    const log = vi.fn();
    const app = await startApp({ newAccounts: 'instant' }, { logger: { level: 'error', log } });
    const browser = await server.signInAgain('wren');
    const { cookie } = await app.signIn(browser);
    const token = await signOutOfKarsId(browser);
    const otherFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/jwks')) throw new TypeError('no network');
      return otherFetch(input, init);
    });
    expect((await app.logout(token)).status).toBe(503);
    expect(log).toHaveBeenCalledWith('error', expect.stringContaining('logout'), expect.any(TypeError));
    vi.stubGlobal('fetch', otherFetch);
    expect((await app.logout(token)).status).toBe(200);
    expect(await app.session(cookie)).toBeNull();
  });
});

describe('without keys', () => {
  it('leaves the app as it was', async () => {
    const app = await startApp({ clientId: '', clientSecret: '' });
    const body = { name: 'ren', email: 'ren@example.com', password: 'a-long-test-password' };
    expect((await app.send('/sign-up/email', body)).status).toBe(200);
    expect((await app.send('/sign-in/social', { provider: 'kars' })).status).toBe(404);
    expect((await app.open()).status).toBe(404);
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

  it('ends a session that is still being made, and not one from a later sign-in', async () => {
    const { sign, stop } = await startSigning();
    const token = await sign();
    const fromOutside = AsyncLocalStorage.snapshot();
    const logoutHalfway = vi.fn(() => fromOutside(async () => void (await app.logout(token))));
    const app = await startApp(
      { newAccounts: 'instant' },
      { databaseHooks: { session: { create: { after: logoutHalfway } } } }
    );
    const { cookie } = await app.signIn(wren.cookie);
    expect(await app.session(cookie)).toBeNull();

    await app.logout(await sign(Math.floor(Date.now() / 1000) - 2));
    logoutHalfway.mockImplementation(async () => undefined);
    const later = await app.signIn(wren.cookie);
    expect(await app.session(later.cookie)).not.toBeNull();
    stop();
  });
});
