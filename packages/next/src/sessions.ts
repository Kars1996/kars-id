import { KarsIdError, createKarsId, type KarsId } from '@kars/id';

import type { KarsSession } from './cookies.ts';
import { ROUTES } from './settings.ts';

const CHECK_EVERY_MS = 5 * 60 * 1000;
const PAUSE_MS = 60 * 1000;

type Answer = { session: KarsSession | null; expiresAt: number; askAgainAt?: number };

function createSessions() {
  let kars: KarsId | undefined;
  let pausedUntil = 0;
  const running = new Map<string, Promise<KarsSession | null>>();
  const answers = new Map<string, Answer>();

  function connect() {
    kars ??= createKarsId({
      clientId: process.env.KARS_ID_CLIENT_ID!,
      clientSecret: process.env.KARS_ID_CLIENT_SECRET!,
      redirectUri: `${process.env.KARS_ID_APP_URL!.replace(/\/$/, '')}${ROUTES}/callback`
    });
    return kars;
  }

  function isOver(token: string) {
    return answers.get(token)?.session === null;
  }

  function newest(saved: KarsSession) {
    if (isOver(saved.accessToken)) return null;
    const known = answers.get(saved.accessToken)?.session;
    return known && known.checkedAt > saved.checkedAt ? known : saved;
  }

  function remember(token: string, answer: Answer) {
    for (const [other, { expiresAt }] of answers) if (expiresAt < Date.now()) answers.delete(other);
    if (!isOver(token)) answers.set(token, answer);
  }

  function end({ accessToken, expiresAt }: KarsSession) {
    remember(accessToken, { session: null, expiresAt });
  }

  async function ask(session: KarsSession) {
    const { accessToken, expiresAt } = session;
    try {
      const user = await connect().getUser(accessToken, session.user.id);
      const checked = user && { ...session, user, checkedAt: Date.now() };
      remember(accessToken, { session: checked, expiresAt });
      return checked;
    } catch (error) {
      console.warn('[kars-id] Could not check a session.', error);
      const askAgainAt = Date.now() + PAUSE_MS;
      if (error instanceof KarsIdError && error.code === 'unreachable') pausedUntil = askAgainAt;
      else remember(accessToken, { session, expiresAt, askAgainAt });
      return session;
    }
  }

  async function recheck(saved: KarsSession) {
    const session = newest(saved);
    const token = saved.accessToken;
    const askAgainAt = Math.max(pausedUntil, answers.get(token)?.askAgainAt ?? 0);
    if (!session || Date.now() - session.checkedAt < CHECK_EVERY_MS || Date.now() < askAgainAt) return session;
    const check = running.get(token) ?? ask(session).finally(() => running.delete(token));
    running.set(token, check);
    const checked = await check;
    return isOver(token) ? null : checked;
  }

  return { connect, recheck, end };
}

const SHARED = Symbol.for('@kars/id-next');
const shared: typeof globalThis & { [SHARED]?: ReturnType<typeof createSessions> } = globalThis;

/** Next bundles the proxy apart from the pages. A global lets one check count for both. */
export function getSessions() {
  return (shared[SHARED] ??= createSessions());
}
