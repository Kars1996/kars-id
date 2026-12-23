const WINDOW_MS = 60_000;
const TRIES = 5;
// A visitor can lie about their address. This limit holds for everyone together.
const TRIES_FOR_ALL = 60;

export function createTryLimit() {
  let startedAt = 0;
  let tries: string[] = [];

  return function takeTry(visitor: string) {
    if (Date.now() - startedAt >= WINDOW_MS) {
      startedAt = Date.now();
      tries = [];
    }
    if (tries.length >= TRIES_FOR_ALL || tries.filter((other) => other === visitor).length >= TRIES) return null;
    const current = tries;
    current.push(visitor);
    return function giveBack() {
      current.splice(current.indexOf(visitor), 1);
    };
  };
}

async function fingerprint(text: string, key: CryptoKey) {
  const bytes = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text));
  return new Uint8Array(bytes).join();
}

/** Comparing under a random key keeps the timing from giving the password away. */
export async function isSame(left: string, right: string) {
  const random = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey('raw', random, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const [one, other] = await Promise.all([fingerprint(left, key), fingerprint(right, key)]);
  return one === other;
}
