import { KarsIdError, createKarsId, type KarsId, type KarsUser } from '@kars/id';
import { cookies } from 'next/headers.js';
import nextPackage from 'next/package.json' with { type: 'json' };
import { NextResponse, type NextRequest } from 'next/server.js';

import {
  ATTEMPT_LIFETIME_S,
  UNLOCK_LIFETIME_S,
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
import { noticePage, passwordPage } from './pages.ts';
import { createTryLimit, isSame } from './password.ts';
import { cleanPath, readRules, type KarsRule } from './rules.ts';

export type { KarsUser } from '@kars/id';
export type { KarsRule } from './rules.ts';
export { LockedError, type LockedErrorCode } from './errors.ts';

export type WithKarsIdOptions = {
  public?: string[];
  rules?: Record<string, KarsRule>;
  proxy?: (request: NextRequest) => Response | undefined | Promise<Response | undefined>;
};

const ROUTES = '/kars-id';
const CHECK_EVERY_MS = 5 * 60 * 1000;
// Older versions let a visitor skip the proxy with one header (CVE-2025-29927).
const OLDEST_NEXT = [15, 2, 3];

const ACCESS_ENV = ['KARS_ID_CLIENT_ID', 'KARS_ID_CLIENT_SECRET', 'KARS_ID_APP_URL', 'KARS_ID_COOKIE_SECRET'];
const PASSWORD_ENV = ['KARS_ID_PAGE_PASSWORD', 'KARS_ID_COOKIE_SECRET'];

function checkNext(version: string) {
  const parts = version.split(/[.-]/).map(Number);
  const different = OLDEST_NEXT.findIndex((part, index) => parts[index] !== part);
  if (different !== -1 && !(parts[different]! > OLDEST_NEXT[different]!)) {
    throw new Error(`@kars/id-next needs Next ${OLDEST_NEXT.join('.')} or later, not ${version}.`);
  }
}

function missing(names: string[]) {
  return names.filter((name) => (name === 'KARS_ID_COOKIE_SECRET' ? !cookieSecret() : !process.env[name]));
}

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

function addCookies(response: Response, lines: string[]) {
  // The headers of some responses are frozen, so the cookies go on a copy.
  const copy = new NextResponse(response.body, response);
  for (const line of lines) copy.headers.append('set-cookie', line);
  return copy;
}

export function withKarsId({ public: open = [], rules = { '/*': { access: true } }, proxy }: WithKarsIdOptions = {}) {
  checkNext(nextPackage.version);
  const findRule = readRules(open, rules);
  const limit = createTryLimit();
  const warned = new Set<string>();
  let kars: KarsId | undefined;

  function connect() {
    kars ??= createKarsId({
      clientId: process.env.KARS_ID_CLIENT_ID!,
      clientSecret: process.env.KARS_ID_CLIENT_SECRET!,
      redirectUri: `${process.env.KARS_ID_APP_URL!.replace(/\/$/, '')}${ROUTES}/callback`
    });
    return kars;
  }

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
    if (typeof to !== 'string' || !to.startsWith('/')) return '/';
    const { origin } = request.nextUrl;
    const url = URL.canParse(to, origin) ? new URL(to, origin) : null;
    if (url?.origin !== origin || url.pathname.startsWith(`${ROUTES}/`)) return '/';
    // Two slashes at the front would name another site.
    return url.pathname.replace(/^\/{2,}/, '/') + url.search;
  }

  function goTo(request: NextRequest, path: string) {
    const target = request.nextUrl.clone();
    const { pathname, search } = new URL(path, target.origin);
    target.pathname = pathname;
    target.search = search;
    return NextResponse.redirect(target, 303);
  }

  async function signIn(request: NextRequest, returnTo: string) {
    try {
      const { url, attempt } = await connect().start();
      const saved = await sealAttempt({ ...attempt, returnTo }, cookieSecret()!);
      return addCookies(NextResponse.redirect(url, 303), [cookieLine(cookieNames.attempt, saved, ATTEMPT_LIFETIME_S)]);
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
    const attempt = await openAttempt(request.cookies.get(cookieNames.attempt)?.value, secret);
    const forget = cookieLine(cookieNames.attempt, '', 0);
    const returnTo = attempt?.returnTo ?? '/';
    try {
      if (!attempt) throw new KarsIdError('expired', 'No sign-in is open in this browser.');
      const { sessionId: _, ...signedIn } = await connect().finish(request.nextUrl.search, attempt);
      return addCookies(goTo(request, returnTo), [
        forget,
        await sessionCookie({ ...signedIn, checkedAt: Date.now() }, secret)
      ]);
    } catch (error) {
      const link = signInLink(request, 'Try again', returnTo);
      return addCookies(noticePage({ ...signInProblem(error), link }), [forget]);
    }
  }

  async function sessionCookie(session: KarsSession, secret: string) {
    const lifetime = Math.floor((session.expiresAt - Date.now()) / 1000);
    return cookieLine(cookieNames.session, await sealSession(session, secret), lifetime);
  }

  async function unlock(request: NextRequest) {
    const form = await request.formData().catch(() => null);
    const returnTo = safeReturn(request, form?.get('to'));
    const action = linkTo(request, '/unlock');
    const visitor = visitorOf(request);
    if (limit.isFull(visitor)) {
      const problem = 'Too many tries. Wait a minute.';
      return passwordPage({ action, returnTo, problem, status: 429 });
    }
    const password = process.env.KARS_ID_PAGE_PASSWORD!;
    if (!(await isSame(String(form?.get('password') ?? ''), password))) {
      limit.countWrong(visitor);
      return passwordPage({ action, returnTo, problem: 'Wrong password.' });
    }
    return addCookies(goTo(request, returnTo), [
      cookieLine(cookieNames.unlocked, await signUnlock(password, cookieSecret()!), UNLOCK_LIFETIME_S)
    ]);
  }

  async function handleRoute(request: NextRequest, path: string) {
    if (path === `${ROUTES}/unlock` && request.method === 'POST') {
      return refuseWithout(PASSWORD_ENV) ?? unlock(request);
    }
    if (path === `${ROUTES}/sign-out` && request.method === 'POST') {
      const page = noticePage({
        title: 'You’re signed out',
        status: 200,
        link: signInLink(request, 'Sign in', '/')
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
    const token = request.cookies.get(cookieNames.unlocked)?.value;
    if (await isUnlocked(token, process.env.KARS_ID_PAGE_PASSWORD!, cookieSecret()!)) {
      return pass(request);
    }
    if (!isPageVisit(request)) return Response.json({ error: 'Locked.' }, { status: 401 });
    const returnTo = request.nextUrl.pathname + request.nextUrl.search;
    return passwordPage({ action: linkTo(request, '/unlock'), returnTo });
  }

  async function recheck(session: KarsSession) {
    if (Date.now() - session.checkedAt < CHECK_EVERY_MS) return session;
    try {
      const user = await connect().getUser(session.accessToken, session.user.id);
      return user && { ...session, user, checkedAt: Date.now() };
    } catch (error) {
      // KARS ID is down. The session still ends with its access token, within the hour.
      console.warn('[kars-id] Could not check a session.', error);
      return session;
    }
  }

  async function checkPerson(request: NextRequest, team: string | null) {
    const refused = refuseWithout(ACCESS_ENV);
    if (refused) return refused;
    const secret = cookieSecret()!;
    const saved = await openSession(request.cookies.get(cookieNames.session)?.value, secret);
    const session = saved && (await recheck(saved));
    if (!session) {
      if (!isPageVisit(request)) return Response.json({ error: 'Sign in.' }, { status: 401 });
      return signIn(request, request.nextUrl.pathname + request.nextUrl.search);
    }
    if (team !== null && !session.user.teams.includes(team)) {
      if (!isPageVisit(request)) return Response.json({ error: 'No access.' }, { status: 403 });
      return noticePage({ title: 'You can’t open this page', status: 403 });
    }
    if (session === saved) return pass(request);
    const line = await sessionCookie(session, secret);
    // The page that renders now must read the new answer too, not only the next request.
    request.cookies.set(cookieNames.session, line.slice(line.indexOf('=') + 1, line.indexOf(';')));
    return pass(request, [line]);
  }

  return async function karsIdProxy(request: NextRequest): Promise<Response> {
    const path = cleanPath(request.nextUrl.pathname);
    if (path === null) return new Response(null, { status: 400 });
    if (path.startsWith(`${ROUTES}/`)) return handleRoute(request, path);
    const rule = findRule(path);
    if (!rule) return pass(request);
    if ('password' in rule) return checkPassword(request);
    return checkPerson(request, 'team' in rule ? rule.team : null);
  };
}

export async function getKarsUser(): Promise<KarsUser | null> {
  // Read the cookies first. A build has no secret, and Next must not save the page as signed out.
  const token = (await cookies()).get(cookieNames.session)?.value;
  const secret = cookieSecret();
  if (!secret) return null;
  const session = await openSession(token, secret);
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
  const secret = cookieSecret();
  const password = process.env.KARS_ID_PAGE_PASSWORD;
  const token = (await cookies()).get(cookieNames.unlocked)?.value;
  if (!secret || !password || !(await isUnlocked(token, password, secret))) {
    throw new LockedError('locked', 'Enter the page password first.');
  }
}
