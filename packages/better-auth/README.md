# @kars/id-better-auth

Adds [KARS ID](../../README.md) to [Better Auth](https://www.better-auth.com) as the provider `kars`. It needs no new tables.

```ts
import { karsId } from '@kars/id-better-auth';

export const auth = betterAuth({
  plugins: [karsId()]
});
```

```ts
await authClient.signIn.social({ provider: 'kars', callbackURL: '/', errorCallbackURL: '/login' });
```

Set `KARS_ID_CLIENT_ID` and `KARS_ID_CLIENT_SECRET`. Without both, the plugin does nothing at all: **email sign-up is open or closed as the app sets it, whatever `newAccounts` says**. `hasKarsId()` then returns `false`, so you can hide the button. With only one of them the app doesn't start.

## New accounts

With both settings, new accounts come only from KARS ID: the plugin refuses `/sign-up/email`. Old accounts still sign in the way they did. If you have other social providers, set `disableSignUp: true` on each of them.

`newAccounts` sets what happens to someone who has no account in the app yet:

- `'ask'` (the default) sends them to `errorCallbackURL` with `error=signup_disabled`. Ask whether they have an old account. If they don't, sign in again with `requestSignUp: true`
- `'instant'` makes the account at once
- `'closed'` lets nobody new in

`keepEmailSignUp: true` leaves the email sign-up open.

## Opening the app from KARS ID

`/api/auth/kars-id/start` signs someone in and ends on `/`. Give this address to the KARS ID dashboard, so people who click your app arrive signed in. Someone who is already signed in keeps their session. If the sign-in can't finish, such as when `newAccounts` stops it, they land on `onAPIError.errorURL`, or on `/login` if you didn't set it, with the `error` in the address. It is `kars_id_unavailable` while KARS ID can't be reached.

## The sign-in card

A small card in the top right corner, for people who are already signed in to KARS ID in this browser and can open your app. Nobody else sees anything. Call it on pages for people who are signed out:

```ts
import { showKarsIdCard } from '@kars/id-better-auth/card';

const removeCard = showKarsIdCard();
```

In React:

```ts
useEffect(() => showKarsIdCard(), []);
```

Its button goes through `/api/auth/kars-id/start`. Closing it hides it for a day. It works on `kars.bio` and its subdomains, because browsers hide the KARS ID sign-in from other sites. If your app sends a `Content-Security-Policy`, allow `'self'` and `https://kars.bio` in `frame-src`.

## Connecting an old account

Do it while the person is signed in to the old account. Their data stays where it is, and the emails may differ:

```ts
await authClient.linkSocial({ provider: 'kars', callbackURL: '/settings' });
```

## Signing out

When someone signs out of KARS ID, it posts to `/api/auth/kars-id/logout` and the plugin ends the session that came from that sign-in. Their other devices stay signed in. When someone loses access to the app or disconnects it, every session that KARS ID started there ends. Register that address with the app, or nothing is sent. This works with `secondaryStorage` too.

With Vite, such as in TanStack Start, set `ssr: { noExternal: ['@kars/id-better-auth'] }`. Without it a production build can hold two copies of Better Auth, and signing out of KARS ID then ends nothing in your app.

With Better Auth's `session.cookieCache` on, a browser keeps an ended session until its cached copy runs out. Keep `maxAge` short.
