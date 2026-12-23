const STYLE = `
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#0b0b0b;color:#f4f4f5;font:16px/1.5 'Instrument Sans',ui-sans-serif,system-ui,sans-serif;color-scheme:dark}
body::before{content:'';position:fixed;inset:0 0 auto;height:96px;background:linear-gradient(90deg,#b16cea,#ff5e69,#ff8156,#ffa84b);mask:conic-gradient(#000 25%,#0000 0) 0 0/8px 8px,linear-gradient(#000,#0000);mask-composite:intersect}
main{width:100%;max-width:340px}
h1{margin:0 0 20px;font:800 30px/1.1 'Bricolage Grotesque',ui-sans-serif,system-ui,sans-serif;letter-spacing:-.03em;text-wrap:balance}
label{display:block;margin-bottom:8px;font-weight:600}
input{width:100%;height:48px;padding:0 14px;border:1px solid #2e2e33;border-radius:10px;background:#141416;color:inherit;font:inherit}
input[aria-invalid=true]{border-color:#ff5e69}
p{margin:8px 0 0;color:#ff8f97;font-size:15px}
.go{display:inline-flex;align-items:center;justify-content:center;width:100%;height:48px;margin-top:16px;border:0;border-radius:10px;background:#f4f4f5;color:#0b0b0b;font:inherit;font-weight:600;text-decoration:none;cursor:pointer;transition:background-color .15s}
.go:hover{background:#fff}
:focus-visible{outline:2px solid #ff8156;outline-offset:2px}`;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

function escapeHtml(text: string) {
  return text.replaceAll(/[&<>"']/g, (character) => ESCAPES[character]!);
}

function page(title: string, body: string, status: number) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY'
    }
  });
}

type PasswordPage = { action: string; returnTo: string; problem?: string; status?: number };

export function passwordPage({ action, returnTo, problem, status = 401 }: PasswordPage) {
  const invalid = problem ? ' aria-invalid="true" aria-describedby="problem"' : '';
  return page(
    'Password',
    `<form method="post" action="${escapeHtml(action)}"><input type="hidden" name="to" value="${escapeHtml(returnTo)}"><label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required autofocus${invalid}>${problem ? `<p id="problem" role="alert">${escapeHtml(problem)}</p>` : ''}<button class="go">Open</button></form>`,
    status
  );
}

type NoticePage = { title: string; status: number; link?: { label: string; href: string } };

export function noticePage({ title, status, link }: NoticePage) {
  const button = link ? `<a class="go" href="${escapeHtml(link.href)}">${escapeHtml(link.label)}</a>` : '';
  return page(title, `<h1>${escapeHtml(title)}</h1>${button}`, status);
}
