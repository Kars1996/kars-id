import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createKarsId, type KarsId } from '../src/index.ts';
import { startKarsId, type TestKarsId } from '@kars/test-server';

const REDIRECT = 'http://localhost:9999/callback';

let server: TestKarsId;
let kars: KarsId;
let wren: Awaited<ReturnType<TestKarsId['addPerson']>>;

beforeAll(async () => {
  server = await startKarsId();
  wren = await server.addPerson('wren');
  server.teams.set(wren.email, ['core']);
  const app = await server.addApp({ redirectUri: REDIRECT }, wren.cookie);
  kars = createKarsId({ ...app, redirectUri: REDIRECT, issuer: server.url });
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
});

describe('the address', () => {
  it('must use https away from this machine', () => {
    const options = { clientId: 'a', clientSecret: 'b', redirectUri: REDIRECT };
    expect(() => createKarsId({ ...options, issuer: 'http://kars.bio' })).toThrow('https');
  });
});
