export type KarsRule =
  | { access: true; team?: never; password?: never }
  | { team: string; access?: never; password?: never }
  | { password: true; access?: never; team?: never };

type Match = (path: string) => boolean;

const ANY_SITE = 'http://localhost';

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

function canMatch(path: string) {
  if (/[*:[\]()]/.test(path) || !URL.canParse(path, ANY_SITE)) return false;
  return cleanPath(new URL(path, ANY_SITE).pathname) === path;
}

function matcher(pattern: string): Match {
  const isPrefix = pattern.endsWith('/*');
  const base = (isPrefix ? pattern.slice(0, -2) : pattern).toLowerCase();
  const isWholeSite = isPrefix && base === '';
  if (!isWholeSite && !canMatch(base)) {
    throw new Error(
      `The pattern "${pattern}" matches no page. Write /page or /section/*, with no slash at the end and no : [ ] ( ) ? # or %.`
    );
  }
  if (!isPrefix) return (path) => path === base;
  return (path) => path === base || path.startsWith(`${base}/`);
}

function checkRule(pattern: string, { access, team, password }: KarsRule) {
  if ([access, team, password].filter((need) => need !== undefined).length !== 1) {
    throw new Error(`The rule for "${pattern}" needs exactly one of access, team and password.`);
  }
}

export function readRules(open: string[], rules: Record<string, KarsRule>) {
  const openTo = open.map(matcher);
  const locks = Object.entries(rules).map(([pattern, rule]) => {
    checkRule(pattern, rule);
    return { on: matcher(pattern), rule };
  });
  return (path: string): KarsRule | null => {
    if (openTo.some((matches) => matches(path))) return null;
    return locks.find(({ on }) => on(path))?.rule ?? null;
  };
}
