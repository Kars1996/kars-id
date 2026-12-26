# @kars/id

Signs people in with [KARS ID](../../README.md) in an app that has its own sessions. It works in any JavaScript server.

```ts
import { createKarsId } from '@kars/id';

export const kars = createKarsId({
  clientId: process.env.KARS_ID_CLIENT_ID!,
  clientSecret: process.env.KARS_ID_CLIENT_SECRET!,
  redirectUri: 'https://notes.example.com/callback'
});
```

Start a sign-in, and keep `attempt` in a signed, http-only cookie until the person is back:

```ts
const { url, attempt } = await kars.start();
```

Finish it on the redirect address:

```ts
const { user, accessToken, expiresAt, sessionId } = await kars.finish(url.search, attempt);
```

`user` has `id`, `name`, `username`, `email`, `emailVerified`, `picture`, `role` and `teams`. Store `user.id`, because people can change everything else. `expiresAt` is in milliseconds.

`finish` throws a `KarsIdError` with a `code`: `denied` when KARS ID turned the person away or they cancelled, and `expired` when the sign-in is too old or began in another browser.

## Roles

Pass `scopes: ['role']` to `createKarsId` to learn if someone is an admin of KARS ID. `user.role` is then `admin` or `user`, and `null` without the scope. Turn on Role for the app in KARS ID first, or the sign-in is refused. When a role changes, KARS ID signs the person out of the app, so the next sign-in brings the new one.

## Other calls

- `start({ signUp: true })` opens the sign-up page
- `getUser(accessToken, userId)` asks about someone again. It returns `null` once they lose access, and throws a `KarsIdError` with the code `unreachable` when KARS ID does not answer within 5 seconds
- `readLogout(token)` checks the `logout_token` that KARS ID posts to your logout address, and returns `userId`, `sessionId` and `issuedAt`. With a `sessionId`, end that one session. Without it, end them all. It throws a `KarsIdError` with the code `bad_token` for a token to refuse with a 400. Answer any other error with a 503
- `readAdmin(token)` checks the bearer token of a request that KARS ID makes for one of its admins, such as adding someone from its dashboard. It returns the `userId` of that admin, and throws like `readLogout`. A token works for 90 seconds
