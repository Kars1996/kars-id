import { afterEach, expect, it, vi } from 'vitest';

import { getKarsUser, requireKarsUser, requirePagePassword } from '../src/index.ts';

const read = vi.hoisted(() => vi.fn(async () => ({ get: () => undefined })));
vi.mock('next/headers.js', () => ({ cookies: read }));

afterEach(() => {
  vi.unstubAllEnvs();
  read.mockClear();
});

it('reads the cookies even without a secret, so a build never saves the page', async () => {
  vi.stubEnv('KARS_ID_COOKIE_SECRET', '');
  expect(await getKarsUser()).toBeNull();
  expect(read).toHaveBeenCalledOnce();
});

it('stops an action from someone who is not through the lock', async () => {
  vi.stubEnv('KARS_ID_COOKIE_SECRET', 'only-for-tests-only-for-tests-only-for-tests');
  vi.stubEnv('KARS_ID_PAGE_PASSWORD', 'open sesame');
  await expect(requireKarsUser()).rejects.toMatchObject({ code: 'signed_out' });
  await expect(requirePagePassword()).rejects.toMatchObject({ code: 'locked' });
});
