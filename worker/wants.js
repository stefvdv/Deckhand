/* 4.8: a shared Wants list.
   The owner publishes the cards they are looking for and gets one fixed
   link: /d/W<code>. Anyone with the link -- in the app or in a browser,
   no account needed -- ticks the cards they have and sends that as an
   offer. The owner gets a notice (the same inbox as the friend notices)
   and sees every offer, ready to turn into a trade.

   Store (kv 'wants'):
     w:<id>     { o: owner pid, name, lang, t, cards: [{n,q,img,eur,s}], offers: [...] }
     wo:<pid>   the owner's list id (one list per person, the link stays the same)

   POST /api/wants  { action, ... }
     pub    { key, name, lang, cards }         -> { id }      (owner)
     get    { id }                             -> the list, without the offers
     offer  { id, rid, name, key?, cards, note }              (anyone)
     offers { key }                            -> { id, offers } (owner)
     odel   { key, rid }                       -> remove an offer (owner)
     unpub  { key }                            -> the link stops working */
import { kvStore } from './store.js';
import { nonce, pageHeaders, secNote } from './secure.js';   // 4.151
import { wake } from './push.js';   // 4.132
import { whoIs } from './accounts.js';   // 4.75: also a signed-in device's key

const MAX_CARDS = 1000, MAX_OFFERS = 150, MAX_EVENTS = 60;
const W_RE = /^W[A-Z0-9]{8}$/, RID_RE = /^[a-f0-9]{24,48}$/, KEY_RE = /^[0-9a-f]{32}$/;
const sha = async (s)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(b=>b.toString(16).padStart(2, '0')).join('');
const clean = (v, n)=>String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v)=>{ const n = Number(v); return isFinite(n) ? n : null; };
const img = (u)=>/^https:\/\/[a-z0-9.-]+\/[^'"()<>\s\\]*$/i.test(String(u || '')) ? String(u).slice(0, 300) : '';
const newId = ()=>{ const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = new Uint8Array(8); crypto.getRandomValues(b); return 'W' + Array.from(b).map(x=>A[x % A.length]).join(''); };
const cleanCards = (a)=>{
  const seen = new Set(), out = [];
  for(const c of (Array.isArray(a) ? a : [])){
    const n = clean(c && c.n, 140); if(!n || seen.has(n)) continue;
    seen.add(n);
    const e = num(c.eur);
    out.push({ n, q: Math.max(1, Math.min(99, Math.round(num(c.q) || 1))), img: img(c.img), eur: e != null && e >= 0 && e < 100000 ? Math.round(e * 100) / 100 : null, s: clean(c.s, 12) });
    if(out.length >= MAX_CARDS) break;
  }
  return out;
};
const pub = (w, id)=>({ id, o: w.o, name: w.name || '', lang: w.lang || 'en', t: w.t || 0, cards: w.cards || [] });

export async function onWantsApi(req, env, json, underLimit){
  const db = env.DB;
  if(!db) return json({ ok: false, error: 'store' }, 503);
  const st = kvStore(db, 'wants');
  if(req.method === 'GET'){
    const id = new URL(req.url).searchParams.get('id') || '';
    if(!W_RE.test(id)) return json({ ok: false, error: 'id' }, 400);
    const w = await st.get('w:' + id, { type: 'json' });
    return w ? json({ ok: true, list: pub(w, id) }) : json({ ok: false, error: 'gone' }, 404);
  }
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const text = await req.text();
  if(!text || text.length > 400_000) return json({ ok: false, error: 'size' }, 413);
  let body; try{ body = JSON.parse(text); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  const a = String(body.action || '');
  const ip = req.headers.get('cf-connecting-ip') || '';
  const owner = async ()=>{
    const key = String(body.key || '');
    if(!KEY_RE.test(key)) return null;
    const pid = (await whoIs(db, key)).pid; if(!pid) return null;
    const id = await st.get('wo:' + pid);
    return { pid, id: W_RE.test(id || '') ? id : null };
  };

  if(a === 'get'){
    const id = String(body.id || '');
    if(!W_RE.test(id)) return json({ ok: false, error: 'id' }, 400);
    const w = await st.get('w:' + id, { type: 'json' });
    return w ? json({ ok: true, list: pub(w, id) }) : json({ ok: false, error: 'gone' }, 404);
  }
  if(a === 'pub'){
    const me = await owner(); if(!me) return json({ ok: false, error: 'key' }, 400);
    if(!(await underLimit(db, 'wp|' + me.pid, 300))) return json({ ok: false, error: 'limit' }, 429);
    let id = me.id, w = id ? await st.get('w:' + id, { type: 'json' }) : null;
    if(!w){ id = newId(); w = { o: me.pid, offers: [] }; await st.set('wo:' + me.pid, id); }
    w.o = me.pid; w.name = clean(body.name, 40); w.lang = body.lang === 'nl' ? 'nl' : body.lang ? 'en' : (w.lang || 'en');
    w.cards = cleanCards(body.cards); w.t = Date.now();
    await st.setJSON('w:' + id, w);
    return json({ ok: true, id, offers: (w.offers || []).length });
  }
  if(a === 'unpub'){
    const me = await owner(); if(!me) return json({ ok: false, error: 'key' }, 400);
    if(me.id){ await st.delete('w:' + me.id); await st.delete('wo:' + me.pid); }
    return json({ ok: true });
  }
  if(a === 'offers' || a === 'odel'){
    const me = await owner(); if(!me) return json({ ok: false, error: 'key' }, 400);
    if(!me.id) return json({ ok: true, id: null, offers: [] });
    const w = await st.get('w:' + me.id, { type: 'json' });
    if(!w) return json({ ok: true, id: null, offers: [] });
    if(a === 'odel'){
      const rid = String(body.rid || '');
      w.offers = (w.offers || []).filter(o=>o.rid !== rid);
      await st.setJSON('w:' + me.id, w);
    }
    return json({ ok: true, id: me.id, offers: (w.offers || []).slice().sort((x, y)=>(y.t || 0) - (x.t || 0)) });
  }
  if(a === 'offer'){
    const id = String(body.id || ''), rid = String(body.rid || '');
    if(!W_RE.test(id) || !RID_RE.test(rid)) return json({ ok: false, error: 'id' }, 400);
    const name = clean(body.name, 40);
    if(name.length < 2) return json({ ok: false, error: 'name' }, 400);
    if(!(await underLimit(db, 'wf|' + await sha(ip), 40)) || !(await underLimit(db, 'wf|all', 5000))) return json({ ok: false, error: 'limit' }, 429);
    const w = await st.get('w:' + id, { type: 'json' });
    if(!w) return json({ ok: false, error: 'gone' }, 404);
    const want = new Map((w.cards || []).map(c=>[c.n, c]));
    const cards = [];
    for(const c of (Array.isArray(body.cards) ? body.cards : [])){
      const n = clean(c && c.n, 140), wc = want.get(n);
      if(!wc || cards.some(x=>x.n === n)) continue;
      cards.push({ n, q: Math.max(1, Math.min(wc.q || 1, Math.round(num(c.q) || 1))) });
    }
    const key = String(body.key || '');
    const from = KEY_RE.test(key) ? (await whoIs(db, key)).pid || '' : '';
    if(from && from === w.o) return json({ ok: false, error: 'own' }, 400);
    let offers = (w.offers || []).filter(o=>o.rid !== rid);
    const had = (w.offers || []).length !== offers.length;
    if(cards.length){
      offers.push({ rid, name, pid: from, cards, note: clean(body.note, 300), t: Date.now() });
      offers = offers.sort((x, y)=>(x.t || 0) - (y.t || 0)).slice(-MAX_OFFERS);
    }
    w.offers = offers;
    await st.setJSON('w:' + id, w);
    // the owner hears of it in the same inbox as the friend notices
    if(cards.length){
      const ps = kvStore(db, 'prof');
      const op = await ps.get('p:' + w.o, { type: 'json' });
      if(!(op && op.prefs && (op.prefs.trd === false || (op.prefs.trd == null && op.prefs.new === false)))){   // 4.18: its own switch
        const box = (await ps.get('pn:' + w.o, { type: 'json' })) || { seq: 0, ev: [] };
        box.seq = (box.seq || 0) + 1;
        const names = cards.map(c=>(c.q > 1 ? c.q + 'x ' : '') + c.n);
        const x = cards.length + ' \u00b7 ' + names.slice(0, 4).join(', ') + (names.length > 4 ? ' \u2026' : '');
        box.ev = (box.ev || []).concat([{ n: box.seq, from, name, t: Date.now(), k: 'want', x: x.slice(0, 200), wid: id, ed: had ? 1 : 0 }]).slice(-MAX_EVENTS);
        await ps.setJSON('pn:' + w.o, box); wake(w.o);
      }
    }
    return json({ ok: true, n: cards.length });
  }
  if(a === 'mine'){   // what I offered on this list before (to show it again)
    const id = String(body.id || ''), rid = String(body.rid || '');
    if(!W_RE.test(id) || !RID_RE.test(rid)) return json({ ok: false, error: 'id' }, 400);
    const w = await st.get('w:' + id, { type: 'json' });
    if(!w) return json({ ok: false, error: 'gone' }, 404);
    const o = (w.offers || []).find(x=>x.rid === rid);
    return json({ ok: true, offer: o ? { name: o.name, cards: o.cards, note: o.note, t: o.t } : null });
  }
  return json({ ok: false, error: 'action' }, 400);
}

/* the page a browser sees: tick what you have, send it */
export async function onWantsPage(req, env, id, site){
  const esc = (s)=>String(s == null ? '' : s).replace(/[&<>"']/g, c=>({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const w = env.DB ? await kvStore(env.DB, 'wants').get('w:' + id, { type: 'json' }) : null;
  if(!w) return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Deckhand</title><body style="background:#0f1b26;color:#e6edf3;font:16px system-ui;padding:40px;text-align:center"><p>Deze Wants-lijst bestaat niet (meer). · This Wants list does not exist (any more).</p><p><a style="color:#e8be58" href="${esc(site)}/">Deckhand</a></p>`, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
  const nl = w.lang === 'nl', T = (a, b)=>nl ? a : b;
  const who = w.name || T('Iemand', 'Someone');
  const cards = (w.cards || []).slice().sort((a, b)=>a.n.localeCompare(b.n));
  const total = cards.reduce((t, c)=>t + (c.eur || 0) * (c.q || 1), 0);
  const rows = cards.map((c, i)=>`<label class="c" data-i="${i}"><input type="checkbox" value="${i}"><span class="im">${c.img ? `<img loading="lazy" src="${esc(c.img)}" alt="">` : ''}</span><span class="t"><b>${esc(c.n)}</b><span>${c.q > 1 ? c.q + '× · ' : ''}${c.eur != null ? '€' + c.eur.toFixed(2) : ''}</span></span><span class="qq"><button type="button" data-d="-1">−</button><i>1</i><button type="button" data-d="1">+</button></span></label>`).join('');
  const N = nonce();
  const html = `<!doctype html><html lang="${nl ? 'nl' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(T('Gezocht door ' + who, 'Wanted by ' + who))} — Deckhand</title>
<meta property="og:title" content="${esc(T('Gezocht door ' + who, 'Wanted by ' + who))}"><meta property="og:description" content="${esc(cards.length + ' ' + T('kaarten · vink aan wat je hebt', 'cards · tick what you have'))}">
<link rel="icon" href="${esc(site)}/icon-192.png">
<script nonce="${N}">try{for(var i=0;i<localStorage.length;i++){if(String(localStorage.key(i)).indexOf('admiral_app:')===0){location.replace('/?ds=${id}');break}}}catch(e){}</script>
<style>
:root{--bg:#0f1b26;--panel:#162634;--line:#26394a;--ink:#e6edf3;--sub:#9fb3c4;--brass:#e8be58;--w:#5cc489}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding-bottom:150px}
.wrap{max-width:900px;margin:0 auto;padding:0 16px}h1{font-family:Georgia,serif;color:var(--brass);font-size:clamp(24px,5vw,34px);margin:24px 0 4px}
.sub{color:var(--sub);margin:0 0 14px}.btn{appearance:none;border:1.5px solid var(--brass);background:transparent;color:var(--brass);border-radius:10px;padding:10px 14px;font:600 14px Inter,system-ui,sans-serif;cursor:pointer;text-decoration:none;display:inline-block}
.btn.main{background:var(--brass);color:#1a1405}.btn:disabled{opacity:.5}
.list{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px}
.c{display:flex;align-items:center;gap:10px;background:var(--panel);border:1.5px solid var(--line);border-radius:12px;padding:8px;cursor:pointer}
.c input{width:20px;height:20px;accent-color:var(--brass);flex:none}.c.on{border-color:var(--brass)}
.im{width:44px;flex:none}.im img{width:44px;border-radius:4px;display:block}.t{flex:1;min-width:0;display:flex;flex-direction:column}.t b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.t span{color:var(--sub);font-size:13px}
.qq{display:none;align-items:center;gap:6px}.c.on.m .qq{display:flex}.qq button{width:28px;height:28px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--ink);font-size:16px}.qq i{font-style:normal;min-width:14px;text-align:center}
.bar{position:fixed;left:0;right:0;bottom:0;background:var(--panel);border-top:1px solid var(--line);padding:12px 16px}
.bar .wrap{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.bar input{flex:1 1 160px;background:var(--bg);border:1px solid var(--line);color:var(--ink);border-radius:8px;padding:10px;font:inherit}
.st{flex-basis:100%;color:var(--w);font-size:14px}.f{display:flex;gap:8px;flex-wrap:wrap;margin:0 0 14px}
footer{color:var(--sub);font-size:12px;text-align:center;margin:26px 0}footer a{color:var(--brass)}
</style></head><body>${secNote(nl)}<div class="wrap">
<h1>${esc(T('Gezocht door ' + who, 'Wanted by ' + who))}</h1>
<p class="sub">${cards.length} ${T('kaarten', 'cards')}${total ? ' · €' + total.toFixed(2) : ''} · ${T('Vink aan wat je hebt en stuur het naar', 'Tick what you have and send it to')} ${esc(who)}.</p>
<div class="f"><a class="btn" href="${esc(site)}/?ds=${id}">${T('Open in Deckhand', 'Open in Deckhand')}</a><input id="q" placeholder="${T('Zoek een kaart…', 'Find a card…')}" style="flex:1 1 180px;background:var(--panel);border:1px solid var(--line);color:var(--ink);border-radius:10px;padding:10px;font:inherit"></div>
<div class="list" id="L">${rows}</div>
<footer>${T('Gemaakt met', 'Made with')} <a href="${esc(site)}/">Deckhand</a> · ${T('Kaartbeelden via Scryfall. Onofficiële Fan Content, toegestaan onder het Fan Content-beleid.', 'Card images via Scryfall. Unofficial Fan Content permitted under the Fan Content Policy.')}</footer>
</div>
<div class="bar"><div class="wrap"><input id="nm" maxlength="40" placeholder="${T('Je naam', 'Your name')}" autocomplete="name"><input id="nt" maxlength="300" placeholder="${T('Bericht (mag leeg)', 'Message (optional)')}"><button class="btn main" id="go" disabled>${T('Versturen', 'Send')}</button><div class="st" id="st"></div></div></div>
<script nonce="${N}">
var ID=${JSON.stringify(id)},C=${JSON.stringify(cards.map(c=>({ n: c.n, q: c.q || 1 }))).replace(/</g, '\\u003c')},K='dh_want_'+ID,M=${JSON.stringify({ send: T('Versturen', 'Send'), n: T('Stuur ', 'Send '), k: T(' kaart', ' card'), ks: T(' kaarten', ' cards'), ok: T('Verstuurd! ', 'Sent! ') + who + T(' krijgt een melding.', ' will be told.'), err: T('Versturen lukte niet. Probeer het later.', 'Could not send. Try again later.'), name: T('Vul je naam in.', 'Fill in your name.'), lim: T('Even rustig aan — probeer het later.', 'Slow down — try again later.'), prev: T('Je stuurde eerder: ', 'You sent before: ') }).replace(/</g, '\\u003c')};
var L=document.getElementById('L'),go=document.getElementById('go'),st=document.getElementById('st'),q={};
function rid(){var r=null;try{r=localStorage.getItem(K)}catch(e){}if(!r){var a=new Uint8Array(16);crypto.getRandomValues(a);r=Array.from(a).map(function(b){return(b<16?'0':'')+b.toString(16)}).join('');try{localStorage.setItem(K,r)}catch(e){}}return r}
function count(){var n=0;L.querySelectorAll('.c.on').forEach(function(l){n+=q[l.dataset.i]||1});go.disabled=!n;go.textContent=n?M.n+n+(n===1?M.k:M.ks):M.send}
L.querySelectorAll('.c').forEach(function(l){var i=+l.dataset.i,cb=l.querySelector('input');if(C[i].q>1)l.classList.add('m');
cb.addEventListener('change',function(){l.classList.toggle('on',cb.checked);count()});
l.querySelectorAll('[data-d]').forEach(function(b){b.addEventListener('click',function(ev){ev.preventDefault();ev.stopPropagation();var v=Math.max(1,Math.min(C[i].q,(q[i]||1)+(+b.dataset.d)));q[i]=v;l.querySelector('.qq i').textContent=v;count()})})});
document.getElementById('q').addEventListener('input',function(e){var s=e.target.value.toLowerCase();L.querySelectorAll('.c').forEach(function(l){l.style.display=!s||C[+l.dataset.i].n.toLowerCase().indexOf(s)>=0?'':'none'})});
try{var nm0=localStorage.getItem('dh_want_name');if(nm0)document.getElementById('nm').value=nm0}catch(e){}
fetch('/api/wants',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'mine',id:ID,rid:rid()})}).then(function(x){return x.json()}).then(function(j){if(!j||!j.offer)return;var has={};j.offer.cards.forEach(function(c){has[c.n]=c.q});
L.querySelectorAll('.c').forEach(function(l){var i=+l.dataset.i;if(has[C[i].n]){l.querySelector('input').checked=true;l.classList.add('on');q[i]=has[C[i].n];l.querySelector('.qq i').textContent=q[i]}});
if(j.offer.note)document.getElementById('nt').value=j.offer.note;st.textContent=M.prev+j.offer.cards.length+(j.offer.cards.length===1?M.k:M.ks);count()},function(){});
go.addEventListener('click',function(){var n=document.getElementById('nm').value.trim();if(n.length<2){st.textContent=M.name;return}try{localStorage.setItem('dh_want_name',n)}catch(e){}
var cards=[];L.querySelectorAll('.c.on').forEach(function(l){var i=+l.dataset.i;cards.push({n:C[i].n,q:q[i]||1})});go.disabled=true;
fetch('/api/wants',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action:'offer',id:ID,rid:rid(),name:n,note:document.getElementById('nt').value.trim(),cards:cards})}).then(function(x){return x.json()}).then(function(j){go.disabled=false;st.textContent=j&&j.ok?M.ok:(j&&j.error==='limit'?M.lim:M.err)},function(){go.disabled=false;st.textContent=M.err})});
</script></body></html>`;
  return new Response(html, { headers: pageHeaders(N, { 'cache-control': 'no-cache' }) });
}
