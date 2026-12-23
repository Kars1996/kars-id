const WINDOW_MS = 60_000;
const TRIES = 5;
// A visitor can lie about their address. This limit holds for everyone together.
const TRIES_FOR_ALL = 60;

export function createTryLimit() {
  let startedAt = 0;
  let total = 0;
  const visitors = new Map<string, number>();

  function isFull(visitor: string) {
    if (Date.now() - startedAt >= WINDOW_MS) {
      startedAt = Date.now();
      total = 0;
      visitors.clear();
    }
    return total >= TRIES_FOR_ALL || (visitors.get(visitor) ?? 0) >= TRIES;
  }

  function countWrong(visitor: string) {
    total += 1;
    visitors.set(visitor, (visitors.get(visitor) ?? 0) + 1);
  }

  return { isFull, countWrong };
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
