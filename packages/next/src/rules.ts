export type KarsRule =
  | { access: true; team?: never; password?: never }
  | { team: string; access?: never; password?: never }
  | { password: true; access?: never; team?: never };

type Pattern = { base: string; isPrefix: boolean };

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

function readPattern(pattern: string): Pattern {
  const isPrefix = pattern.endsWith('/*');
  const base = (isPrefix ? pattern.slice(0, -2) : pattern).toLowerCase();
  const isWholeSite = isPrefix && base === '';
  if (!isWholeSite && !canMatch(base)) {
    throw new Error(
      `The pattern "${pattern}" matches no page. Write /page or /section/*, with no slash at the end and no : [ ] ( ) ? # or %.`
    );
  }
  return { base, isPrefix };
}

function matches({ base, isPrefix }: Pattern, path: string) {
  return path === base || (isPrefix && path.startsWith(`${base}/`));
}

function covers(wide: Pattern, narrow: Pattern) {
  return matches(wide, narrow.base) && (wide.isPrefix || !narrow.isPrefix);
}

function checkRule(pattern: string, { access, team, password }: KarsRule) {
  if ([access, team, password].filter((need) => need !== undefined).length !== 1) {
    throw new Error(`The rule for "${pattern}" needs exactly one of access, team and password.`);
  }
}

export function readRules(open: string[], rules: Record<string, KarsRule>) {
  const openTo = open.map(readPattern);
  const locks: { on: Pattern; rule: KarsRule }[] = [];
  for (const [pattern, rule] of Object.entries(rules)) {
    checkRule(pattern, rule);
    const on = readPattern(pattern);
    if ([...openTo, ...locks.map((lock) => lock.on)].some((earlier) => covers(earlier, on))) {
      throw new Error(`The rule for "${pattern}" is never used, because a public page or a rule above it covers it.`);
    }
    locks.push({ on, rule });
  }
  return (path: string): KarsRule | null => {
    if (openTo.some((pattern) => matches(pattern, path))) return null;
    return locks.find(({ on }) => matches(on, path))?.rule ?? null;
  };
}
