import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { KarsIdError, createKarsId, type KarsId } from '../src/index.ts';
import { startKarsId, type TestKarsId } from '@kars/test-server';

const REDIRECT = 'http://localhost:9999/callback';

let server: TestKarsId;
let kars: KarsId;
let app: { clientId: string; clientSecret: string };
let wren: Awaited<ReturnType<TestKarsId['addPerson']>>;

beforeAll(async () => {
  server = await startKarsId();
  wren = await server.addPerson('wren');
  server.teams.set(wren.email, ['core']);
  app = await server.addApp({ redirectUri: REDIRECT }, wren.cookie);
  kars = createKarsId({ ...app, redirectUri: REDIRECT, issuer: server.url });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

afterAll(() => server.stop());

describe('signing in', () => {
  it('returns the person and their teams', async () => {
    const { url, attempt } = await kars.start();
    const landed = await server.visit(url, wren.cookie);
    const { user, expiresAt } = await kars.finish(landed.search, attempt);
    expect(user).toMatchObject({ id: wren.id, name: 'wren', email: wren.email, teams: ['core'] });
    expect(expiresAt).toBeGreaterThan(Date.now());
  });

  it('returns the role only to an app that asks for it', async () => {
    const withRole = await server.addApp({ redirectUri: REDIRECT, scopes: ['role'] }, wren.cookie);
    async function readRole(scopes?: string[]) {
      const client = createKarsId({ ...withRole, redirectUri: REDIRECT, issuer: server.url, scopes });
      const { url, attempt } = await client.start();
      const landed = await server.visit(url, wren.cookie);
      return (await client.finish(landed.search, attempt)).user.role;
    }
    expect(await readRole()).toBeNull();
    expect(await readRole(['role'])).toBe('user');
    server.admins.add(wren.email);
    expect(await readRole(['role'])).toBe('admin');
  });

  it('refuses a scope that the app may not ask for', async () => {
    const asking = createKarsId({ ...app, redirectUri: REDIRECT, issuer: server.url, scopes: ['role'] });
    const { url, attempt } = await asking.start();
    const landed = await server.visit(url, wren.cookie);
    await expect(asking.finish(landed.search, attempt)).rejects.toMatchObject({ code: 'denied' });
  });

  it('asks KARS ID for the sign-up page', async () => {
    const { url } = await kars.start({ signUp: true });
    expect(new URL(url).searchParams.get('prompt')).toBe('create');
  });

  it('refuses a sign-in that another browser started', async () => {
    const { url } = await kars.start();
    const other = await kars.start();
    const landed = await server.visit(url, wren.cookie);
    await expect(kars.finish(landed.search, other.attempt)).rejects.toMatchObject({
      code: 'expired'
    });
  });

  it('refuses the same code twice', async () => {
    const { url, attempt } = await kars.start();
    const landed = await server.visit(url, wren.cookie);
    await kars.finish(landed.search, attempt);
    await expect(kars.finish(landed.search, attempt)).rejects.toMatchObject({ code: 'expired' });
  });

  it('says when the person pressed cancel', async () => {
    const { attempt } = await kars.start();
    const issuer = encodeURIComponent(`${server.url}/api/auth`);
    const search = `?error=access_denied&state=${attempt.state}&iss=${issuer}`;
    await expect(kars.finish(search, attempt)).rejects.toMatchObject({ code: 'denied' });
  });

  it.each(['server_error', 'temporarily_unavailable'])('does not call %s a refusal', async (problem) => {
    const { attempt } = await kars.start();
    const issuer = encodeURIComponent(`${server.url}/api/auth`);
    const search = `?error=${problem}&state=${attempt.state}&iss=${issuer}`;
    await expect(kars.finish(search, attempt)).rejects.not.toBeInstanceOf(KarsIdError);
  });

  it('turns away someone who lost access halfway', async () => {
    const moss = await server.addPerson('moss');
    const { url, attempt } = await kars.start();
    const landed = await server.visit(url, moss.cookie);
    server.turnedAway.add(moss.email);
    await expect(kars.finish(landed.search, attempt)).rejects.toMatchObject({ code: 'denied' });
  });
});

describe('checking someone again', () => {
  it('returns null once they lose access', async () => {
    const juno = await server.addPerson('juno');
    const { url, attempt } = await kars.start();
    const landed = await server.visit(url, juno.cookie);
    const { accessToken } = await kars.finish(landed.search, attempt);
    expect(await kars.getUser(accessToken, juno.id)).toMatchObject({ name: 'juno' });
    server.turnedAway.add(juno.email);
    expect(await kars.getUser(accessToken, juno.id)).toBeNull();
  });

  it('returns null for a made-up token', async () => {
    expect(await kars.getUser('nope', wren.id)).toBeNull();
  });

  it('tells a KARS ID that is out of reach from one bad answer', async () => {
    const { userinfo_endpoint: userInfo } = await (
      await fetch(`${server.url}/.well-known/openid-configuration`)
    ).json();
    const realFetch = globalThis.fetch;
    const answers = vi.fn<() => Response>();
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === userInfo ? answers() : realFetch(input, init)
    );
    const outOfReach = { code: 'unreachable' };
    answers.mockImplementation(() => {
      throw new TypeError('no network');
    });
    await expect(kars.getUser('any', wren.id)).rejects.toMatchObject(outOfReach);
    answers.mockImplementation(() => new Response(null, { status: 503 }));
    await expect(kars.getUser('any', wren.id)).rejects.toMatchObject(outOfReach);
    answers.mockImplementation(() => new Response(null, { status: 500 }));
    await expect(kars.getUser('any', wren.id)).rejects.not.toBeInstanceOf(KarsIdError);
  });
});

describe('a token from KARS ID', () => {
  async function startTokens() {
    const { publicKey, privateKey } = await generateKeyPair('EdDSA');
    const network = { isDown: false };
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/jwks')) return realFetch(input, init);
      if (network.isDown) throw new TypeError('no network');
      return Response.json({ keys: [{ ...(await exportJWK(publicKey)), kid: 'one', alg: 'EdDSA' }] });
    });

    function signAs(typ: string, madeAt: number, claims = {}, clientId = app.clientId) {
      return new SignJWT(claims)
        .setProtectedHeader({ alg: 'EdDSA', kid: 'one', typ })
        .setIssuer(`${server.url}/api/auth`)
        .setAudience(clientId)
        .setSubject(wren.id)
        .setJti('one')
        .setIssuedAt(madeAt)
        .setExpirationTime(madeAt + 120)
        .sign(privateKey);
    }

    function sign(madeAt: number, claims = {}) {
      const events = { 'http://schemas.openid.net/event/backchannel-logout': {} };
      return signAs('logout+jwt', madeAt, { events, ...claims });
    }

    return { sign, signAs, network, kars: createKarsId({ ...app, redirectUri: REDIRECT, issuer: server.url }) };
  }

  const now = Math.floor(Date.now() / 1000);

  it('names the person, even when the clocks differ a little', async () => {
    const logouts = await startTokens();
    for (const madeAt of [now, now + 20, now - 140]) {
      expect(await logouts.kars.readLogout(await logouts.sign(madeAt))).toEqual({
        userId: wren.id,
        sessionId: null,
        issuedAt: madeAt
      });
    }
  });

  it('refuses a bad token', async () => {
    const logouts = await startTokens();
    const refused = { code: 'bad_token' };
    await expect(logouts.kars.readLogout('nope')).rejects.toMatchObject(refused);
    await expect(logouts.kars.readLogout(await logouts.sign(now + 90))).rejects.toMatchObject(refused);
    await expect(logouts.kars.readLogout(await logouts.sign(now, { nonce: 'a' }))).rejects.toMatchObject(refused);
    await expect(logouts.kars.readLogout(await logouts.sign(now, { events: {} }))).rejects.toMatchObject(refused);
  });

  it('names the admin who asks, and refuses every other token', async () => {
    const { kars: client, sign, signAs } = await startTokens();
    const kind = 'kars-admin+jwt';
    expect(await client.readAdmin(await signAs(kind, now))).toEqual({ userId: wren.id });
    const refused = { code: 'bad_token' };
    await expect(client.readAdmin(await sign(now))).rejects.toMatchObject(refused);
    await expect(client.readAdmin(await signAs(kind, now - 125))).rejects.toMatchObject(refused);
    await expect(client.readAdmin(await signAs(kind, now, {}, 'another-app'))).rejects.toMatchObject(refused);
    await expect(client.readLogout(await signAs(kind, now))).rejects.toMatchObject(refused);
  });

  it('does not blame the token when the keys are out of reach', async () => {
    const logouts = await startTokens();
    logouts.network.isDown = true;
    await expect(logouts.kars.readLogout(await logouts.sign(now))).rejects.toThrow('no network');
  });
});

describe('a KARS ID that hangs', () => {
  it('is given up on after five seconds', { timeout: 10_000 }, async () => {
    const silent = createServer(() => {});
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const issuer = `http://localhost:${(silent.address() as AddressInfo).port}`;
    const startedAt = performance.now();
    await expect(createKarsId({ ...app, redirectUri: REDIRECT, issuer }).getUser('any', wren.id)).rejects.toMatchObject(
      { code: 'unreachable' }
    );
    expect(performance.now() - startedAt).toBeLessThan(7000);
    silent.closeAllConnections();
    silent.close();
  });
});

describe('the address', () => {
  it('must use https away from this machine', () => {
    const options = { clientId: 'a', clientSecret: 'b', redirectUri: REDIRECT };
    expect(() => createKarsId({ ...options, issuer: 'http://kars.bio' })).toThrow('https');
  });
});
