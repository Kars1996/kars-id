import { jwtVerify, type JWTVerifyGetKey } from 'jose';

const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

export type KarsLogout = { userId: string | null; sessionId: string | null };

type LogoutCheck = { issuer: string; clientId: string; keys: JWTVerifyGetKey };

export async function readLogoutToken(token: string, { issuer, clientId, keys }: LogoutCheck): Promise<KarsLogout> {
  const { payload } = await jwtVerify(token, keys, {
    issuer,
    audience: clientId,
    typ: 'logout+jwt',
    requiredClaims: ['iat', 'jti', 'events'],
    maxTokenAge: '5 minutes'
  });
  const events = payload.events;
  if (!events || typeof events !== 'object' || !(LOGOUT_EVENT in events)) {
    throw new Error('The token is not a logout token.');
  }
  // A nonce marks an ID token. The standard refuses it here, so nobody can replay one as a logout.
  if ('nonce' in payload) throw new Error('A logout token must not have a nonce.');
  const sessionId = typeof payload.sid === 'string' ? payload.sid : null;
  const userId = payload.sub ?? null;
  if (!sessionId && !userId) throw new Error('The logout token names nobody.');
  return { userId, sessionId };
}
