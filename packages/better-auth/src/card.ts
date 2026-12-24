const FRAME_ID = 'kars-id-card';
const HIDDEN_KEY = 'kars-id-card-hidden-until';
const HIDE_FOR_MS = 24 * 60 * 60 * 1000;
const ENTER_MS = 350;

export type KarsIdCardOptions = {
  /** Where Better Auth runs in your app. */
  basePath?: string;
};

function isHidden() {
  try {
    return Number(localStorage.getItem(HIDDEN_KEY)) > Date.now();
  } catch {
    return false;
  }
}

function hideForNow() {
  try {
    localStorage.setItem(HIDDEN_KEY, String(Date.now() + HIDE_FOR_MS));
  } catch {
    // Storage can be blocked. The card then comes back on the next page.
  }
}

/**
 * Shows a small "Sign in with KARS ID" card in the top right corner. Call it on pages for people who are signed out.
 * Nothing shows unless this browser is signed in to KARS ID and that person can open the app.
 * @returns A function that removes the card.
 */
export function showKarsIdCard({ basePath = '/api/auth' }: KarsIdCardOptions = {}) {
  if (isHidden() || document.getElementById(FRAME_ID)) return () => {};

  const frame = document.createElement('iframe');
  frame.id = FRAME_ID;
  frame.src = `${basePath}/kars-id/card`;
  frame.title = 'Sign in with KARS ID';
  // The frame is see-through only while both sides use the same colour scheme.
  frame.style.cssText = `position:fixed;top:16px;right:16px;z-index:2147483647;width:min(360px,calc(100vw - 32px));height:0;border:0;border-radius:24px;box-shadow:0 24px 60px -20px #000c,0 0 0 1px #ffffff14;color-scheme:dark;visibility:hidden`;

  function remove() {
    removeEventListener('message', listen);
    frame.remove();
  }

  function listen(event: MessageEvent) {
    if (event.source !== frame.contentWindow || !event.data?.karsId) return;
    if (event.data.karsId === 'close') {
      hideForNow();
      remove();
      return;
    }
    frame.style.height = `${Number(event.data.height)}px`;
    if (frame.style.visibility === 'visible') return;
    frame.style.visibility = 'visible';
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    frame.animate(
      [
        { opacity: 0, transform: still ? 'none' : 'translateY(-12px)' },
        { opacity: 1, transform: 'none' }
      ],
      { duration: ENTER_MS, easing: 'cubic-bezier(0.215, 0.61, 0.355, 1)' }
    );
  }

  addEventListener('message', listen);
  document.body.append(frame);
  return remove;
}
