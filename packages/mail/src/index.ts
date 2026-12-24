import { randomUUID } from 'node:crypto';

export type Mail = {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  idempotencyKey?: string;
};

export class MailError extends Error {
  override name = 'MailError';

  constructor(
    readonly status: number | null,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
  }
}

const TIMEOUT_MS = 10_000;
const TRIES = 2;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isSafe(address: string) {
  const url = URL.canParse(address) ? new URL(address) : null;
  return url?.protocol === 'https:' || (url?.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname));
}

function reasonIn(answer: { error?: string | { message?: unknown } } | null, key: string) {
  const reason = typeof answer?.error === 'object' ? answer.error?.message : answer?.error;
  return typeof reason === 'string' ? `: ${reason.replaceAll(key, '[key]')}` : '';
}

async function post(url: string, key: string, body: string) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (response.ok) return null;
    const reason = reasonIn(await response.json().catch(() => null), key);
    return new MailError(response.status, `The mail server refused the email (${response.status})${reason}`);
  } catch (error) {
    // The error for a key that is no valid header repeats the key.
    const cause = String(error).includes(key) ? undefined : error;
    return new MailError(null, 'The mail server did not answer.', { cause });
  }
}

export async function sendMail({ idempotencyKey = randomUUID(), ...mail }: Mail): Promise<void> {
  const url = process.env.KARS_MAIL_URL;
  const key = process.env.KARS_MAIL_KEY?.trim();
  if (!url || !key) {
    if (process.env.NODE_ENV !== 'development') {
      throw new MailError(null, 'Set KARS_MAIL_URL and KARS_MAIL_KEY to send email.');
    }
    console.info(`[mail] To: ${mail.to}\n[mail] Subject: ${mail.subject}\n${mail.text}`);
    return;
  }
  if (!isSafe(url)) throw new MailError(null, 'KARS_MAIL_URL must start with https://.');

  const body = JSON.stringify({ ...mail, to: [mail.to].flat(), idempotencyKey });
  for (let attempt = 1; ; attempt += 1) {
    const problem = await post(url, key, body);
    if (!problem) return;
    const mayPass = problem.status === null || problem.status >= 500;
    if (!mayPass || attempt === TRIES) throw problem;
  }
}
