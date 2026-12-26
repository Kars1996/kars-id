import { errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey, type JWTVerifyOptions } from 'jose';

import { KarsIdError } from './errors.ts';

const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';
const CLOCK_TOLERANCE_S = 30;
const KEY_PROBLEMS = new Set([errors.JOSEError.code, errors.JWKSTimeout.code, errors.JWKSInvalid.code]);

/** `issuedAt` counts in seconds, like the `iat` of the ID token it ends. */
export type KarsLogout = { userId: string | null; sessionId: string | null; issuedAt: number };

export type TokenCheck = { issuer: string; clientId: string; keys: JWTVerifyGetKey };

type TokenKind = Pick<JWTVerifyOptions, 'typ' | 'requiredClaims' | 'maxTokenAge'>;

function badToken(reason: string, cause?: unknown) {
  return new KarsIdError('bad_token', reason, { cause });
}

async function verify(token: string, { issuer, clientId, keys }: TokenCheck, kind: TokenKind): Promise<JWTPayload> {
  try {
    const { payload } = await jwtVerify(token, keys, {
      ...kind,
      issuer,
      audience: clientId,
      clockTolerance: CLOCK_TOLERANCE_S
    });
    return payload;
  } catch (error) {
    if (!(error instanceof errors.JOSEError) || KEY_PROBLEMS.has(error.code)) throw error;
    throw badToken('KARS ID did not send this token.', error);
  }
}

export async function readLogoutToken(token: string, check: TokenCheck): Promise<KarsLogout> {
  const payload = await verify(token, check, {
    typ: 'logout+jwt',
    requiredClaims: ['iat', 'jti', 'events'],
    maxTokenAge: '5 minutes'
  });
  const events = payload.events;
  if (!events || typeof events !== 'object' || !(LOGOUT_EVENT in events)) {
    throw badToken('The token is not a logout token.');
  }
  // A nonce marks an ID token. The standard refuses it here, so nobody can replay one as a logout.
  if ('nonce' in payload) throw badToken('A logout token must not have a nonce.');
  const sessionId = typeof payload.sid === 'string' ? payload.sid : null;
  const userId = payload.sub ?? null;
  if (!sessionId && !userId) throw badToken('The logout token names nobody.');
  return { userId, sessionId, issuedAt: payload.iat! };
}

export async function readAdminToken(token: string, check: TokenCheck) {
  const { sub } = await verify(token, check, {
    typ: 'kars-admin+jwt',
    requiredClaims: ['exp', 'iat', 'sub'],
    maxTokenAge: '90 seconds'
  });
  return { userId: sub! };
}
