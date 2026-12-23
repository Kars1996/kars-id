const KARS_ID = 'https://kars.bio';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLocal(url: URL) {
  return url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
}

export function discoveryUrl(issuer?: string) {
  const url = new URL('/.well-known/openid-configuration', issuer || process.env.KARS_ID_ISSUER || KARS_ID);
  if (url.protocol !== 'https:' && !isLocal(url)) {
    throw new Error(`KARS_ID_ISSUER must use https: ${url.origin}`);
  }
  return url;
}
