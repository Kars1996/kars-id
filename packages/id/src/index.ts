import { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose';
import * as oidc from 'openid-client';

import { discoveryUrl, isLocal } from './address.ts';
import { KarsIdError } from './errors.ts';
import { readAdminToken, readLogoutToken, type TokenCheck } from './tokens.ts';
import { toKarsUser, type KarsUser } from './user.ts';

export { discoveryUrl } from './address.ts';
export { KarsIdError, type KarsIdErrorCode } from './errors.ts';
export type { KarsLogout } from './tokens.ts';
export type { KarsUser } from './user.ts';

export type KarsIdOptions = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  issuer?: string;
  /** Asked for on top of `openid profile email`, such as `role`. An admin has to allow each one for the app. */
  scopes?: string[];
};

export type KarsAttempt = { state: string; nonce: string; verifier: string };

export type KarsSignIn = {
  user: KarsUser;
  accessToken: string;
  expiresAt: number;
  sessionId: string | null;
};

const TIMEOUT_S = 5;
const FALLBACK_LIFETIME_S = 60 * 60;
const REFUSED = new Set([400, 401, 403]);
const GATEWAY_DOWN = new Set([502, 503, 504]);
const OUTAGES = new Set(['server_error', 'temporarily_unavailable']);

function refusalStatus(error: unknown) {
  if (error instanceof oidc.WWWAuthenticateChallengeError) return error.status;
  if (error instanceof oidc.ResponseBodyError) return error.status;
  if (error instanceof oidc.ClientError && error.cause instanceof Response) return error.cause.status;
  return null;
}

function hadNoAnswer(error: unknown) {
  if (error instanceof oidc.ClientError && error.code === 'OAUTH_TIMEOUT') return true;
  return error instanceof TypeError || GATEWAY_DOWN.has(refusalStatus(error) ?? 0);
}

function unreachable(cause: unknown): never {
  throw new KarsIdError('unreachable', 'KARS ID did not answer.', { cause });
}

export function createKarsId({ clientId, clientSecret, redirectUri, issuer, scopes = [] }: KarsIdOptions) {
  const address = discoveryUrl(issuer);
  let found: Promise<oidc.Configuration> | undefined;
  let keys: JWTVerifyGetKey | undefined;

  async function discover() {
    const config = await oidc.discovery(address, clientId, clientSecret, oidc.ClientSecretBasic(clientSecret), {
      execute: isLocal(address) ? [oidc.allowInsecureRequests] : [],
      timeout: TIMEOUT_S
    });
    const announced = config.serverMetadata().issuer;
    if (new URL(announced).origin !== address.origin) {
      throw new Error(`${address.origin} says it is ${announced}. Check BETTER_AUTH_URL there.`);
    }
    return config;
  }

  function configure() {
    found ??= discover().catch((error: unknown) => {
      found = undefined;
      throw error;
    });
    return found;
  }

  async function start({ signUp = false } = {}): Promise<{ url: string; attempt: KarsAttempt }> {
    const config = await configure();
    const attempt = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier()
    };
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri,
      scope: ['openid', 'profile', 'email', ...scopes].join(' '),
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
      code_challenge_method: 'S256',
      ...(signUp ? { prompt: 'create' } : {})
    });
    return { url: url.href, attempt };
  }

  async function finish(search: string, attempt: KarsAttempt): Promise<KarsSignIn> {
    const config = await configure();
    const callback = new URL(redirectUri);
    callback.search = search;
    if (callback.searchParams.get('state') !== attempt.state) {
      throw new KarsIdError('expired', 'This sign-in does not belong to this browser.');
    }
    try {
      const tokens = await oidc.authorizationCodeGrant(config, callback, {
        pkceCodeVerifier: attempt.verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        idTokenExpected: true
      });
      const claims = tokens.claims()!;
      const profile = await oidc.fetchUserInfo(config, tokens.access_token, claims.sub);
      return {
        user: toKarsUser(profile),
        accessToken: tokens.access_token,
        expiresAt: Date.now() + (tokens.expiresIn() ?? FALLBACK_LIFETIME_S) * 1000,
        sessionId: typeof claims.sid === 'string' ? claims.sid : null
      };
    } catch (error) {
      if (error instanceof oidc.AuthorizationResponseError && OUTAGES.has(error.error)) throw error;
      if (error instanceof oidc.AuthorizationResponseError || refusalStatus(error) === 403) {
        throw new KarsIdError('denied', 'KARS ID did not let this person in.', { cause: error });
      }
      if (error instanceof oidc.ResponseBodyError && error.error === 'invalid_grant') {
        throw new KarsIdError('expired', 'This sign-in is too old.', { cause: error });
      }
      throw error;
    }
  }

  async function getUser(accessToken: string, userId: string): Promise<KarsUser | null> {
    const config = await configure().catch(unreachable);
    try {
      return toKarsUser(await oidc.fetchUserInfo(config, accessToken, userId));
    } catch (error) {
      const status = refusalStatus(error);
      if (status !== null && REFUSED.has(status)) return null;
      if (hadNoAnswer(error)) unreachable(error);
      throw error;
    }
  }

  async function tokenCheck(): Promise<TokenCheck> {
    const { issuer: announced, jwks_uri: jwksUri } = (await configure()).serverMetadata();
    if (!jwksUri) throw new Error('KARS ID does not publish its keys.');
    keys ??= createRemoteJWKSet(new URL(jwksUri));
    return { issuer: announced, clientId, keys };
  }

  async function readLogout(token: string) {
    return readLogoutToken(token, await tokenCheck());
  }

  async function readAdmin(token: string) {
    return readAdminToken(token, await tokenCheck());
  }

  return { start, finish, getUser, readLogout, readAdmin };
}

export type KarsId = ReturnType<typeof createKarsId>;
