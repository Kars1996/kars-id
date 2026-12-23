import type { AuthContext } from 'better-auth';

const LONGEST_BROWSER_COOKIE_MS = 400 * 24 * 60 * 60 * 1000;

type KarsSignIn = { userId: string; sessionId: string };

function markOf(token: string) {
  return `kars-id:${token}`;
}

async function listTokens({ adapter, internalAdapter, options }: AuthContext, userId: string) {
  if (options.secondaryStorage && !options.session?.storeSessionInDatabase) {
    return (await internalAdapter.listSessions(userId)).map(({ token }) => token);
  }
  const where = [{ field: 'userId', value: userId }];
  // Without a limit, Better Auth reads only the first hundred.
  const limit = await adapter.count({ model: 'session', where });
  return (await adapter.findMany<{ token: string }>({ model: 'session', where, limit })).map(({ token }) => token);
}

export async function rememberSession({ internalAdapter }: AuthContext, token: string, signIn: KarsSignIn) {
  await internalAdapter.createVerificationValue({
    identifier: markOf(token),
    value: JSON.stringify(signIn),
    expiresAt: new Date(Date.now() + LONGEST_BROWSER_COOKIE_MS)
  });
}

export async function endSessions(context: AuthContext, ownerId: string, userId: string, sessionId: string | null) {
  const { internalAdapter } = context;
  const ended: string[] = [];
  for (const token of await listTokens(context, ownerId)) {
    const mark = await internalAdapter.findVerificationValue(markOf(token));
    if (!mark) continue;
    const signIn: KarsSignIn = JSON.parse(mark.value);
    if (signIn.userId === userId && (sessionId === null || signIn.sessionId === sessionId)) ended.push(token);
  }
  if (ended.length === 0) return;
  await internalAdapter.deleteSessions(ended);
  for (const token of ended) await internalAdapter.deleteVerificationByIdentifier(markOf(token));
}
