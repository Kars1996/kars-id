import { KarsIdError, createKarsId, discoveryUrl } from '@kars/id';
import type { AuthContext, BetterAuthPlugin } from 'better-auth';
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  dispatchAuthEndpoint,
  getOAuthState,
  getSessionFromCtx,
  signInSocial
} from 'better-auth/api';
import { genericOAuth } from 'better-auth/plugins';
import { decodeJwt } from 'jose';

import { endSessions, extendMark, rememberLogout, rememberSession } from './sessions.ts';

const PROVIDER = 'kars';

export type KarsIdPluginOptions = {
  clientId?: string;
  clientSecret?: string;
  issuer?: string;
  /** `ask` stops with `signup_disabled` until the app signs in again with `requestSignUp: true`. */
  newAccounts?: 'ask' | 'instant' | 'closed';
  keepEmailSignUp?: boolean;
};

export function hasKarsId() {
  return Boolean(process.env.KARS_ID_CLIENT_ID && process.env.KARS_ID_CLIENT_SECRET);
}

export function karsId({
  clientId = process.env.KARS_ID_CLIENT_ID,
  clientSecret = process.env.KARS_ID_CLIENT_SECRET,
  issuer,
  newAccounts = 'ask',
  keepEmailSignUp = false
}: KarsIdPluginOptions = {}): BetterAuthPlugin {
  if (!clientId && !clientSecret) return { id: 'kars-id' };
  if (!clientId || !clientSecret) {
    throw new Error(`Set ${clientId ? 'KARS_ID_CLIENT_SECRET' : 'KARS_ID_CLIENT_ID'} too, or neither.`);
  }

  const signedInAs = new WeakMap<object, Record<string, unknown>>();
  const provider = genericOAuth({
    config: [
      {
        providerId: PROVIDER,
        name: 'KARS ID',
        discoveryUrl: discoveryUrl(issuer).href,
        requireIdTokenVerification: true,
        clientId,
        clientSecret,
        authentication: 'basic',
        scopes: ['openid', 'profile', 'email'],
        disableImplicitSignUp: newAccounts === 'ask',
        disableSignUp: newAccounts === 'closed',
        disableProviderLogout: true,
        async accountSubject({ tokens, profile }) {
          const claims = tokens.idToken ? decodeJwt(tokens.idToken) : profile;
          const signIn = await getOAuthState();
          if (signIn) signedInAs.set(signIn, claims);
          return claims.sub ?? '';
        }
      }
    ]
  });
  const kars = createKarsId({ clientId, clientSecret, issuer, redirectUri: '' });

  async function readLogout(token: string, { logger }: AuthContext) {
    try {
      return await kars.readLogout(token);
    } catch (error) {
      if (error instanceof KarsIdError) return null;
      logger.error('Could not check a logout from KARS ID.', error);
      throw new APIError('SERVICE_UNAVAILABLE', { message: 'Try again later.' });
    }
  }

  return {
    ...provider,
    id: 'kars-id',
    async init(ctx) {
      const { context } = await provider.init(ctx);
      return {
        context,
        options: {
          account: { accountLinking: { allowDifferentEmails: true } },
          databaseHooks: { session: { update: { after: (session) => extendMark(ctx, session) } } }
        }
      };
    },
    endpoints: {
      karsIdStart: createAuthEndpoint('/kars-id/start', { method: 'GET' }, async (ctx) => {
        if (await getSessionFromCtx(ctx)) throw ctx.redirect('/');
        const errorCallbackURL = ctx.context.options.onAPIError?.errorURL ?? '/login';
        const { headers } = (await dispatchAuthEndpoint(signInSocial(), {
          ...ctx,
          method: 'POST',
          body: { provider: PROVIDER, callbackURL: '/', errorCallbackURL },
          asResponse: false,
          returnHeaders: true
        })) as { headers: Headers };
        throw new APIError('FOUND', undefined, headers);
      }),
      karsIdLogout: createAuthEndpoint(
        '/kars-id/logout',
        {
          method: 'POST',
          metadata: { allowedMediaTypes: ['application/x-www-form-urlencoded'] }
        },
        async (ctx) => {
          const token = ctx.body?.logout_token;
          const logout = typeof token === 'string' ? await readLogout(token, ctx.context) : null;
          if (!logout?.userId) throw new APIError('BAD_REQUEST', { message: 'Not a logout.' });

          const { userId, sessionId } = logout;
          if (sessionId) await rememberLogout(ctx.context, { userId, sessionId });
          const account = await ctx.context.internalAdapter.findAccountByKey({
            providerId: PROVIDER,
            accountId: userId
          });
          if (account) await endSessions(ctx.context, account.userId, userId, sessionId);
          return ctx.json({ success: true }, { headers: { 'cache-control': 'no-store' } });
        }
      )
    },
    hooks: {
      before: [
        ...provider.hooks.before,
        {
          matcher: ({ path }) => !keepEmailSignUp && path === '/sign-up/email',
          handler: createAuthMiddleware(async () => {
            throw new APIError('FORBIDDEN', {
              code: 'KARS_ID_REQUIRED',
              message: 'New accounts need a KARS ID.'
            });
          })
        }
      ],
      after: [
        {
          matcher: ({ path, params }) => path === '/callback/:id' && params?.id === PROVIDER,
          handler: createAuthMiddleware(async (ctx) => {
            const signIn = await getOAuthState();
            const { sub, sid } = (signIn && signedInAs.get(signIn)) ?? {};
            const started = ctx.context.newSession;
            if (!started || typeof sub !== 'string' || typeof sid !== 'string') return;
            await rememberSession(ctx.context, started.session, { userId: sub, sessionId: sid });
          })
        }
      ]
    }
  };
}
