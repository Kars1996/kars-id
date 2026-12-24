import { NextURL } from 'next/dist/server/web/next-url.js';
import { NextRequest } from 'next/server.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getKarsUser, requireKarsUser, withKarsId, type WithKarsIdOptions } from '../src/index.ts';
import { startKarsId, type TestKarsId } from '@kars/test-server';

type ActionCookies = { get?: (name: string) => { value: string } };
const jarOfAction = vi.hoisted((): ActionCookies => ({}));
vi.mock('next/headers.js', () => ({ cookies: async () => jarOfAction }));

const SITE = 'http://localhost:9999';
const translated = { basePath: '/docs', i18n: { locales: ['en', 'nl'], defaultLocale: 'en' } };
const MINUTE = 60_000;

let server: TestKarsId;
let keys: { clientId: string; clientSecret: string };

beforeAll(async () => {
  server = await startKarsId();
  const owner = await server.addPerson('kars');
  keys = await server.addApp({ redirectUri: `${SITE}/kars-id/callback` }, owner.cookie);
});

afterAll(() => server.stop());

beforeEach(() => {
  vi.stubEnv('KARS_ID_CLIENT_ID', keys.clientId);
  vi.stubEnv('KARS_ID_CLIENT_SECRET', keys.clientSecret);
  vi.stubEnv('KARS_ID_ISSUER', server.url);
  vi.stubEnv('KARS_ID_APP_URL', SITE);
  vi.stubEnv('KARS_ID_COOKIE_SECRET', 'only-for-tests-only-for-tests-only-for-tests');
  vi.stubEnv('KARS_ID_PAGE_PASSWORD', 'open sesame');
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(globalThis, Symbol.for('@kars/id-next'));
});

type Visit = { method?: string; headers?: Record<string, string>; body?: BodyInit };

type NextConfig = NonNullable<ConstructorParameters<typeof NextRequest>[1]>['nextConfig'];

/** Next puts the language in front of the whole address, base path included, before it runs the proxy. */
function asNextSends(address: string, nextConfig: NextConfig) {
  const url = new URL(address, SITE);
  if (!nextConfig?.i18n) return url.href;
  const { locales, defaultLocale } = nextConfig.i18n;
  const first = url.pathname
    .replace(nextConfig.basePath ?? '', '')
    .split('/')[1]
    ?.toLowerCase();
  const locale = locales.find((name) => name.toLowerCase() === first) ?? defaultLocale;
  return new NextURL(`${url.origin}/${locale}${url.pathname}${url.search}`, { nextConfig }).href;
}

function openBrowser(options?: WithKarsIdOptions, nextConfig?: NextConfig) {
  const proxy = withKarsId(options);
  const jar = new Map<string, string>();

  async function visit(address: string, { method = 'GET', headers, body }: Visit = {}) {
    const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
    const request = new NextRequest(
      nextConfig ? asNextSends(address, nextConfig) : address.replace(/^\//, `${SITE}/`),
      {
        method,
        body,
        nextConfig,
        headers: { 'sec-fetch-dest': 'document', cookie, ...headers }
      }
    );
    const response = await proxy(request);
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (/max-age=0/i.test(line)) jar.delete(name!);
      else jar.set(name!, value!);
    }
    return response;
  }

  function enterPassword(password: string, to = '/', visitor = '1.1.1.1') {
    return visit('/kars-id/unlock', {
      method: 'POST',
      body: new URLSearchParams({ password, to }),
      headers: { 'x-forwarded-for': visitor }
    });
  }

  async function signIn(address: string, karsCookie: string) {
    const locked = await visit(address);
    const landed = await server.visit(locked.headers.get('location')!, karsCookie);
    return visit(landed.href);
  }

  return { visit, enterPassword, signIn, jar };
}

function isThrough(response: Response) {
  return response.headers.get('x-middleware-next') === '1';
}

describe('a page password', () => {
  const rules = { '/*': { password: true } } as const;

  it('opens the page that the visitor asked for', async () => {
    const browser = openBrowser({ rules });
    const locked = await browser.visit('/notes?page=2');
    expect(locked.status).toBe(401);
    expect(await locked.text()).toContain('value="/notes?page=2"');
    const opened = await browser.enterPassword('open sesame', '/notes?page=2');
    expect(opened.headers.get('location')).toBe(`${SITE}/notes?page=2`);
    expect(isThrough(await browser.visit('/notes?page=2'))).toBe(true);
  });

  it('refuses a wrong password, and stops after five', async () => {
    const browser = openBrowser({ rules });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await browser.enterPassword('nope');
      expect(wrong.status).toBe(401);
      expect(await wrong.text()).toContain('Wrong password.');
    }
    expect((await browser.enterPassword('open sesame')).status).toBe(429);
    expect((await browser.enterPassword('open sesame', '/', '2.2.2.2')).status).toBe(303);
  });

  it('counts tries that arrive together', async () => {
    const browser = openBrowser({ rules });
    const answers = await Promise.all(Array.from({ length: 50 }, () => browser.enterPassword('nope')));
    expect(answers.filter(({ status }) => status === 401)).toHaveLength(5);
    expect(answers.filter(({ status }) => status === 429)).toHaveLength(45);
  });

  it('does not count the right password', async () => {
    const browser = openBrowser({ rules });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await browser.enterPassword('open sesame')).status).toBe(303);
    }
    expect((await browser.enterPassword('nope')).status).toBe(401);
  });

  it('allows new tries after a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const browser = openBrowser({ rules });
    for (let attempt = 0; attempt < 5; attempt += 1) await browser.enterPassword('nope');
    vi.setSystemTime(Date.now() + MINUTE);
    expect((await browser.enterPassword('open sesame')).status).toBe(303);
  });

  it('stops someone who changes address for every try', async () => {
    const browser = openBrowser({ rules });
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await browser.enterPassword('nope', '/', `10.0.0.${attempt}`);
    }
    expect((await browser.enterPassword('nope', '/', '3.3.3.3')).status).toBe(429);
  });

  it('locks everyone out when the password changes', async () => {
    const browser = openBrowser({ rules });
    await browser.enterPassword('open sesame');
    vi.stubEnv('KARS_ID_PAGE_PASSWORD', 'something else');
    expect((await browser.visit('/')).status).toBe(401);
  });

  it('refuses a made-up cookie', async () => {
    const browser = openBrowser({ rules });
    browser.jar.set('kars-id-unlocked', 'eyJhbGciOiJub25lIn0.e30.');
    expect((await browser.visit('/')).status).toBe(401);
  });

  it.each(['https://evil.example/', '//evil.example/', '/\\evil.example/', '/..//evil.example'])(
    'does not send people to %s',
    async (to) => {
      const opened = await openBrowser({ rules }).enterPassword('open sesame', to);
      expect(new URL(opened.headers.get('location')!).origin).toBe(SITE);
    }
  );

  it('does not put the address into the page as HTML', async () => {
    const page = await openBrowser({ rules }).enterPassword('nope', '/"><script>alert(1)</script>');
    expect(await page.text()).not.toContain('<script>');
  });

  it('answers a script with 401 and no page', async () => {
    const answer = await openBrowser({ rules }).visit('/api/notes', {
      headers: { 'sec-fetch-dest': 'empty' }
    });
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: 'Locked.' });
  });
});

describe('access with KARS ID', () => {
  it('signs in and returns to the page', async () => {
    const wren = await server.addPerson('wren');
    const browser = openBrowser();
    const back = await browser.signIn('/notes?page=2', wren.cookie);
    expect(back.headers.get('location')).toBe(`${SITE}/notes?page=2`);
    expect(isThrough(await browser.visit('/notes?page=2'))).toBe(true);
  });

  it('locks a page for one team', async () => {
    const moss = await server.addPerson('moss');
    const rules = { '/admin/*': { team: 'core' }, '/*': { access: true } } as const;
    const browser = openBrowser({ rules });
    await browser.signIn('/', moss.cookie);
    expect(isThrough(await browser.visit('/'))).toBe(true);
    expect((await browser.visit('/admin')).status).toBe(403);
    expect((await browser.visit('//ADMIN/users')).status).toBe(403);
    expect((await browser.visit('/%61dmin')).status).toBe(403);
  });

  it('shuts out someone who lost access, at the next check', async () => {
    const juno = await server.addPerson('juno');
    const browser = openBrowser();
    await browser.signIn('/', juno.cookie);
    server.turnedAway.add(juno.email);
    expect(isThrough(await browser.visit('/'))).toBe(true);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    const answer = await browser.visit('/', { headers: { 'sec-fetch-dest': 'empty' } });
    expect(answer.status).toBe(401);
  });

  it('gives the page the new team at once', async () => {
    const tide = await server.addPerson('tide');
    const browser = openBrowser({
      rules: { '/admin/*': { team: 'core' }, '/*': { access: true } }
    });
    await browser.signIn('/', tide.cookie);
    expect((await browser.visit('/admin')).status).toBe(403);
    server.teams.set(tide.email, ['core']);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    const answer = await browser.visit('/admin');
    expect(isThrough(answer)).toBe(true);
    const sent = answer.headers.get('x-middleware-request-cookie') ?? '';
    expect(sent).toContain(browser.jar.get('kars-id-session')!);
  });

  it('keeps people in while KARS ID is down, until the token ends', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const noor = await server.addPerson('noor');
    const browser = openBrowser();
    await browser.signIn('/', noor.cookie);
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('no network')));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    expect(isThrough(await browser.visit('/'))).toBe(true);
    vi.setSystemTime(Date.now() + 60 * MINUTE);
    expect(isThrough(await browser.visit('/'))).toBe(false);
  });

  it('waits a minute before it asks a KARS ID that is down again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lena = await server.addPerson('lena');
    const browser = openBrowser();
    await browser.signIn('/', lena.cookie);
    const down = vi.fn(async () => Promise.reject(new TypeError('no network')));
    vi.stubGlobal('fetch', down);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    for (let visit = 0; visit < 3; visit += 1) expect(isThrough(await browser.visit('/'))).toBe(true);
    expect(down).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + MINUTE);
    await browser.visit('/');
    expect(down).toHaveBeenCalledTimes(2);
  });

  it('still checks others when KARS ID stumbles over one person', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const [ada, bo] = [await server.addPerson('ada'), await server.addPerson('bo')];
    const [one, other] = [openBrowser(), openBrowser()];
    await one.signIn('/', ada.cookie);
    await other.signIn('/', bo.cookie);
    const realFetch = globalThis.fetch;
    const broken = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal('fetch', broken);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    for (let visit = 0; visit < 3; visit += 1) expect(isThrough(await one.visit('/'))).toBe(true);
    expect(broken).toHaveBeenCalledOnce();
    vi.stubGlobal('fetch', realFetch);
    server.turnedAway.add(bo.email);
    expect(isThrough(await other.visit('/'))).toBe(false);
  });

  it('asks once for requests that arrive together', async () => {
    const pim = await server.addPerson('pim');
    const browser = openBrowser();
    await browser.signIn('/', pim.cookie);
    const asked = vi.fn(globalThis.fetch);
    vi.stubGlobal('fetch', asked);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    const answers = await Promise.all(Array.from({ length: 10 }, () => browser.visit('/')));
    expect(answers.every(isThrough)).toBe(true);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('says when KARS ID turned someone away', async () => {
    const begot = await server.addPerson('begot');
    const browser = openBrowser();
    const locked = await browser.visit('/');
    const landed = await server.visit(locked.headers.get('location')!, begot.cookie);
    server.turnedAway.add(begot.email);
    const answer = await browser.visit(landed.href);
    expect(answer.status).toBe(403);
    expect(await answer.text()).toContain('You can’t open this site');
  });

  it('refuses a callback that this browser did not start', async () => {
    const answer = await openBrowser().visit('/kars-id/callback?code=a&state=b');
    expect(answer.status).toBe(400);
  });

  it('finishes sign-ins that were opened in two tabs', async () => {
    const tess = await server.addPerson('tess');
    const browser = openBrowser();
    const [one, two] = [await browser.visit('/one'), await browser.visit('/two')];
    for (const [tab, page] of [
      [one, '/one'],
      [two, '/two']
    ] as const) {
      const landed = await server.visit(tab.headers.get('location')!, tess.cookie);
      expect((await browser.visit(landed.href)).headers.get('location')).toBe(SITE + page);
    }
    expect([...browser.jar.keys()]).toEqual(['kars-id-session']);
  });

  it('returns to the same language, under the same base path', async () => {
    const nils = await server.addPerson('nils');
    for (const address of ['/docs/nl/notes?page=2', '/docs/notes', '/docs/nl']) {
      const browser = openBrowser({}, translated);
      const locked = await browser.visit(address);
      const { search } = await server.visit(locked.headers.get('location')!, nils.cookie);
      const back = await browser.visit(`/docs/kars-id/callback${search}`);
      expect(back.headers.get('location')).toBe(SITE + address);
    }
  });

  it.each(['//', '//[', '//evil.example/a', '/%5cevil.example', '/.//evil.example'])(
    'stays on this site after signing in from %s',
    async (address) => {
      const person = await server.addPerson(`from-${crypto.randomUUID()}`);
      const back = await openBrowser().signIn(SITE + address, person.cookie);
      expect(back.status).toBe(303);
      expect(new URL(back.headers.get('location')!).origin).toBe(SITE);
    }
  );

  it('forgets an address that is too long for a cookie', async () => {
    const hugo = await server.addPerson('hugo');
    const browser = openBrowser();
    const back = await browser.signIn(`/notes?q=${'a'.repeat(4000)}`, hugo.cookie);
    expect(back.headers.get('location')).toBe(`${SITE}/`);
  });

  it('says so when the teams do not fit in a cookie', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mara = await server.addPerson('mara');
    server.teams.set(
      mara.email,
      Array.from({ length: 300 }, (_, index) => `team-number-${index}`)
    );
    const browser = openBrowser();
    const answer = await browser.signIn('/', mara.cookie);
    expect(answer.status).toBe(403);
    expect(await answer.text()).toContain('too many teams');
    expect(log).toHaveBeenCalledOnce();
    expect(browser.jar.size).toBe(0);
  });

  it('keeps a sign-in open when someone else calls the callback', async () => {
    const finn = await server.addPerson('finn');
    const browser = openBrowser();
    const locked = await browser.visit('/');
    expect((await browser.visit('/kars-id/callback?code=a&state=b')).status).toBe(400);
    const landed = await server.visit(locked.headers.get('location')!, finn.cookie);
    expect((await browser.visit(landed.href)).status).toBe(303);
  });

  it('keeps only the last few sign-ins that nobody finished', async () => {
    const browser = openBrowser();
    const names = new Set<string>();
    for (let visit = 0; visit < 8; visit += 1) {
      await browser.visit('/');
      for (const name of browser.jar.keys()) names.add(name);
    }
    expect(names.size).toBe(8);
    expect([...browser.jar.keys()]).toEqual([...names].slice(-3));
  });

  it('signs out, and refuses a copy of the cookie', async () => {
    const ren = await server.addPerson('ren');
    const browser = openBrowser();
    await browser.signIn('/', ren.cookie);
    const copy = browser.jar.get('kars-id-session')!;
    await browser.visit('/kars-id/sign-out', { method: 'POST' });
    expect(isThrough(await browser.visit('/'))).toBe(false);
    browser.jar.set('kars-id-session', copy);
    expect(isThrough(await browser.visit('/'))).toBe(false);
  });

  it('stays signed out when a check was still running', async () => {
    const rolf = await server.addPerson('rolf');
    const browser = openBrowser();
    await browser.signIn('/', rolf.cookie);
    const copy = browser.jar.get('kars-id-session')!;
    const realFetch = globalThis.fetch;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      await gate;
      return realFetch(input, init);
    });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    const checking = browser.visit('/');
    await browser.visit('/kars-id/sign-out', { method: 'POST' });
    release();
    expect(isThrough(await checking)).toBe(false);
    browser.jar.set('kars-id-session', copy);
    expect(isThrough(await browser.visit('/'))).toBe(false);
  });

  it('refuses the session of another app with the same cookie secret', async () => {
    const lise = await server.addPerson('lise');
    const browser = openBrowser();
    await browser.signIn('/', lise.cookie);
    vi.stubEnv('KARS_ID_CLIENT_ID', 'another-app');
    expect(isThrough(await browser.visit('/', { headers: { 'sec-fetch-dest': 'empty' } }))).toBe(false);
  });

  it('ends a session within the hour, even when its token lasts longer', async () => {
    const yara = await server.addPerson('yara');
    const browser = openBrowser();
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const answer = await realFetch(input, init);
      if (!String(input).endsWith('/token')) return answer;
      return Response.json({ ...(await answer.json()), expires_in: 24 * 60 * 60 });
    });
    await browser.signIn('/', yara.cookie);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('no network')));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 59 * MINUTE });
    expect(isThrough(await browser.visit('/'))).toBe(true);
    vi.setSystemTime(Date.now() + 2 * MINUTE);
    expect(isThrough(await browser.visit('/'))).toBe(false);
  });

  it('does not blame the visitor when KARS ID has a problem', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const browser = openBrowser();
    const locked = await browser.visit('/');
    const state = new URL(locked.headers.get('location')!).searchParams.get('state');
    const issuer = encodeURIComponent(`${server.url}/api/auth`);
    const answer = await browser.visit(`/kars-id/callback?error=server_error&state=${state}&iss=${issuer}`);
    expect(answer.status).toBe(502);
  });

  it.each(['/kars-id/sign-in', '/KARS-ID/sign-in', '/%6bars-id/sign-in', '/nl/kars-id/sign-in'])(
    'does not return to its own page %s',
    async (to) => {
      const kira = await server.addPerson(`from-${crypto.randomUUID()}`);
      const browser = openBrowser({}, translated);
      const started = await browser.visit(`/docs/kars-id/sign-in?to=${encodeURIComponent(`/docs${to}`)}`);
      const { search } = await server.visit(started.headers.get('location')!, kira.cookie);
      const back = await browser.visit(`/docs/kars-id/callback${search}`);
      expect(back.headers.get('location')).toBe(`${SITE}/docs`);
    }
  );
});

describe('a server action on an open page', () => {
  async function signInFor(name: string) {
    const person = await server.addPerson(name);
    server.teams.set(person.email, ['core']);
    const browser = openBrowser();
    await browser.signIn('/', person.cookie);
    jarOfAction.get = (cookie) => ({ value: browser.jar.get(cookie)! });
    return person;
  }

  it('turns away someone who lost access or their team', async () => {
    const vera = await signInFor('vera');
    expect(await requireKarsUser({ team: 'core' })).toMatchObject({ name: 'vera' });
    server.teams.set(vera.email, []);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    await expect(requireKarsUser({ team: 'core' })).rejects.toMatchObject({ code: 'wrong_team' });
    server.turnedAway.add(vera.email);
    vi.setSystemTime(Date.now() + 6 * MINUTE);
    await expect(requireKarsUser()).rejects.toMatchObject({ code: 'signed_out' });
  });

  it('asks KARS ID once in five minutes, not on every call', async () => {
    await signInFor('otto');
    const asked = vi.fn(globalThis.fetch);
    vi.stubGlobal('fetch', asked);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    await getKarsUser();
    const first = asked.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    await Promise.all([getKarsUser(), getKarsUser(), requireKarsUser()]);
    expect(asked).toHaveBeenCalledTimes(first);
  });

  it('does not ask again after the proxy just did', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await signInFor('ezra');
    const down = vi.fn(async () => Promise.reject(new TypeError('no network')));
    vi.stubGlobal('fetch', down);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    const browser = openBrowser();
    browser.jar.set('kars-id-session', jarOfAction.get!('kars-id-session').value);
    expect(isThrough(await browser.visit('/'))).toBe(true);
    expect(await getKarsUser()).toMatchObject({ name: 'ezra' });
    expect(down).toHaveBeenCalledOnce();
  });

  it('keeps the newest answer while KARS ID is down', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const iris = await signInFor('iris');
    server.teams.set(iris.email, ['other']);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * MINUTE });
    await getKarsUser();
    vi.stubGlobal('fetch', async () => Promise.reject(new TypeError('no network')));
    vi.setSystemTime(Date.now() + 6 * MINUTE);
    expect((await getKarsUser())?.teams).toEqual(['other']);
  });
});

describe('the rules', () => {
  it('leave pages with no rule open, and public pages too', async () => {
    const rules = { '/admin/*': { password: true } } as const;
    const browser = openBrowser({ public: ['/admin/hook'], rules });
    expect(isThrough(await browser.visit('/about'))).toBe(true);
    expect(isThrough(await browser.visit('/admin/hook'))).toBe(true);
    expect((await browser.visit('/admin/hook/more')).status).toBe(401);
    expect((await browser.visit('/admin')).status).toBe(401);
    expect(isThrough(await browser.visit('/administrators'))).toBe(true);
  });

  it.each([
    'admin',
    '',
    '/a/*/b',
    '/admin/',
    '/admin/*/',
    '/admin//*',
    '//admin',
    '/admin/:path',
    '/admin/[id]',
    '/(admin)/*',
    '/caf%C3%A9/*',
    '/admin?x',
    '/admin#x',
    '/admin/./users',
    '/admin/../users',
    '\\admin'
  ])('refuse the pattern "%s", which matches nothing', (pattern) => {
    expect(() => withKarsId({ rules: { [pattern]: { access: true } } })).toThrow('/page');
    expect(() => withKarsId({ public: [pattern] })).toThrow('/page');
  });

  it.each<WithKarsIdOptions>([
    { rules: { '/*': { access: true }, '/admin/*': { team: 'core' } } },
    { rules: { '/admin/*': { access: true }, '/Admin/users': { team: 'core' } } },
    { rules: { '/admin': { access: true }, '/ADMIN': { team: 'core' } } },
    { public: ['/admin/*'], rules: { '/admin/*': { team: 'core' } } }
  ])('refuse a rule that another one hides: %j', (options) => {
    expect(() => withKarsId(options)).toThrow('never used');
  });

  it('allow a wide rule after a narrow one', () => {
    const rules = { '/admin': { access: true }, '/admin/*': { password: true }, '/*': { access: true } } as const;
    expect(() => withKarsId({ public: ['/admin/hook'], rules })).not.toThrow();
  });

  it('match any case and any alphabet', async () => {
    const browser = openBrowser({ rules: { '/Admin/*': { password: true }, '/café/*': { password: true } } });
    expect((await browser.visit('/admin/users')).status).toBe(401);
    expect((await browser.visit('/caf%C3%A9/menu')).status).toBe(401);
  });

  it('refuse a rule that asks for more or less than one thing', () => {
    // @ts-expect-error A rule takes one key.
    expect(() => withKarsId({ rules: { '/*': { team: 'core', password: true } } })).toThrow('one of');
    // @ts-expect-error A rule takes one key.
    expect(() => withKarsId({ rules: { '/*': { access: true, team: 'core' } } })).toThrow('one of');
    // @ts-expect-error A rule takes one key.
    expect(() => withKarsId({ rules: { '/*': {} } })).toThrow('one of');
  });

  it('refuse page data that Next was told not to translate', async () => {
    vi.stubEnv('__NEXT_NO_MIDDLEWARE_URL_NORMALIZE', '1');
    const browser = openBrowser({ rules: { '/admin/*': { password: true } } });
    expect((await browser.visit('/_next/data/build/nl/admin.json')).status).toBe(404);
    expect((await browser.visit('/_next/data/build/about.json')).status).toBe(404);
  });

  it('refuse an address that hides its path', async () => {
    expect((await openBrowser().visit('/%zz')).status).toBe(400);
    expect((await openBrowser().visit('/a%2f..%2fadmin')).status).toBe(400);
  });

  it('see through a base path and a language together', async () => {
    const seen: string[] = [];
    const proxy = ({ nextUrl }: NextRequest) => void seen.push(nextUrl.basePath + nextUrl.pathname);
    const browser = openBrowser(
      { public: ['/admin/hook'], rules: { '/admin/*': { password: true } }, proxy },
      translated
    );
    for (const address of ['/docs/admin', '/docs/nl/admin', '/docs/NL/admin/users', '/docs/en/admin']) {
      expect((await browser.visit(address)).status).toBe(401);
    }
    for (const address of ['/docs/nl/about', '/docs/nl/admin/hook']) {
      expect(isThrough(await browser.visit(address))).toBe(true);
    }
    expect(seen).toEqual(['/docs/about', '/docs/admin/hook']);
  });

  it('run your own proxy only behind the lock', async () => {
    const proxy = vi.fn(() => undefined);
    const browser = openBrowser({ rules: { '/*': { password: true } }, proxy });
    await browser.visit('/');
    expect(proxy).not.toHaveBeenCalled();
    await browser.enterPassword('open sesame');
    await browser.visit('/');
    expect(proxy).toHaveBeenCalledOnce();
  });
});

describe('a shared cache', () => {
  const rules = { '/admin/*': { password: true } } as const;

  it('never keeps an answer from behind the lock', async () => {
    const proxy = () =>
      new Response('mine', { headers: { 'cache-control': 'public, s-maxage=60', 'cdn-cache-control': 'max-age=60' } });
    for (const browser of [openBrowser({ rules }), openBrowser({ rules, proxy })]) {
      const locked = await browser.visit('/admin');
      const refused = await browser.visit('/admin', { headers: { 'sec-fetch-dest': 'empty' } });
      const opened = await browser.enterPassword('open sesame');
      const through = await browser.visit('/admin');
      for (const { headers } of [locked, refused, opened, through]) {
        expect(headers.get('cache-control')).toBe('private, no-store');
        expect(headers.get('cdn-cache-control')).toBe('no-store');
        expect(headers.get('surrogate-control')).toBe('no-store');
      }
    }
  });

  it('keeps open pages as Next made them', async () => {
    expect((await openBrowser({ rules }).visit('/about')).headers.get('cache-control')).toBeNull();
  });

  it('lets browsers keep locked scripts, because their names change with the content', async () => {
    const browser = openBrowser({ rules: { '/*': { password: true } } });
    await browser.enterPassword('open sesame');
    const script = () => browser.visit('/_next/static/chunks/a.js', { headers: { 'sec-fetch-dest': 'script' } });
    expect((await script()).headers.get('cache-control')).toBe('private, no-store');
    vi.stubEnv('NODE_ENV', 'production');
    browser.jar.set('__Host-kars-id-unlocked', browser.jar.get('kars-id-unlocked')!);
    expect((await script()).headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    browser.jar.clear();
    expect((await script()).headers.get('cache-control')).toBe('private, no-store');
  });
});

describe('a missing setting', () => {
  it.each(['KARS_ID_CLIENT_ID', 'KARS_ID_CLIENT_SECRET', 'KARS_ID_APP_URL', 'KARS_ID_COOKIE_SECRET'])(
    'keeps the site locked without %s',
    async (name) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.stubEnv(name, '');
      const answer = await openBrowser().visit('/');
      expect(answer.status).toBe(503);
      expect(await answer.text()).not.toContain(name);
      expect(log.mock.calls[0]?.[0]).toContain(name);
    }
  );

  it('keeps the page locked without a password', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('KARS_ID_PAGE_PASSWORD', '');
    const browser = openBrowser({ rules: { '/*': { password: true } } });
    expect((await browser.visit('/')).status).toBe(503);
    expect((await browser.enterPassword('')).status).toBe(503);
  });
});
