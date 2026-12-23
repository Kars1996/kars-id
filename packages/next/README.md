# @kars/id-next

Locks pages of a Next.js site behind [KARS ID](../../README.md), a team or a password.

```ts
// proxy.ts (middleware.ts before Next 16)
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

- `access` needs a KARS ID that can open this app
- `team` needs someone on that team
- `password` needs `KARS_ID_PAGE_PASSWORD`, and no KARS ID

The first rule that matches wins, and a page with no match is open. `withKarsId()` on its own locks the whole site with `access`. Pages in `public` are always open. Pass `proxy` to run your own proxy once someone is through.

If a setting is missing, the pages stay locked and the server log says which one.

## Server actions and API routes

A server action can be called from any page, open ones included. The proxy can't tell, so check inside the action:

```ts
import { requireKarsUser, requirePagePassword } from '@kars/id-next';

export async function deleteNote() {
  'use server';
  const user = await requireKarsUser({ team: 'core' });
}
```

`requirePagePassword()` does the same for password pages. Both throw a `LockedError`. `getKarsUser()` returns the person or `null`.

## How it behaves

- Passwords: 5 wrong tries a minute for each visitor and 60 for everyone. An unlock lasts 30 days, and changing the password locks everyone out again
- Access is checked again every 5 minutes. If KARS ID is down, people stay in until their session ends, within the hour
- Requests from scripts get a 401 with JSON, not a sign-in page
- Post a form to `/kars-id/sign-out` to sign out of the site

Next.js 15.2.3 is the oldest version it accepts, because earlier ones let a visitor skip the proxy with one header.
