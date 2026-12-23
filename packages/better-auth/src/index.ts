import { createKarsId, discoveryUrl } from '@kars/id';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthEndpoint, createAuthMiddleware } from 'better-auth/api';
import { genericOAuth } from 'better-auth/plugins';
import { decodeJwt } from 'jose';

const PROVIDER = 'kars';
const LONGEST_BROWSER_COOKIE_MS = 400 * 24 * 60 * 60 * 1000;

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

function markPrefix(userId: string) {
  return `kars-id:${userId}:`;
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
        disableProviderLogout: true
      }
    ]
  });
  const kars = createKarsId({ clientId, clientSecret, issuer, redirectUri: '' });

  return {
    ...provider,
    id: 'kars-id',
    async init(ctx) {
      const { context } = await provider.init(ctx);
      return { context, options: { account: { accountLinking: { allowDifferentEmails: true } } } };
    },
    endpoints: {
      karsIdLogout: createAuthEndpoint(
        '/kars-id/logout',
        {
          method: 'POST',
          metadata: { allowedMediaTypes: ['application/x-www-form-urlencoded'] }
        },
        async (ctx) => {
          const token = ctx.body?.logout_token;
          const logout = typeof token === 'string' ? await kars.readLogout(token).catch(() => null) : null;
          if (!logout?.userId) throw new APIError('BAD_REQUEST', { message: 'Not a logout.' });

          const prefix = markPrefix(logout.userId);
          const where = logout.sessionId
            ? [{ field: 'identifier', value: prefix + logout.sessionId }]
            : [{ field: 'identifier', value: prefix, operator: 'starts_with' as const }];
          const marks = await ctx.context.adapter.findMany<{ value: string }>({
            model: 'verification',
            where
          });
          if (marks.length > 0) {
            await ctx.context.internalAdapter.deleteSessions(marks.map((mark) => mark.value));
            await ctx.context.adapter.deleteMany({ model: 'verification', where });
          }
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
            const started = ctx.context.newSession;
            if (!started) return;
            const accounts = await ctx.context.internalAdapter.findAccounts(started.user.id);
            const account = accounts.find(({ providerId }) => providerId === PROVIDER);
            const { sid } = account?.idToken ? decodeJwt(account.idToken) : {};
            if (!account || typeof sid !== 'string') return;
            const now = new Date();
            await ctx.context.adapter.create({
              model: 'verification',
              data: {
                identifier: markPrefix(account.accountId) + sid,
                value: started.session.token,
                expiresAt: new Date(now.getTime() + LONGEST_BROWSER_COOKIE_MS),
                createdAt: now,
                updatedAt: now
              }
            });
          })
        }
      ]
    }
  };
}
