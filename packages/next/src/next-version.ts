// Older versions have published ways past the proxy, or to run code on the server and read its secrets.
export const NEXT_RANGE = '^15.5.28 || >=16.4.1';

function isSafe(version: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return false;
  const [major, minor, patch] = version.split('.').map(Number) as [number, number, number];
  if (major === 15) return minor > 5 || (minor === 5 && patch >= 28);
  if (major === 16) return minor > 4 || (minor === 4 && patch >= 1);
  return major > 16;
}

export function checkNext(version: string) {
  if (!isSafe(version)) throw new Error(`@kars/id-next needs next ${NEXT_RANGE}, not ${version}.`);
}
