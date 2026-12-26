<div align="center">

<img src="assets/banner.svg" alt="KARS ID: one account for my side projects" width="100%">

**Sign in to my side projects with one kars.bio account, and lock the pages that aren't ready behind a password or a team.**

[![Node](https://img.shields.io/badge/Node-22%2B-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Next.js](https://img.shields.io/badge/Next.js-15.5.28%2B%20or%2016.4.1%2B-000000?logo=nextdotjs&logoColor=white)](https://nextjs.org)
[![Better Auth](https://img.shields.io/badge/Better%20Auth-1.7.16%2B-000000)](https://www.better-auth.com)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Status](https://img.shields.io/badge/status-early-orange)](#status)

[Fit](#is-it-for-you) · [Packages](#packages) · [Install](#install) · [Register an app](#register-an-app) · [Settings](#settings) · [Develop](#develop) · [Where to edit](#where-to-edit-things) · [Releasing](#releasing) · [Status](#status)

</div>

---

## KARS ID, one account across small apps

The account lives at [kars.bio](https://kars.bio), which speaks OpenID Connect. These packages are the app's side of it: they send people there, check what comes back and tell the app who signed in, whether they still have access and which teams they are on.

An app learns a person's name, email, picture and teams. KARS ID learns when they sign in and when the app checks their access, and nothing about what they do there.

## Is it for you

- **Pick it if** you are building something that signs people in with kars.bio, or you want a Next.js site locked while it's unfinished.
- **Skip it if** you need your own identity provider. The server is not in this repository.
- **It also helps if** you only want a password on some pages. That part needs no KARS ID at all.

## Packages

| Your app | Package |
| --- | --- |
| Uses Better Auth | [`@kars/id-better-auth`](packages/better-auth) |
| Is a Next.js site with no accounts of its own, or needs locked pages | [`@kars/id-next`](packages/next) |
| Has its own sessions, or isn't on Next.js | [`@kars/id`](packages/id) |
| Sends email | [`@kars/id-mail`](packages/mail) |

Each package works without the others.

## Install

The packages are not on npm yet. Install them from a [release](https://github.com/Kars1996/kars-id/releases) by its address, and your lockfile keeps the hash:

```bash
pnpm add https://github.com/Kars1996/kars-id/releases/download/v0.2.0/kars-id-next-0.2.0.tgz
```

The files are `kars-id-0.2.0.tgz`, `kars-id-next-0.2.0.tgz`, `kars-id-better-auth-0.2.0.tgz` and `kars-id-mail-0.2.0.tgz`.

## Register an app

Add the app to KARS ID and give it these addresses:

| Package | Redirect address | Logout address |
| --- | --- | --- |
| `@kars/id-better-auth` | `/api/auth/callback/kars` | `/api/auth/kars-id/logout` |
| `@kars/id-next` | `/kars-id/callback` | none |
| `@kars/id` | your choice | your choice |

Logout addresses must use https. You get a client id and a client secret back.

## Settings

| Variable | Needed for |
| --- | --- |
| `KARS_ID_CLIENT_ID`, `KARS_ID_CLIENT_SECRET` | Signing people in |
| `KARS_ID_APP_URL` | `@kars/id-next` with KARS ID, such as `https://notes.example.com` |
| `KARS_ID_COOKIE_SECRET` | `@kars/id-next`, 32 characters or more. `openssl rand -hex 32` makes one |
| `KARS_ID_PAGE_PASSWORD` | `@kars/id-next` with password pages |
| `KARS_ID_ISSUER` | Another KARS ID, such as `http://localhost:3000`. It is `https://kars.bio` otherwise |
| `KARS_MAIL_URL`, `KARS_MAIL_KEY` | `@kars/id-mail` |

## Develop

You need Node 22+ and pnpm.

```bash
pnpm install
pnpm check     # format, lint, build, types, tests
```

The tests start a small KARS ID in memory and sign in to it for real, so they need no keys. Build before you run `pnpm test` alone, because the packages read each other's `dist`.

## Where to edit things

- **Signing in, and checking someone again**: `packages/id/src/index.ts`
- **Logout messages from KARS ID**: `packages/id/src/logout.ts`
- **Better Auth provider, new accounts and logout**: `packages/better-auth/src/index.ts`, with the sessions a logout ends in `sessions.ts`
- **Page locks**: `packages/next/src/index.ts`, with the path rules in `rules.ts`, the repeated access check in `sessions.ts` and the password page in `pages.ts`
- **Email**: `packages/mail/src/index.ts`
- **The KARS ID used by tests**: `packages/test-server/src/index.ts`

`@kars/id` is built into `@kars/id-next` and `@kars/id-better-auth`, so each release file installs on its own.

## Releasing

1. Raise the version in the four `package.json` files. They share one version.
2. Merge to `main`, then push a tag with that version, such as `v0.2.0`.
3. The `release` workflow refuses a tag that isn't on `main`, runs the checks and attaches the four files to a GitHub release.

## Status

Early. The tests cover sign-in, linking, logout, teams and both locks, and the Next.js package has been run in a production build. Known gaps:

- kars.bio does not send teams yet, so a `team` rule turns everyone away for now
- The mail server that `@kars/id-mail` talks to is not live yet
- `@kars/id-next` ends a session within 5 minutes of someone losing access, not at once
- Wrong passwords are counted in memory, so each server keeps its own count and a restart clears it
