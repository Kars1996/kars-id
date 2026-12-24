# @kars/id-next

Locks pages of a Next.js site behind [KARS ID](../../README.md), a team or a password.

```ts
// proxy.ts
import { withKarsId } from '@kars/id-next';

export const proxy = withKarsId({
  public: ['/api/webhooks/*'],
  rules: {
    '/admin/*': { team: 'core' },
    '/preview/*': { password: true },
    '/*': { access: true }
  }
});
```

On Next 15 the file is `middleware.ts`, and the export must be named `middleware`.

- `access` needs a KARS ID that can open this app
- `team` needs someone on that team
- `password` needs `KARS_ID_PAGE_PASSWORD`, and no KARS ID

The first rule that matches wins, and a page with no match is open. `withKarsId()` on its own locks the whole site with `access`. Pass `proxy` to run your own proxy once someone is through.

Write a pattern as `/page` or `/section/*`, the way the address bar shows it but without the base path or language. With a pattern that can't match, such as `/admin/` or `/admin/[id]`, a rule with more than one of the three, or a rule that an earlier one hides, every page fails with an error that says what to fix.

If a setting is missing, the pages stay locked and the server log says which one.

## Public pages and rewrites

Pages in `public` are always open. If `/*` is locked, their styles and scripts are locked too. Add `'/_next/static/*'` to `public` to open them. Visitors can then also read the scripts of locked pages, so keep secrets out of client components.

A rule sees the address a visitor asked for, not the page a rewrite leads to. If `/go` is rewritten to `/admin`, lock `/go` as well.

## Server actions and API routes

A server action can be called from any page, open ones included. The proxy can't tell, so check inside the action:

```ts
import { requireKarsUser, requirePagePassword } from '@kars/id-next';

export async function deleteNote() {
  'use server';
  const user = await requireKarsUser({ team: 'core' });
}
```

`requirePagePassword()` does the same for password pages. Both throw a `LockedError`. `getKarsUser()` returns the person or `null`. They check access again every 5 minutes, like the proxy.

## Images

`next/image` can't optimise an image from your own site that is behind a lock, because Next fetches it without the visitor's cookies. Add `unoptimized` to those images:

```tsx
<Image src="/admin/chart.png" alt="Sales" width={640} height={360} unoptimized />
```

## How it behaves

- Passwords: 5 wrong tries a minute for each visitor and 60 for everyone. An unlock lasts 30 days, and changing the password locks everyone out again
- Access is checked again every 5 minutes. If KARS ID doesn't answer within 5 seconds, it is left alone for a minute, and people stay in until their session ends, within the hour
- Requests from scripts get a 401 with JSON, not a sign-in page
- With `skipProxyUrlNormalize` (`skipMiddlewareUrlNormalize` on Next 15), requests for page data in `pages/` get a 404, so Next loads the whole page instead
- Answers from behind a lock are sent as `private, no-store`, so a CDN doesn't keep them. Build files in `/_next/static` stay in the visitor's own browser. Next always marks its optimised images as `public`, but it can only make them from images that aren't locked
- Someone on so many teams that their session doesn't fit in a cookie (about 150) gets a page that says so
- Post a form to `/kars-id/sign-out` to sign out of the site. The server also refuses a copy of that cookie, but keeps this in memory. After a restart, or on another server process, a copy works until the session ends, within the hour. A copy of the unlock cookie of a password works until that unlock ends. On Next 15 the same goes for `getKarsUser()` and `requireKarsUser()`, because middleware has its own memory there

It accepts Next.js 15.5.28 and later 15 versions, and 16.4.1 and later. Older ones have published ways past the proxy, or to run code on the server.
