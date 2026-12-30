/* Deckhand 4.139: friends from mtgdeckhand.com in a playgroup.
   Their app has no playgroups, so the invited friend gets a page of their own
   here: /g/group-<key>. It says who asks, lets them join, and then names the
   others, each with a link that opens their own app to become friends. After
   that both see each other's shared decks, each in their own app.
   In the group (kv prof 'g:<gid>'): far = { handle: { n, by, t, i, k, s, in } }
   The key points back: kv prof 'gf:<key>' = { gid, h }. */
import { kvStore } from './store.js';
import { tell } from './fedfriends.js';

export const GROUP_KEY = /^[A-Za-z0-9]{22}$/;
const DAYS = 60, live = (x)=>x && (x.in || Date.now() - (x.t || 0) < DAYS * 86400000), MATE = /^[0-9a-f]{16}$/;
export const farIn = (g)=>Object.entries(g.far || {}).filter(([, x])=>live(x)).map(([h, x])=>({ pid: h, name: x.n || '', in: !!x.in, sent: x.s === 'sent' }));
export const newKey = ()=>{ const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(22)); return Array.from(b, x=>A[x % A.length]).join(''); };
export async function farDrop(st, g, h){ const x = (g.far || {})[h]; if(!x) return false; delete g.far[h]; await st.delete('gf:' + x.k); return true; }
export async function farDropAll(st, g){ for(const h of Object.keys((g && g.far) || {})) await farDrop(st, g, h); }

export async function onGroupApi(req, env, json, underLimit, ipKey){
  if(!env.DB) return json({ ok: false, error: 'store' }, 503);
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const t = await req.text(); if(t.length > 500) return json({ ok: false, error: 'size' }, 413);
  let b; try{ b = JSON.parse(t); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  if(!b || !['get', 'join', 'leave'].includes(b.op) || !GROUP_KEY.test(typeof b.key === 'string' ? b.key : '')) return json({ ok: false, error: 'gone' });
  if(!(await underLimit(env.DB, 'pgf|' + ipKey, 600))) return json({ ok: false, error: 'limit' }, 429);
  const st = kvStore(env.DB, 'prof'), at = await st.get('gf:' + b.key, { type: 'json' }), g = at && await st.get('g:' + at.gid, { type: 'json' }), x = g && (g.far || {})[at.h];
  if(!x || x.k !== b.key || !live(x)) return json({ ok: false, error: 'gone' });
  const people = async ()=>(await Promise.all((g.members || []).slice(0, 40).map(async m=>{ const p = await st.get('p:' + m, { type: 'json' }); return p ? [m, p] : null; }))).filter(Boolean);
  if(b.op === 'join' && !x.in){
    x.in = Date.now(); await st.setJSON('g:' + at.gid, g);
    for(const [m, p] of await people()) await tell(env.DB, m, p, { k: 'gjoin', from: at.h, name: x.n || '', gid: at.gid, gn: g.name || '' });
  }
  if(b.op === 'leave'){ await farDrop(st, g, at.h); await st.setJSON('g:' + at.gid, g); return json({ ok: true, left: true }); }
  const l = await people(), links = x.in ? ((await env.DB.prepare("SELECT pid, st FROM fed_link WHERE other = ? AND st <> 'removed'").bind(at.h).all()).results || []) : [];
  const by = l.find(([m])=>m === x.by);
  return json({ ok: true, name: g.name || '', by: (by && by[1].name) || '', me: x.n || '', in: !!x.in, n: l.length + farIn(g).filter(y=>y.in && y.pid !== at.h).length,
    people: x.in ? l.map(([m, p])=>({ n: p.name || '', d: (p.decks || []).length, st: (links.find(y=>y.pid === m) || {}).st || '', ...(MATE.test(m) ? { id: m } : {}) })) : [], far: x.in ? farIn(g).filter(y=>y.in && y.pid !== at.h).map(y=>y.name) : [] });
}

/* the page: read from the foot up, like the app */
export function groupPage(req, key){
  const nl = /^nl/i.test(req.headers.get('accept-language') || ''), T = (a, b)=>nl ? a : b, ok = GROUP_KEY.test(key);
  const W = { ask: T('nodigt je uit voor de speelgroep', 'invites you to the playgroup'), one: T('Je bent uitgenodigd voor de speelgroep', 'You are invited to the playgroup'), pl: T('spelers', 'players'), pl1: T('speler', 'player'), join: T('Doe mee', 'Join'), in: T('Je doet mee', 'You are in'), who: T('Spelers in deze groep', 'Players in this group'), add: T('Word vrienden', 'Become friends'), fr: T('vriend', 'friend'), wait: T('gevraagd', 'asked'),
    why: T('Word vrienden, dan zien jullie elkaars gedeelde decks in je eigen app.', 'Become friends to see each other’s shared decks in your own app.'), leave: T('Verlaat de groep', 'Leave the group'), sure: T('Tik nog eens om te verlaten', 'Tap again to leave'), left: T('Je hebt de groep verlaten.', 'You have left the group.'), gone: T('Deze uitnodiging bestaat niet meer.', 'This invitation no longer exists.'), off: T('Geen verbinding. Probeer het zo nog eens.', 'No connection. Try again in a moment.'), deck: 'deck', decks: 'decks' };
  const html = `<!doctype html><html lang="${nl ? 'nl' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>Deckhand ${T('speelgroep', 'playgroup')}</title>
<meta property="og:title" content="${T('Doe mee met onze speelgroep', 'Join our playgroup')}"><meta property="og:description" content="Deckhand">
<style>*{box-sizing:border-box}body{margin:0;height:100dvh;background:#0f1b26;color:#e6edf3;font:16px/1.45 system-ui,sans-serif}main{height:100%;overflow-y:auto;display:flex;flex-direction:column-reverse;gap:12px;padding:16px 14px calc(16px + env(safe-area-inset-bottom));max-width:560px;margin:0 auto}
main>:last-child{margin-top:auto}section{flex:none;background:#162736;border:1px solid #2a4054;border-radius:14px;padding:14px}h1{flex:none;font:600 25px/1.3 Georgia,serif;margin:0;text-align:center;color:#d9b25f;overflow-wrap:anywhere}h2{font-size:14px;margin:0 0 6px;color:#a9bac9;font-weight:600}.sub{color:#a9bac9;text-align:center;margin:0}
button,a.b{font:600 16px system-ui,sans-serif;color:#e6edf3;background:#20384c;border:1px solid #365169;border-radius:11px;padding:11px 14px;cursor:pointer;min-height:46px;text-decoration:none;display:inline-flex;align-items:center;justify-content:center}button.on{flex:none;background:#d9b25f;border-color:#d9b25f;color:#241a04;min-height:52px}button.t{flex:none;background:none;border:none;color:#a9bac9;font-weight:500}
.row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid #2a4054;min-height:54px}.row:first-of-type{border-top:none}.row b{display:block;overflow-wrap:anywhere}.row small{color:#a9bac9}.row i{font-style:normal;color:#a9bac9;white-space:nowrap}.row a{white-space:nowrap}.msg{text-align:center;color:#a9bac9;padding:30px 0}</style></head><body><main id="m"><p class="msg">…</p></main>
<script>(()=>{const K=${JSON.stringify(ok ? key : '')},W=${JSON.stringify(W)},$=document.getElementById('m');let sure=0;
const e=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';'),msg=t=>{$.innerHTML='<p class="msg">'+t+'</p>'};
const call=async op=>{try{const r=await fetch('/api/group',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({key:K,op})});return await r.json()}catch(x){return null}};
const draw=j=>{if(!j)return msg(W.off);if(j.left)return msg(W.left);if(!j.ok)return msg(j.error==='gone'?W.gone:W.off);
$.innerHTML=j.in?'<button class="t" data-op="leave">'+W.leave+'</button><section><h2>'+W.who+'</h2>'+j.people.map(p=>'<div class="row"><span><b>'+e(p.n||'?')+'</b><small>'+p.d+' '+(p.d===1?W.deck:W.decks)+'</small></span>'+(p.st==='accepted'?'<i>'+W.fr+'</i>':p.st?'<i>'+W.wait+'</i>':p.id?'<a class="b" href="https://mtgdeckhand.com/share?invite='+encodeURIComponent(p.id+'@deckhand')+'">'+W.add+'</a>':'')+'</div>').join('')+j.far.map(n=>'<div class="row"><span><b>'+e(n||'?')+'</b><small>mtgdeckhand.com</small></span></div>').join('')+'</section><p class="sub">'+W.why+'</p><h1>'+e(j.name)+'</h1>'
:'<button class="on" data-op="join">'+W.join+'</button><p class="sub">'+j.n+' '+(j.n===1?W.pl1:W.pl)+'</p>'+'<p class="sub">'+(j.by?e(j.by)+' '+W.ask:W.one)+'</p><h1>'+e(j.name)+'</h1>';$.scrollTop=0};
$.addEventListener('click',async x=>{const b=x.target.closest('button[data-op]');if(!b)return;if(b.dataset.op==='leave'&&!sure){sure=1;b.textContent=W.sure;return}b.disabled=true;sure=0;const j=await call(b.dataset.op);if(j)draw(j);else b.disabled=false});
if(K)call('get').then(draw);else msg(W.gone);document.addEventListener('visibilitychange',()=>{if(!document.hidden&&K&&!sure)call('get').then(j=>{if(j)draw(j)})})})()</script></body></html>`;
  return new Response(req.method === 'HEAD' ? null : html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" } });
}
