export type KarsRule = { access: true } | { team: string } | { password: true };

type Match = (path: string) => boolean;

/** Next serves `/%61dmin` and `//admin` as `/admin`, so rules must see one spelling. */
export function cleanPath(pathname: string) {
  try {
    const path = decodeURIComponent(pathname)
      .replaceAll('\\', '/')
      .replaceAll(/\/{2,}/g, '/');
    if (path.split('/').includes('..')) return null;
    return (path.length > 1 ? path.replace(/\/$/, '') : path).toLowerCase();
  } catch {
    return null;
  }
}

function matcher(pattern: string): Match {
  const isPrefix = pattern.endsWith('/*');
  const base = (isPrefix ? pattern.slice(0, -2) : pattern).toLowerCase();
  if ((base && !base.startsWith('/')) || base.includes('*') || (!base && !isPrefix)) {
    throw new Error(`Write "${pattern}" as /page or /section/*.`);
  }
  if (!isPrefix) return (path) => path === base;
  return (path) => path === base || path.startsWith(`${base}/`);
}

export function readRules(open: string[], rules: Record<string, KarsRule>) {
  const openTo = open.map(matcher);
  const locks = Object.entries(rules).map(([pattern, rule]) => ({ on: matcher(pattern), rule }));
  return (path: string): KarsRule | null => {
    if (openTo.some((matches) => matches(path))) return null;
    return locks.find(({ on }) => on(path))?.rule ?? null;
  };
}
