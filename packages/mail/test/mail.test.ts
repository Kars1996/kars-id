import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sendMail } from '../src/index.ts';

const MAIL = { to: 'wren@example.com', subject: 'Your code', text: 'Your code is 123456.' };
const fetched = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetched);
  vi.stubEnv('KARS_MAIL_URL', 'https://mail.example.com/api/v1/send');
  vi.stubEnv('KARS_MAIL_KEY', 'test-key');
});

afterEach(() => {
  fetched.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function sentBody(call: number) {
  return JSON.parse(String(fetched.mock.calls[call]?.[1]?.body));
}

describe('sendMail', () => {
  it('sends the email with the key', async () => {
    fetched.mockResolvedValue(new Response(null, { status: 202 }));
    await sendMail(MAIL);
    const headers = new Headers(fetched.mock.calls[0]?.[1]?.headers);
    expect(headers.get('authorization')).toBe('Bearer test-key');
    expect(sentBody(0)).toMatchObject({ ...MAIL, to: ['wren@example.com'] });
  });

  it('tries once more with the same idempotency key', async () => {
    fetched.mockRejectedValueOnce(new TypeError('no network'));
    fetched.mockResolvedValueOnce(new Response(null, { status: 202 }));
    await sendMail(MAIL);
    expect(sentBody(1).idempotencyKey).toBe(sentBody(0).idempotencyKey);
  });

  it('gives up after the second try', async () => {
    fetched.mockImplementation(async () => new Response(null, { status: 503 }));
    await expect(sendMail(MAIL)).rejects.toMatchObject({ status: 503 });
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it('does not repeat a refused email', async () => {
    fetched.mockResolvedValue(Response.json({ error: 'Too many emails.' }, { status: 429 }));
    await expect(sendMail(MAIL)).rejects.toThrow('Too many emails.');
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it('prints the email in development only', async () => {
    vi.stubEnv('KARS_MAIL_KEY', '');
    vi.stubEnv('NODE_ENV', 'development');
    const print = vi.spyOn(console, 'info').mockImplementation(() => {});
    await sendMail(MAIL);
    expect(print.mock.calls[0]?.[0]).toContain('123456');
    for (const mode of ['production', 'test', undefined]) {
      vi.stubEnv('NODE_ENV', mode);
      await expect(sendMail(MAIL)).rejects.toThrow('KARS_MAIL_URL');
    }
    expect(print).toHaveBeenCalledOnce();
    expect(fetched).not.toHaveBeenCalled();
  });

  it('keeps the key off plain http, except on this machine', async () => {
    fetched.mockImplementation(async () => new Response(null, { status: 202 }));
    for (const url of ['http://mail.example.com/send', 'http://localhost.example.com/send', 'mail.example.com/send']) {
      vi.stubEnv('KARS_MAIL_URL', url);
      await expect(sendMail(MAIL)).rejects.toThrow('https');
    }
    expect(fetched).not.toHaveBeenCalled();
    vi.stubEnv('KARS_MAIL_URL', 'http://localhost:3000/send');
    await sendMail(MAIL);
    expect(fetched).toHaveBeenCalledOnce();
  });
});
