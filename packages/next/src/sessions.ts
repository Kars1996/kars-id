import { createKarsId, type KarsId } from '@kars/id';

import type { KarsSession } from './cookies.ts';
import { ROUTES } from './settings.ts';

const CHECK_EVERY_MS = 5 * 60 * 1000;
const PAUSE_MS = 60 * 1000;

function createSessions() {
  let kars: KarsId | undefined;
  let pausedUntil = 0;
  const running = new Map<string, Promise<KarsSession | null>>();
  const answers = new Map<string, { session: KarsSession | null; expiresAt: number }>();

  function connect() {
    kars ??= createKarsId({
      clientId: process.env.KARS_ID_CLIENT_ID!,
      clientSecret: process.env.KARS_ID_CLIENT_SECRET!,
      redirectUri: `${process.env.KARS_ID_APP_URL!.replace(/\/$/, '')}${ROUTES}/callback`
    });
    return kars;
  }

  function newest(saved: KarsSession) {
    const known = answers.get(saved.accessToken)?.session;
    if (known === null) return null;
    return known && known.checkedAt > saved.checkedAt ? known : saved;
  }

  function remember(token: string, session: KarsSession | null, expiresAt: number) {
    for (const [other, answer] of answers) if (answer.expiresAt < Date.now()) answers.delete(other);
    answers.set(token, { session, expiresAt });
  }

  async function ask(session: KarsSession) {
    try {
      const user = await connect().getUser(session.accessToken, session.user.id);
      const checked = user && { ...session, user, checkedAt: Date.now() };
      remember(session.accessToken, checked, session.expiresAt);
      return checked;
    } catch (error) {
      // KARS ID is down. The session still ends with its access token, within the hour.
      console.warn('[kars-id] Could not check a session.', error);
      pausedUntil = Date.now() + PAUSE_MS;
      return session;
    }
  }

  async function recheck(saved: KarsSession) {
    const session = newest(saved);
    if (!session || Date.now() - session.checkedAt < CHECK_EVERY_MS || Date.now() < pausedUntil) return session;
    const token = session.accessToken;
    const check = running.get(token) ?? ask(session).finally(() => running.delete(token));
    running.set(token, check);
    return check;
  }

  return { connect, recheck };
}

const SHARED = Symbol.for('@kars/id-next');
const shared: typeof globalThis & { [SHARED]?: ReturnType<typeof createSessions> } = globalThis;

/** Next bundles the proxy apart from the pages. A global lets one check count for both. */
export function getSessions() {
  return (shared[SHARED] ??= createSessions());
}
