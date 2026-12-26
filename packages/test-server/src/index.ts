import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';

import { oauthProvider, oauthProviderOpenIdConfigMetadata } from '@better-auth/oauth-provider';
import { APIError, betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { toNodeHandler } from 'better-auth/node';
import { jwt } from 'better-auth/plugins';

const PASSWORD = 'a-long-test-password';

type NewApp = { redirectUri: string; logoutUri?: string; scopes?: string[] };

export async function startKarsId() {
  const teams = new Map<string, string[]>();
  const admins = new Set<string>();
  const turnedAway = new Set<string>();
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://localhost:${(server.address() as AddressInfo).port}`;

  function checkAccess(email: string) {
    if (turnedAway.has(email)) throw new APIError('FORBIDDEN', { message: 'No access.' });
  }

  const auth = betterAuth({
    baseURL: url,
    secret: 'only-for-tests-only-for-tests-only-for-tests',
    database: new DatabaseSync(':memory:'),
    logger: { level: 'error' },
    rateLimit: { enabled: false },
    disabledPaths: ['/token'],
    emailAndPassword: { enabled: true },
    databaseHooks: {
      user: { create: { before: async (user) => ({ data: { ...user, emailVerified: true } }) } }
    },
    advanced: { database: { generateId: 'serial' } },
    plugins: [
      jwt(),
      oauthProvider({
        loginPage: '/login',
        consentPage: '/authorize',
        scopes: ['openid', 'profile', 'email', 'offline_access', 'role'],
        silenceWarnings: { oauthAuthServerConfig: true, openidConfig: true },
        allowInsecureRedirectUri: (redirect) => redirect.hostname === 'localhost',
        clientPrivileges: () => true,
        customIdTokenClaims({ user }) {
          checkAccess(user.email);
          return {};
        },
        customUserInfoClaims({ user, scopes }) {
          checkAccess(user.email);
          const role = admins.has(user.email) ? 'admin' : 'user';
          return { teams: teams.get(user.email) ?? [], ...(scopes.includes('role') ? { role } : {}) };
        }
      })
    ]
  });
  await (await getMigrations(auth.options)).runMigrations();

  const discovery = oauthProviderOpenIdConfigMetadata(auth);
  const handle = toNodeHandler(auth);
  server.on('request', async (request, response) => {
    if (request.url !== '/.well-known/openid-configuration') return handle(request, response);
    const answer = await discovery(new Request(url + request.url));
    response.setHeader('content-type', 'application/json');
    response.end(await answer.text());
  });

  function cookiesOf(headers: Headers) {
    return headers
      .getSetCookie()
      .map((line) => line.split(';')[0])
      .join('; ');
  }

  async function addPerson(name: string) {
    const email = `${name}@example.com`;
    const { headers, response } = await auth.api.signUpEmail({
      body: { name, email, password: PASSWORD },
      returnHeaders: true
    });
    return { id: String(response.user.id), email, cookie: cookiesOf(headers) };
  }

  async function signInAgain(name: string) {
    const { headers } = await auth.api.signInEmail({
      body: { email: `${name}@example.com`, password: PASSWORD },
      returnHeaders: true
    });
    return cookiesOf(headers);
  }

  async function addApp({ redirectUri, logoutUri, scopes = [] }: NewApp, cookie: string) {
    const app = await auth.api.adminCreateOAuthClient({
      body: {
        client_name: 'test app',
        redirect_uris: [redirectUri],
        scope: ['openid', 'profile', 'email', ...scopes].join(' '),
        token_endpoint_auth_method: 'client_secret_basic',
        application_type: 'web',
        grant_types: ['authorization_code'],
        response_types: ['code'],
        skip_consent: true,
        require_pkce: true,
        backchannel_logout_uri: logoutUri
      },
      headers: new Headers({ cookie })
    });
    return { clientId: app.client_id, clientSecret: app.client_secret! };
  }

  async function visit(address: string, cookie: string) {
    const response = await fetch(address, { headers: { cookie }, redirect: 'manual' });
    // Better Auth answers a script with JSON and a browser with a redirect.
    const location = response.headers.get('location') ?? (await response.json()).url;
    return new URL(location, url);
  }

  function signOut(cookie: string) {
    return auth.api.signOut({ headers: new Headers({ cookie, origin: url }) });
  }

  function stop() {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  }

  return { url, teams, admins, turnedAway, addPerson, signInAgain, addApp, visit, signOut, stop };
}

export type TestKarsId = Awaited<ReturnType<typeof startKarsId>>;
