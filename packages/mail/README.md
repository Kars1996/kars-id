# @kars/id-mail

Sends email from an app with one key.

```ts
import { sendMail } from '@kars/id-mail';

await sendMail({
  to: 'wren@example.com',
  subject: 'Your code is 123456',
  text: 'Your code is 123456. It works for 10 minutes.',
  html
});
```

Set `KARS_MAIL_URL` and `KARS_MAIL_KEY`. Without them it prints the email when `NODE_ENV` is `development`, and throws otherwise. The address must use https, except on localhost.

If the server doesn't answer or fails, it tries once more with the same `idempotencyKey`, so nobody gets the email twice. Pass your own key when your code may run again. It throws a `MailError` with the `status`, which is `null` when there was no answer.

## The request

It sends a `POST` to `KARS_MAIL_URL` with `Authorization: Bearer <key>` and this JSON:

```json
{ "to": ["wren@example.com"], "subject": "", "text": "", "html": "", "replyTo": "", "idempotencyKey": "" }
```

The server picks the sender from the key, sends one email for each `idempotencyKey`, and answers with any 2xx status or `{ "error": "" }`.
