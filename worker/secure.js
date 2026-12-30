/* Deckhand 4.151: what makes a page of ours safe to open, in one place.

   Our web pages (a shared deck, a draft, a game night for someone without the
   app) live on the same site as the app, and the app keeps an account's
   sign-in on the device. A script that does not belong on a page could read
   that. So every page tells the browser which script is ours, with a mark
   that is new for every visit (the nonce), and nothing else may run. Text
   from people (a deck's name, a player's name) is never trusted: it is
   escaped where it is written into a page, and this is the second lock. */
export const nonce = ()=>{ const b = new Uint8Array(16); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/=+$/, ''); };

/* A value written into a page's script: no "<" (so no </script>), no line
   separators that end a string in older browsers. */
export const jsOut = (v)=>JSON.stringify(v === undefined ? null : v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/* On every answer: no guessing of file types, never inside someone else's
   page, always over https, and no address of ours passed on to other sites. */
export const SAFE = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'strict-transport-security': 'max-age=31536000' };

/* The headers of one of our pages. n: the nonce its own scripts carry. */
export function pageHeaders(n, more){
  return Object.assign({ 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': `default-src 'none'; img-src 'self' https: data:; style-src 'unsafe-inline'; script-src ${n ? `'nonce-${n}'` : "'none'"}; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` }, SAFE, more || {});
}

/* The small line at the top of a web page that says it is secured; a tap
   opens how. Its own styles, so it looks the same on every page. */
const LOCK = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#d9b25f" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>';
export function secNote(nl){
  return `<a href="/api/privacy?l=${nl ? 'nl' : 'en'}#safe" style="flex:none;display:flex;align-items:center;justify-content:center;gap:6px;margin:0;padding:6px 10px;font:500 12.5px/1.2 system-ui,sans-serif;color:#a9bac9;text-decoration:none;background:#0b1620;border-bottom:1px solid #22384b">${LOCK}<span>${nl ? 'Beveiligde pagina' : 'Secure page'}</span></a>`;
}
