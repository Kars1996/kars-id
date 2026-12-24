import { KarsIdError, type KarsUser } from '@kars/id';
import { cookies } from 'next/headers.js';
import nextPackage from 'next/package.json' with { type: 'json' };
import { NextResponse, type NextRequest } from 'next/server.js';

import {
  ATTEMPT_LIFETIME_S,
  UNLOCK_LIFETIME_S,
  attemptCookie,
  cookieLine,
  cookieNames,
  cookieSecret,
  isUnlocked,
  openAttempt,
  openSession,
  sealAttempt,
  sealSession,
  signUnlock,
  type KarsSession
} from './cookies.ts';
import { LockedError } from './errors.ts';
import { checkNext } from './next-version.ts';
import { noticePage, passwordPage } from './pages.ts';
import { createTryLimit, isSame } from './password.ts';
import { cleanPath, readRules, type KarsRule } from './rules.ts';
import { getSessions } from './sessions.ts';
import { ACCESS_ENV, PASSWORD_ENV, ROUTES, missing } from './settings.ts';

export type { KarsUser } from '@kars/id';
export type { KarsRule } from './rules.ts';
export { LockedError, type LockedErrorCode } from './errors.ts';

export type WithKarsIdOptions = {
  public?: string[];
  rules?: Record<string, KarsRule>;
  proxy?: (request: NextRequest) => Response | undefined | Promise<Response | undefined>;
};

const OPEN_ATTEMPTS = 3;
const LONGEST_RETURN = 1000;
// Browsers drop a longer cookie without a word, and the sign-in would start over for ever.
const LONGEST_COOKIE = 4096;
const LONGEST_SESSION_MS = 60 * 60 * 1000;
const KEEP_IN_BROWSER = 'private, max-age=31536000, immutable';
const CDN_HEADERS = [
  'cdn-cache-control',
  'cloudflare-cdn-cache-control',
  'netlify-cdn-cache-control',
  'surrogate-control',
  'vercel-cdn-cache-control'
];

function isPageVisit({ method, headers }: NextRequest) {
  if (method !== 'GET' && method !== 'HEAD') return false;
  const target = headers.get('sec-fetch-dest');
  return target ? target === 'document' : (headers.get('accept') ?? '').includes('text/html');
}

function visitorOf({ headers }: NextRequest) {
  const forwarded = headers.get('cf-connecting-ip') ?? headers.get('x-forwarded-for');
  return forwarded?.split(',')[0]?.trim() || 'unknown';
}

function signInProblem(error: unknown) {
  const code = error instanceof KarsIdError ? error.code : null;
  if (code === 'denied') return { title: 'You can’t open this site', status: 403 };
  if (code === 'expired') return { title: 'That sign-in ran out', status: 400 };
  console.error('[kars-id] The sign-in failed.', error);
  return { title: 'KARS ID isn’t answering', status: 502 };
}

/** With a base path and a language, Next hands over `/nl/docs/nl/page` and finds no base path in it. */
function repairAddress({ nextUrl }: NextRequest) {
  if (nextUrl.basePath || !nextUrl.locale) return;
  const { origin, pathname, search } = nextUrl;
  const rest = nextUrl.clone();
  rest.href = origin + pathname + search;
  if (rest.basePath) nextUrl.href = origin + pathname + search;
}

/** The headers of some responses are frozen. */
function copyOf(response: Response) {
  return new NextResponse(response.body, response);
}

function addCookies(response: Response, lines: string[]) {
  const copy = copyOf(response);
  for (const line of lines) copy.headers.append('set-cookie', line);
  return copy;
}

/** Next marks a static page for shared caches, which would hand it to people outside the lock. */
function keepPrivate(response: Response, path: string) {
  const isThrough = response.headers.has('x-middleware-next');
  const isBuildFile = process.env.NODE_ENV === 'production' && path.startsWith('/_next/static/');
  const copy = copyOf(response);
  for (const name of CDN_HEADERS) copy.headers.set(name, 'no-store');
  copy.headers.set('x-accel-expires', '0');
  copy.headers.set('cache-control', isThrough && isBuildFile ? KEEP_IN_BROWSER : 'private, no-store');
  return copy;
}

async function hasPassword(cookie: { value: string } | undefined) {
  const secret = cookieSecret();
  const password = process.env.KARS_ID_PAGE_PASSWORD;
  return Boolean(secret && password && (await isUnlocked(cookie?.value, password, secret)));
}

export function withKarsId({ public: open = [], rules = { '/*': { access: true } }, proxy }: WithKarsIdOptions = {}) {
  checkNext(nextPackage.version);
  const findRule = readRules(open, rules);
  const takeTry = createTryLimit();
  const { connect, recheck, end } = getSessions();
  const warned = new Set<string>();

  function refuseWithout(names: string[]) {
    const gaps = missing(names).join(', ');
    if (!gaps) return null;
    if (!warned.has(gaps)) {
      warned.add(gaps);
      const note = gaps.includes('COOKIE_SECRET') ? ' The cookie secret needs 32 characters.' : '';
      console.error(`[kars-id] Pages stay locked. Missing: ${gaps}.${note}`);
    }
    return noticePage({ title: 'This page is locked', status: 503 });
  }

  function linkTo(request: NextRequest, path: string) {
    return `${request.nextUrl.basePath}${ROUTES}${path}`;
  }

  function safeReturn(request: NextRequest, to: unknown) {
    const { origin, basePath } = request.nextUrl;
    const home = basePath || '/';
    if (typeof to !== 'string' || !to.startsWith('/')) return home;
    // Two slashes at the front would name another site.
    const path = to.replace(/^[/\\]+/, '/');
    const url = URL.canParse(path, origin) ? new URL(path, origin) : null;
    if (url?.origin !== origin) return home;
    const page = request.nextUrl.clone();
    page.href = url.href;
    if (cleanPath(page.pathname)?.startsWith(`${ROUTES}/`)) return home;
    const back = url.pathname.replace(/^\/+/, '/') + url.search;
    return back.length > LONGEST_RETURN ? home : back;
  }

  function currentPage(request: NextRequest) {
    // `nextUrl.pathname` has no base path or language. Its `href` has both.
    const { pathname, search } = new URL(request.nextUrl.href);
    return safeReturn(request, pathname + search);
  }

  function goTo(request: NextRequest, path: string) {
    return NextResponse.redirect(new URL(path, request.nextUrl.origin), 303);
  }

  async function signIn(request: NextRequest, returnTo: string) {
    try {
      const { url, attempt } = await connect().start();
      const saved = await sealAttempt({ ...attempt, returnTo }, cookieSecret()!);
      const attempts = request.cookies.getAll().filter(({ name }) => name.startsWith(cookieNames.attempts));
      return addCookies(NextResponse.redirect(url, 303), [
        // Browsers send the oldest cookie first.
        ...attempts.slice(0, 1 - OPEN_ATTEMPTS).map(({ name }) => cookieLine(name, '', 0)),
        cookieLine(await attemptCookie(attempt.state), saved, ATTEMPT_LIFETIME_S)
      ]);
    } catch (error) {
      console.error('[kars-id] KARS ID did not answer.', error);
      return noticePage({
        title: 'KARS ID isn’t answering',
        status: 502,
        link: signInLink(request, 'Try again', returnTo)
      });
    }
  }

  function signInLink(request: NextRequest, label: string, returnTo: string) {
    const to = new URLSearchParams({ to: returnTo });
    return { label, href: `${linkTo(request, '/sign-in')}?${to}` };
  }

  async function finishSignIn(request: NextRequest) {
    const secret = cookieSecret()!;
    const name = await attemptCookie(request.nextUrl.searchParams.get('state') ?? '');
    const attempt = await openAttempt(request.cookies.get(name)?.value, secret);
    const forget = cookieLine(name, '', 0);
    const returnTo = attempt?.returnTo ?? safeReturn(request, null);
    try {
      if (!attempt) throw new KarsIdError('expired', 'No sign-in is open in this browser.');
      const { sessionId: _, ...signedIn } = await connect().finish(request.nextUrl.search, attempt);
      const expiresAt = Math.min(signedIn.expiresAt, Date.now() + LONGEST_SESSION_MS);
      const line = await sessionCookie({ ...signedIn, expiresAt, checkedAt: Date.now() }, secret);
      return line ? addCookies(goTo(request, returnTo), [forget, line]) : addCookies(tooManyTeams(), [forget]);
    } catch (error) {
      const link = signInLink(request, 'Try again', returnTo);
      return addCookies(noticePage({ ...signInProblem(error), link }), [forget]);
    }
  }

  async function sessionCookie(session: KarsSession, secret: string) {
    const lifetime = Math.floor((session.expiresAt - Date.now()) / 1000);
    const line = cookieLine(cookieNames.session, await sealSession(session, secret), lifetime);
    return line.length > LONGEST_COOKIE ? null : line;
  }

  function tooManyTeams() {
    console.error('[kars-id] Someone has too many teams for a cookie, so they cannot sign in.');
    return noticePage({ title: 'You’re on too many teams to open this site', status: 403 });
  }

  async function unlock(request: NextRequest) {
    const form = await request.formData().catch(() => null);
    const returnTo = safeReturn(request, form?.get('to'));
    const action = linkTo(request, '/unlock');
    const giveBack = takeTry(visitorOf(request));
    if (!giveBack) {
      const problem = 'Too many tries. Wait a minute.';
      return passwordPage({ action, returnTo, problem, status: 429 });
    }
    const password = process.env.KARS_ID_PAGE_PASSWORD!;
    if (!(await isSame(String(form?.get('password') ?? ''), password))) {
      return passwordPage({ action, returnTo, problem: 'Wrong password.' });
    }
    giveBack();
    return addCookies(goTo(request, returnTo), [
      cookieLine(cookieNames.unlocked, await signUnlock(password, cookieSecret()!), UNLOCK_LIFETIME_S)
    ]);
  }

  async function handleRoute(request: NextRequest, path: string) {
    if (path === `${ROUTES}/unlock` && request.method === 'POST') {
      return refuseWithout(PASSWORD_ENV) ?? unlock(request);
    }
    if (path === `${ROUTES}/sign-out` && request.method === 'POST') {
      const session = await openSession(request.cookies.get(cookieNames.session)?.value, cookieSecret() ?? '');
      if (session) end(session);
      const page = noticePage({
        title: 'You’re signed out',
        status: 200,
        link: signInLink(request, 'Sign in', safeReturn(request, null))
      });
      return addCookies(page, [cookieLine(cookieNames.session, '', 0), cookieLine(cookieNames.unlocked, '', 0)]);
    }
    if (path === `${ROUTES}/sign-in` && request.method === 'GET') {
      const returnTo = safeReturn(request, request.nextUrl.searchParams.get('to'));
      return refuseWithout(ACCESS_ENV) ?? signIn(request, returnTo);
    }
    if (path === `${ROUTES}/callback` && request.method === 'GET') {
      return refuseWithout(ACCESS_ENV) ?? finishSignIn(request);
    }
    return new Response(null, { status: 404 });
  }

  async function pass(request: NextRequest, newCookies: string[] = []) {
    const response = (await proxy?.(request)) ?? NextResponse.next({ request: { headers: request.headers } });
    return newCookies.length > 0 ? addCookies(response, newCookies) : response;
  }

  async function checkPassword(request: NextRequest) {
    const refused = refuseWithout(PASSWORD_ENV);
    if (refused) return refused;
    if (await hasPassword(request.cookies.get(cookieNames.unlocked))) return pass(request);
    if (!isPageVisit(request)) return Response.json({ error: 'Locked.' }, { status: 401 });
    return passwordPage({ action: linkTo(request, '/unlock'), returnTo: currentPage(request) });
  }

  async function checkPerson(request: NextRequest, team: string | null) {
    const refused = refuseWithout(ACCESS_ENV);
    if (refused) return refused;
    const secret = cookieSecret()!;
    const saved = await openSession(request.cookies.get(cookieNames.session)?.value, secret);
    const session = saved && (await recheck(saved));
    if (!session) {
      if (!isPageVisit(request)) return Response.json({ error: 'Sign in.' }, { status: 401 });
      return signIn(request, currentPage(request));
    }
    if (team !== null && !session.user.teams.includes(team)) {
      if (!isPageVisit(request)) return Response.json({ error: 'No access.' }, { status: 403 });
      return noticePage({ title: 'You can’t open this page', status: 403 });
    }
    if (session === saved) return pass(request);
    const line = await sessionCookie(session, secret);
    if (!line) return tooManyTeams();
    // The page that renders now must read the new answer too, not only the next request.
    request.cookies.set(cookieNames.session, line.slice(line.indexOf('=') + 1, line.indexOf(';')));
    return pass(request, [line]);
  }

  return async function karsIdProxy(request: NextRequest): Promise<Response> {
    repairAddress(request);
    const path = cleanPath(request.nextUrl.pathname);
    if (path === null) return new Response(null, { status: 400 });
    // With `skipProxyUrlNormalize`, Next does not say which page this data is for.
    if (path.startsWith('/_next/data/')) return new Response(null, { status: 404 });
    if (path.startsWith(`${ROUTES}/`)) return keepPrivate(await handleRoute(request, path), path);
    const rule = findRule(path);
    if (!rule) return pass(request);
    const response = rule.password ? await checkPassword(request) : await checkPerson(request, rule.team ?? null);
    return keepPrivate(response, path);
  };
}

export async function getKarsUser(): Promise<KarsUser | null> {
  // Read the cookies first. A build has no secret, and Next must not save the page as signed out.
  const token = (await cookies()).get(cookieNames.session)?.value;
  if (missing(ACCESS_ENV).length > 0) return null;
  const saved = await openSession(token, cookieSecret()!);
  const session = saved && (await getSessions().recheck(saved));
  return session?.user ?? null;
}

export async function requireKarsUser({ team }: { team?: string } = {}): Promise<KarsUser> {
  const user = await getKarsUser();
  if (!user) throw new LockedError('signed_out', 'Sign in with KARS ID first.');
  if (team !== undefined && !user.teams.includes(team)) {
    throw new LockedError('wrong_team', `This needs the team ${team}.`);
  }
  return user;
}

export async function requirePagePassword(): Promise<void> {
  if (!(await hasPassword((await cookies()).get(cookieNames.unlocked)))) {
    throw new LockedError('locked', 'Enter the page password first.');
  }
}
