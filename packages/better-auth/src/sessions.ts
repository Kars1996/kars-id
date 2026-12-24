import type { AuthContext } from 'better-auth';

const SLOWEST_SIGN_IN_MS = 10 * 60 * 1000;

type KarsSignIn = { userId: string; sessionId: string };
type KarsLogout = { userId: string; sessionId: string | null; issuedAt: number };
type AppSession = { token: string; expiresAt: Date };

function markOf(token: string) {
  return `kars-id:${token}`;
}

/** Without a `sessionId` the logout is for every session of that person. */
function logoutOf(userId: string, sessionId: string | null) {
  return `kars-id-ended:${userId}${sessionId === null ? '' : `:${sessionId}`}`;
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

async function end({ internalAdapter }: AuthContext, tokens: string[]) {
  if (tokens.length === 0) return;
  await internalAdapter.deleteSessions(tokens);
  for (const token of tokens) await internalAdapter.deleteVerificationByIdentifier(markOf(token));
}

export async function rememberSession(
  context: AuthContext,
  { token, expiresAt }: AppSession,
  { issuedAt, ...signIn }: KarsSignIn & { issuedAt: number }
) {
  const { internalAdapter } = context;
  await internalAdapter.createVerificationValue({
    identifier: markOf(token),
    value: JSON.stringify(signIn),
    expiresAt
  });
  for (const sessionId of [signIn.sessionId, null]) {
    const logout = await internalAdapter.findVerificationValue(logoutOf(signIn.userId, sessionId));
    if (logout && issuedAt <= Number(logout.value)) return end(context, [token]);
  }
}

export async function extendMark({ internalAdapter }: AuthContext, { token, expiresAt }: AppSession) {
  await internalAdapter.updateVerificationByIdentifier(markOf(token), { expiresAt });
}

/** A logout can arrive before its session has a mark. The sign-in then finds this and ends the session itself. */
export async function rememberLogout({ internalAdapter }: AuthContext, { userId, sessionId, issuedAt }: KarsLogout) {
  await internalAdapter.createVerificationValue({
    identifier: logoutOf(userId, sessionId),
    value: String(issuedAt),
    expiresAt: new Date(Date.now() + SLOWEST_SIGN_IN_MS)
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
  await end(context, ended);
}
