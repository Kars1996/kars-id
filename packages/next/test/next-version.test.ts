import { expect, it } from 'vitest';

import ownPackage from '../package.json' with { type: 'json' };
import { NEXT_RANGE, checkNext } from '../src/next-version.ts';

it.each(['15.5.28', '15.5.31', '15.6.0', '16.4.1', '16.4.10', '16.5.3', '17.0.0'])('accepts Next %s', (version) => {
  expect(() => checkNext(version)).not.toThrow();
});

it.each(['14.2.35', '15.2.3', '15.5.27', '16.0.0', '16.2.12', '16.4.0', '16.4.1-canary.2', '16.5.0-canary.1'])(
  'refuses Next %s',
  (version) => {
    expect(() => checkNext(version)).toThrow(version);
  }
);

it('asks for the same versions in package.json', () => {
  expect(ownPackage.peerDependencies.next).toBe(NEXT_RANGE);
});
