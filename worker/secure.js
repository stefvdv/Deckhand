/* Deckhand 4.151: what makes a page of ours safe to open, in one place.

   Our web pages (a shared deck, a draft, a game night for someone without the
   app) live on the same site as the app, and the app keeps an account's
   sign-in on the device. A script that does not belong on a page could read
   that. So every page tells the browser which script is ours, with a mark
   that is new for every visit (the nonce), and nothing else may run. Text
   from people (a deck's name, a player's name) is never trusted: it is
   escaped where it is written into a page, and this is the second lock. */
export const nonce = ()=>{ const b = new Uint8Array(16); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/=+$/, ''); };

/* 4.175: a link's secret (a calendar link, a guest link) is not kept readable.
   The database holds its hash, which is enough to find the link when it is
   opened, and a sealed copy so its owner can be shown the link again. The
   seal needs a secret of the server that is not in the database, so a copy
   of the database alone opens nothing. Without such a secret (a test set-up)
   nothing is sealed and the secret stays as it was. */
const hx = (b)=>Array.from(new Uint8Array(b), x=>x.toString(16).padStart(2, '0')).join('');
const b64 = (u)=>btoa(String.fromCharCode(...new Uint8Array(u))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb = (t)=>Uint8Array.from(atob(String(t).replace(/-/g, '+').replace(/_/g, '/')), c=>c.charCodeAt(0));
export const isLinkHash = (x)=>/^h[0-9a-f]{64}$/.test(String(x || ''));
export async function linkHash(x){ return 'h' + hx(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('deckhand-link|' + x))); }
const sealMat = (env)=>(env && (env.LINK_SEAL_KEY || env.FED_PRIVATE_KEY || env.SHARE_OWNER_KEY)) || '';
async function sealKey(env){
  const m = sealMat(env); if(!m) return null;
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode('deckhand-seal|' + m)), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
export async function sealText(env, x){
  try{ const k = await sealKey(env); if(!k) return '';
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return b64(iv) + '.' + b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(String(x))));
  }catch(e){ return ''; }
}
export async function openText(env, x){
  try{ const k = await sealKey(env), p = String(x || '').split('.'); if(!k || p.length !== 2) return null;
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb(p[0]) }, k, unb(p[1])));
  }catch(e){ return null; }
}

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
/* 4.164: wherever a page offers a Deckhand account: what it is for and what it
   means for your data. Keep it true to privacy.js. */
export function acctNote(nl){
  const T = (a, b)=>nl ? a : b;
  return `<div class="acct-note" style="margin:12px 0 0;padding:10px 12px;border:1px solid #26394a;border-radius:10px;background:#0f1d29;font:400 13px/1.45 system-ui,sans-serif;color:#a9bac9;text-align:left"><b style="color:#e6edf3">${T('Wat is een Deckhand-account?', 'What is a Deckhand account?')}</b><br>${T('Gratis. Het bewaart een kopie van je decks en collectie op al je toestellen, en is nodig voor vrienden, delen en ruilen.', 'Free. It keeps a copy of your decks and collection on all your devices, and friends, sharing and trading need it.')}<br>${T('We bewaren je e-mailadres, je naam en die kopie. Geen reclame, niets wordt verkocht, en vrienden zien je e-mailadres nooit. Verwijderen kan altijd.', 'We keep your email address, your name and that copy. No ads, nothing is sold, and friends never see your email address. You can delete it at any time.')} <a href="/api/privacy?l=${nl ? 'nl' : 'en'}" style="color:#d9b25f">Privacy</a></div>`;
}
export function secNote(nl){
  return `<a href="/api/privacy?l=${nl ? 'nl' : 'en'}#safe" style="flex:none;display:flex;align-items:center;justify-content:center;gap:6px;margin:0;padding:6px 10px;font:500 12.5px/1.2 system-ui,sans-serif;color:#a9bac9;text-decoration:none;background:#0b1620;border-bottom:1px solid #22384b">${LOCK}<span>${nl ? 'Beveiligde pagina' : 'Secure page'}</span></a>`;
}
