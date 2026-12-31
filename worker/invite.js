/* Deckhand 4.87: the page behind an invite link, /d/P<code> (become friends)
   and /d/G<code> (join a playgroup). It used to jump straight into the app,
   which on a new device, or in a browser where you are not signed in, never
   said who invited you. Now it does: one button, and the code for whoever
   has Deckhand on this device already.
     GET /api/invite/<P|G><code>  -> { ok, k, name, by, n } or 404
   Nothing more than a name is shown, and only to whoever holds the code.
   4.90: also by ID, for a friend request that the other one still accepts:
   /d/<16 hex> for a player here, /d/mage-<12 hex> for one on mtgdeckhand.com.
   Whoever uses that app gets a button to it, with the ID of who invites. */
import { kvStore } from './store.js';
import { nonce, pageHeaders, secNote, acctNote } from './secure.js';   // 4.151
import { fedCaps, player, farFriendUrl } from './fedfriends.js';
export const INVITE_RE = /^(?:[PG][A-Z0-9]{8}|[0-9a-f]{16}|mage-?[0-9a-f]{12})$/;
const DAY = 86400000, KEEP = { P: 14 * DAY, G: 60 * DAY };   // the same as in profiles.js
export async function invitePeek(env, id){
  if(!env.DB || !INVITE_RE.test(id)) return null;
  if(/^mage/.test(id)) return { k: 'M', name: '', far: id.replace(/^mage-?/, 'mage-') };
  const pic = (p)=>/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(p.av || '') ? p.av : '';
  if(/^[0-9a-f]{16}$/.test(id)){ const x = await player(env.DB, id).catch(()=>null); return x ? { k: 'F', name: x.name === id ? '' : x.name, av: pic(x.p), pid: id } : null; }
  const st = kvStore(env.DB, 'prof'), k = id[0], inv = await st.get((k === 'P' ? 'pi:' : 'gi:') + id.slice(1), { type: 'json' });
  if(!inv || Date.now() - (inv.t || 0) > KEEP[k]) return null;
  if(k === 'P'){ const p = await st.get('p:' + inv.pid, { type: 'json' }); return p ? { k, name: p.name || '', av: pic(p), pid: inv.pid } : null; }
  const g = await st.get('g:' + inv.gid, { type: 'json' }); if(!g) return null;
  const o = await st.get('p:' + g.by, { type: 'json' });
  return { k, name: g.name || '', by: (o && o.name) || '', n: (g.members || []).length };
}
export async function onInviteApi(req, env, path, json, underLimit, ipKey){
  if(req.method !== 'GET') return json({ ok: false }, 405);
  if(!(await underLimit(env.DB, 'inv|' + ipKey, 300))) return json({ ok: false, error: 'limit' }, 429);
  const v = await invitePeek(env, path.split('/')[3] || '');
  return v ? json({ ok: true, k: v.k, name: v.name, by: v.by || '', n: v.n || 0 }) : json({ ok: false, error: 'code' }, 404);
}
export async function onInvitePage(req, env, id, site){
  const esc = (s)=>String(s == null ? '' : s).replace(/[&<>"']/g, c=>({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nl = /(^|,)\s*nl\b/i.test(req.headers.get('accept-language') || ''), T = (a, b)=>nl ? a : b, v = await invitePeek(env, id), G = id[0] === 'G';
  const code = v && v.far ? v.far : v && v.k === 'F' ? id : (G ? 'G-' : '') + id.slice(1, 5) + '-' + id.slice(5), go = '/?' + (G ? 'dg' : 'ds') + '=' + id;
  const far = v && v.pid && (await fedCaps(env)).includes('friends-v1') && await player(env.DB, v.pid).catch(()=>null) ? v.pid : '';   // 4.90: that app can only ask someone with an account
  const who = (v && v.name) || (v && v.far ? T('Een speler op mtgdeckhand.com', 'A player on mtgdeckhand.com') : T('Een speler', 'A player'));
  const title = !v ? T('Deze uitnodiging bestaat niet meer', 'This invite no longer exists') : G ? T(`Speel mee in “${v.name}”`, `Join “${v.name}”`) : T(`${who} nodigt je uit`, `${who} invites you`);
  const sub = !v ? T('Vraag om een nieuwe link.', 'Ask for a new link.') : G ? T(`Een speelgroep in Deckhand${v.by ? ' van ' + v.by : ''}. Jullie zien elkaars gedeelde decks.`, `A playgroup in Deckhand${v.by ? ' by ' + v.by : ''}. You see each other’s shared decks.`)
    : T('Word vrienden in Deckhand en bekijk elkaars decks.', 'Become friends in Deckhand and see each other’s decks.');
  const js = (x)=>JSON.stringify(x).replace(/</g, '\\u003c');
  const face = v && v.av ? `https://cards.scryfall.io/art_crop/front/${v.av[0]}/${v.av[1]}/${v.av}.jpg` : '/icon-192.png';
  const N = nonce();
  const html = `<!doctype html><html lang="${nl ? 'nl' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} — Deckhand</title>
<meta property="og:type" content="website"><meta property="og:site_name" content="Deckhand"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(sub)}"><meta property="og:image" content="${esc(site)}/og-image.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/icon-192.png">
${v ? `<script nonce="${N}">try{if(localStorage.getItem('admiral_app:account'))location.replace(${JSON.stringify(go)})}catch(e){}</script>` : ''}
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;background:linear-gradient(#0f1b26,#0a131b);color:#e6edf3;font:16px/1.5 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{width:100%;max-width:440px;padding:32px 22px calc(28px + env(safe-area-inset-bottom));text-align:center}
@media(min-width:700px){body{justify-content:center}}
.f{width:104px;height:104px;border-radius:50%;object-fit:cover;border:2px solid #e8be58;background:#000}
h1{font:600 27px/1.25 Georgia,serif;color:#e8be58;margin:18px 0 6px;overflow-wrap:anywhere}p{margin:0;color:#9fb3c4}
.b{display:block;width:100%;margin:26px 0 0;padding:15px;border:0;border-radius:12px;background:#e8be58;color:#1a1405;font:700 17px Inter,system-ui,sans-serif;text-decoration:none}
.c{margin:18px 0 0;padding:14px;border:1px solid #26394a;border-radius:12px;background:#162634;font-size:14px}
.r{margin:12px 0 0;border:1.5px solid #e8be58;background:none;color:#e8be58;padding:13px}.h{margin:12px 0 0;font-size:14px}.h b{color:#e6edf3;font-family:ui-monospace,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.c button{display:block;width:100%;margin:8px 0 0;padding:8px;border:0;background:none;color:#e6edf3;font:700 24px/1.2 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.06em;cursor:pointer;overflow-wrap:anywhere}.c small{color:#9fb3c4}
</style></head><body>${secNote(nl).replace('style="', 'style="position:fixed;top:0;left:0;right:0;')}<main>
<img class="f" id="f" src="${esc(face)}" alt="">
<h1>${esc(title)}</h1><p>${esc(sub)}</p>
${v ? `<div class="c"><small>${T('Heb je Deckhand al? Tik daar op Vrienden → Vriend zoeken en vul in:', 'Already have Deckhand? Tap Friends there → Find a friend, and enter:')}</small><button type="button" id="k" title="${T('Kopieer', 'Copy')}">${code}</button><small id="s">${T('Tik om te kopiëren', 'Tap to copy')}</small></div>` : ''}
<a class="b" href="${v ? go : '/'}">${T('Open Deckhand', 'Open Deckhand')}</a>
${acctNote(nl)}
${far ? `<a class="b r" id="r" target="_blank" rel="noopener" href="${esc(farFriendUrl(far))}">${T('Ik gebruik mtgdeckhand.com', 'I use mtgdeckhand.com')}</a><p class="h" id="h" hidden><span id="hc"></span> <b>${far}</b><br>${T('Plak het daar in Playgroup bij Add friends en tik op Find.', 'Paste it there in Playgroup under Add friends and tap Find.')}</p>` : ''}
</main><script nonce="${N}">(function(){var i=document.getElementById('f'),b=function(){i.src='/icon-192.png'};if(i.complete&&!i.naturalWidth)b();else i.addEventListener('error',b,{once:true})})()</script>${v ? `<script nonce="${N}">document.getElementById('k').onclick=function(){var s=document.getElementById('s');navigator.clipboard.writeText('${code}').then(function(){s.textContent=${JSON.stringify(T('Gekopieerd', 'Copied'))}},function(){})}</script>` : ''}${far ? `<script nonce="${N}">document.getElementById('r').addEventListener('click',function(){var h=document.getElementById('h'),c=document.getElementById('hc');h.hidden=false;c.textContent=${js(T('Het ID van ' + who + ':', 'The ID of ' + who + ':'))};try{navigator.clipboard.writeText('${far}').then(function(){c.textContent=${js(T('Gekopieerd, het ID van ' + who + ':', 'Copied, the ID of ' + who + ':'))}},function(){})}catch(e){}})</script>` : ''}</body></html>`;
  return new Response(html, { status: v ? 200 : 404, headers: pageHeaders(N, { 'cache-control': 'no-store' }) });
}
