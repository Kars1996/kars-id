import { cookieSecret } from './cookies.ts';

export const ROUTES = '/kars-id';
export const ACCESS_ENV = ['KARS_ID_CLIENT_ID', 'KARS_ID_CLIENT_SECRET', 'KARS_ID_APP_URL', 'KARS_ID_COOKIE_SECRET'];
export const PASSWORD_ENV = ['KARS_ID_PAGE_PASSWORD', 'KARS_ID_COOKIE_SECRET'];

export function missing(names: string[]) {
  return names.filter((name) => (name === 'KARS_ID_COOKIE_SECRET' ? !cookieSecret() : !process.env[name]));
}
