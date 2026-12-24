import { EncryptJWT, SignJWT, base64url, jwtDecrypt, jwtVerify } from 'jose';

import type { KarsAttempt, KarsSignIn } from '@kars/id';

export type KarsSession = Omit<KarsSignIn, 'sessionId'> & { checkedAt: number };
export type SavedAttempt = KarsAttempt & { returnTo: string };

const MIN_SECRET = 32;
const UNLOCKED_FOR = '30 days';

export const ATTEMPT_LIFETIME_S = 10 * 60;
export const UNLOCK_LIFETIME_S = 30 * 24 * 60 * 60;

function cookieName(name: string) {
  // Browsers refuse a __Host- cookie from a subdomain or over http, so no other site can plant one.
  return `${process.env.NODE_ENV === 'production' ? '__Host-' : ''}kars-id-${name}`;
}

export const cookieNames = {
  get session() {
    return cookieName('session');
  },
  get attempts() {
    return cookieName('attempt-');
  },
  get unlocked() {
    return cookieName('unlocked');
  }
};

export async function attemptCookie(state: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state));
  return cookieNames.attempts + base64url.encode(new Uint8Array(digest)).slice(0, 16);
}

export function cookieLine(name: string, value: string, maxAge: number) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

export function cookieSecret() {
  const secret = process.env.KARS_ID_COOKIE_SECRET;
  return secret && secret.length >= MIN_SECRET ? secret : null;
}

async function deriveKey(purpose: string, secret: string) {
  const bytes = new TextEncoder().encode(JSON.stringify([purpose, secret]));
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

async function seal(purpose: string, value: object, secret: string, lifetimeS: number) {
  return new EncryptJWT({ value })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setExpirationTime(`${Math.ceil(lifetimeS)} seconds`)
    .encrypt(await deriveKey(purpose, secret));
}

async function unseal<T>(purpose: string, token: string | undefined, secret: string) {
  if (!token) return null;
  try {
    const key = await deriveKey(purpose, secret);
    const { payload } = await jwtDecrypt<{ value: T }>(token, key);
    return payload.value;
  } catch {
    return null;
  }
}

// Two apps may share a cookie secret. A sign-in to one must not open the other.
function forThisApp(purpose: string) {
  return JSON.stringify([purpose, process.env.KARS_ID_CLIENT_ID]);
}

export function sealSession(session: KarsSession, secret: string) {
  return seal(forThisApp('session'), session, secret, (session.expiresAt - Date.now()) / 1000);
}

export function openSession(token: string | undefined, secret: string) {
  return unseal<KarsSession>(forThisApp('session'), token, secret);
}

export function sealAttempt(attempt: SavedAttempt, secret: string) {
  return seal(forThisApp('attempt'), attempt, secret, ATTEMPT_LIFETIME_S);
}

export function openAttempt(token: string | undefined, secret: string) {
  return unseal<SavedAttempt>(forThisApp('attempt'), token, secret);
}

// The password is part of the key. A new password then locks everyone out again.
function unlockKey(password: string, secret: string) {
  return deriveKey('unlocked', JSON.stringify([secret, password]));
}

export async function signUnlock(password: string, secret: string) {
  return new SignJWT()
    .setProtectedHeader({ alg: 'HS256' })
    .setExpirationTime(UNLOCKED_FOR)
    .sign(await unlockKey(password, secret));
}

export async function isUnlocked(token: string | undefined, password: string, secret: string) {
  if (!token) return false;
  try {
    await jwtVerify(token, await unlockKey(password, secret), { algorithms: ['HS256'] });
    return true;
  } catch {
    return false;
  }
}
