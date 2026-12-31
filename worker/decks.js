/* Deckhand 2.83: short deck links.
   The app sends a deck here once (POST /api/deck) and gets a short code; the
   link /d/<code> is a public deck page -- no app, no invitation needed --
   with copy buttons for Moxfield / Archidekt, the stats and the deck log.
   GET /api/deck/<code> gives the app the deck back ("Open in Deckhand").
   Sharing the same deck again updates the same link: the device proves it
   is the one that made it with its own secret key (only a hash is kept). */
import { INVITE_RE, onInvitePage } from './invite.js';
import { onWantsPage } from './wants.js';
import { kvStore } from './store.js';
import { nonce, jsOut, pageHeaders, secNote, acctNote } from './secure.js';   // 4.151
import { oldAppsOut } from './release.js';
import { fedCaps, player, farDeckUrl } from './fedfriends.js';

const MAX = 400_000;                       // characters of one shared deck
const ID_RE = /^[A-Za-z0-9]{8}$/, FID = /^[0-9a-f]{16}$/;   // fid (4.90): who shares it, to become friends with
const esc = (s)=>String(s == null ? '' : s).replace(/[&<>"']/g, c=>({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sha = async (s)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(b=>b.toString(16).padStart(2, '0')).join('');
const newId = ()=>{
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return Array.from(b).map(x=>A[x % A.length]).join('');
};

/* POST /api/deck  { key, id?, deck }      -> { ok, id }
   POST /api/deck  { key, id, revoke:true } -> { ok }
   GET  /api/deck/<id>                      -> the deck */
export async function onDeckApi(req, env, path, json, underLimit){
  const db = env.DB;
  if(!db) return json({ ok: false, error: 'store' }, 503);
  const st = kvStore(db, 'deck');
  const sub = path.split('/')[4] || '';
  if(sub) return onDeckAsk(req, db, st, path.split('/')[3] || '', sub, json, underLimit);
  if(req.method === 'GET'){
    const id = path.split('/')[3] || '';
    if(!ID_RE.test(id)) return json({ ok: false, error: 'id' }, 400);
    const rec = await st.get(id, { type: 'json' });
    if(!rec || !rec.d) return json({ ok: false, error: 'gone' }, 404);
    return json({ ok: true, id, deck: rec.d });
  }
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const text = await req.text();
  if(!text || text.length > MAX + 2000) return json({ ok: false, error: 'size' }, 413);
  let body; try{ body = JSON.parse(text); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  const key = String(body.key || '');
  if(!/^[0-9a-f]{32,64}$/.test(key)) return json({ ok: false, error: 'key' }, 400);
  const owner = await sha('deck|' + key);
  let id = String(body.id || '');
  if(id && !ID_RE.test(id)) id = '';
  const old = id ? await st.get(id, { type: 'json' }) : null;
  if(old && old.o !== owner) id = '';                       // not this device's link: a new one
  if(body.revoke){
    // 4.78: the content goes, the fact that it was withdrawn stays (another server then hears 410, not 404)
    if(id && old){ await st.setJSON(id, { o: owner, gone: Date.now() }); }
    return json({ ok: true });
  }
  if(body.games !== undefined && !body.deck){   // 4.86: only the games of a deck that is shared already
    if(!id || !old || !old.d) return json({ ok: false, error: 'gone' }, 404);
    if(!(await underLimit(db, 'dk|' + await sha(req.headers.get('cf-connecting-ip') || ''), 120)) || !(await underLimit(db, 'dk|all', 5000))) return json({ ok: false, error: 'limit' }, 429);
    const g = body.games && typeof body.games === 'object' ? body.games : null, wr = body.wr && typeof body.wr === 'object' ? { w: +body.wr.w || 0, l: +body.wr.l || 0 } : null;
    const d = Object.assign({}, old.d, { games: g, t: Date.now() }); if(FID.test(body.fid || '')) d.fid = body.fid; if(d.x) d.x = Object.assign({}, d.x, { wr });
    if(JSON.stringify(d).length > MAX) return json({ ok: false, error: 'size' }, 413);
    await st.setJSON(id, { o: owner, d });
    return json({ ok: true, id });
  }
  const deck = body.deck;
  if(!deck || typeof deck !== 'object' || !deck.name) return json({ ok: false, error: 'deck' }, 400);
  const ip = req.headers.get('cf-connecting-ip') || '';
  if(!(await underLimit(db, 'dk|' + await sha(ip), 120)) || !(await underLimit(db, 'dk|all', 5000))) return json({ ok: false, error: 'limit' }, 429);
  if(!id || !old || old.gone){ for(let i = 0; i < 5; i++){ id = newId(); if(!(await st.get(id))) break; } }
  deck.t = Date.now();
  await st.setJSON(id, { o: owner, d: deck });
  return json({ ok: true, id });
}

/* 2.86: someone without Deckhand asks the person who shared a deck for an
   invitation. The deck page sends the ask; the sharer's app sees it, passes
   it on to the maker (the share gate), and the answer -- with the maker's
   reason and, on a yes, the invite -- comes back here for the asker.
   POST /api/deck/<id>/ask      { rid, name, msg }       the asker
   GET  /api/deck/<id>/ask?rid=                          the asker's status
   POST /api/deck/<id>/asks     { key }                  the sharer: open asks
   POST /api/deck/<id>/ask-set  { key, rid, st, why?, invite? }  the sharer */
const RID_RE = /^[a-f0-9]{24,48}$/;
const clean = (v, n)=>String(v || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
async function onDeckAsk(req, db, st, id, sub, json, underLimit){
  if(!ID_RE.test(id)) return json({ ok: false, error: 'id' }, 400);
  const ak = kvStore(db, 'deckask');
  const pub = (r)=>({ ok: true, st: r.st, why: r.why || '', invite: r.st === 'ok' ? (r.invite || '') : '' });
  if(sub === 'ask' && req.method === 'GET'){
    const rid = new URL(req.url).searchParams.get('rid') || '';
    const r = RID_RE.test(rid) ? await ak.get('r:' + rid, { type: 'json' }) : null;
    if(!r || r.id !== id) return json({ ok: false, error: 'none' }, 404);
    return json(pub(r));
  }
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const text = await req.text();
  if(!text || text.length > 4000) return json({ ok: false, error: 'size' }, 413);
  let body; try{ body = JSON.parse(text); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  const deck = await st.get(id, { type: 'json' });
  if(!deck || !deck.d) return json({ ok: false, error: 'gone' }, 404);
  const listKey = 'd:' + id;
  const list = ((await ak.get(listKey, { type: 'json' })) || []).filter(x=>x && Date.now() - x.t < 14 * 86400000);
  if(sub === 'ask'){
    const rid = String(body.rid || ''), name = clean(body.name, 60), msg = clean(body.msg, 200);
    if(!RID_RE.test(rid)) return json({ ok: false, error: 'rid' }, 400);
    const had = await ak.get('r:' + rid, { type: 'json' });
    if(had) return json(pub(had));
    if(name.length < 2) return json({ ok: false, error: 'name' }, 400);
    const ip = req.headers.get('cf-connecting-ip') || '';
    if(!(await underLimit(db, 'ask|' + await sha(ip), 5)) || !(await underLimit(db, 'ask|' + id, 20))) return json({ ok: false, error: 'limit' }, 429);
    const r = { id, name, msg, t: Date.now(), st: 'new' };
    await ak.setJSON('r:' + rid, r);
    list.push({ rid, t: r.t });
    await ak.setJSON(listKey, list.slice(-30));
    return json(pub(r));
  }
  // the sharer: proven by the same key that made the deck link
  const key = String(body.key || '');
  if(!/^[0-9a-f]{32,64}$/.test(key) || deck.o !== await sha('deck|' + key)) return json({ ok: false, error: 'key' }, 403);
  if(sub === 'asks'){
    const out = [];
    for(const x of list){
      const r = await ak.get('r:' + x.rid, { type: 'json' });
      if(r && r.id === id) out.push({ rid: x.rid, name: r.name, msg: r.msg, t: r.t, st: r.st });
    }
    return json({ ok: true, asks: out });
  }
  if(sub === 'ask-set'){
    const rid = String(body.rid || '');
    const r = RID_RE.test(rid) ? await ak.get('r:' + rid, { type: 'json' }) : null;
    if(!r || r.id !== id) return json({ ok: false, error: 'none' }, 404);
    const stv = ['fwd', 'no', 'ok'].indexOf(body.st) > -1 ? body.st : null;
    if(!stv) return json({ ok: false, error: 'st' }, 400);
    r.st = stv; r.why = clean(body.why, 300);
    if(stv === 'ok') r.invite = String(body.invite || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    r.d = Date.now();
    await ak.setJSON('r:' + rid, r);
    return json(pub(r));
  }
  return json({ ok: false, error: 'action' }, 400);
}

/* ---------- the public deck page ---------- */
const COLORS = { W: '#f8f1d2', U: '#7ab8e6', B: '#a99bb0', R: '#e8846b', G: '#7fc08a' };
const num = (v)=>{ const n = Number(v); return isFinite(n) ? Math.round(n * 100) / 100 : 0; };
const img = (u)=>/^https:\/\/[a-z0-9.-]+\/[^'"()<>\s\\]*$/i.test(String(u || '')) ? String(u) : '';
const eur = (v)=>typeof v === 'number' && isFinite(v) ? '€' + v.toFixed(2) : '';
// 4.151: first everything escaped, then the mana symbols drawn in (a "<" in a mana cost was written to the page as it came)
const sym = (mc)=>esc(String(mc || '').slice(0, 80)).replace(/\{([^}]{1,6})\}/g, (m, x)=>`<img class="ms" src="https://svgs.scryfall.io/card-symbols/${encodeURIComponent(x.replace(/\//g, ''))}.svg" alt="${m}">`);

const arr = (a)=>Array.isArray(a) ? a.filter(c=>c && typeof c.n === 'string') : [];
const cardsOf = (d)=>(Array.isArray(d.groups) ? d.groups : []).flatMap(g=>arr(g && g.cards));
const qn = (c)=>Math.max(1, Math.min(99, Math.round(Number(c.q) || 1)));
function moxText(d){
  const out = [];
  if(arr(d.leaders).length){ out.push('Commander'); arr(d.leaders).forEach(c=>out.push('1 ' + c.n)); out.push(''); }
  out.push('Deck');
  cardsOf(d).forEach(c=>out.push(qn(c) + ' ' + c.n));
  return out.join('\n');
}
function archText(d){
  const out = [];
  arr(d.leaders).forEach(c=>out.push('1x ' + c.n + ' [Commander{top}]'));
  cardsOf(d).forEach(c=>out.push(qn(c) + 'x ' + c.n));
  arr(d.maybe).forEach(c=>out.push(qn(c) + 'x ' + c.n + ' [Maybeboard{noDeck}{noPrice}]'));
  return out.join('\n');
}
/* 3.28: an Admiral deck says so -- its leader is an Admiral, not a commander */
const isAdm = (d)=>String(d.fk || (d.x && d.x.f) || '').toLowerCase() === 'admiral' || /^admiral$/i.test(String(d.fmt || '').trim());
function plainText(d){
  const out = [];
  if(isAdm(d)){ arr(d.leaders).forEach(c=>out.push('ADMIRAL: ' + c.n)); }
  else arr(d.leaders).forEach(c=>out.push('1 ' + c.n));
  cardsOf(d).forEach(c=>out.push(qn(c) + ' ' + c.n));
  return out.join('\n');
}

/* 4.90: the list for the import of mtgdeckhand.com */
function farList(d){
  const out = ['Commander'].concat(arr(d.leaders).map(c=>'1 ' + c.n), '', 'Deck', cardsOf(d).map(c=>qn(c) + ' ' + c.n));
  return (arr(d.leaders).length ? out : out.slice(3)).join('\n');
}
export function deckPageHtml(d, id, site, ask, o = {}){   // o: { far, friend } (4.90)   // ask: players still come in by invitation (before 4.81)
  const nl = d.lang === 'nl';
  const T = (a, b)=>nl ? a : b;
  const L = (Array.isArray(d.leaders) ? d.leaders : []).filter(c=>c && c.n), st = d.stats || {}, g = d.games && typeof d.games === 'object' ? d.games : null;
  const adm = isAdm(d), fmtL = String(d.fmt || (adm ? 'Admiral' : '')).trim();
  const kind = fmtL ? T(fmtL + '-deck', fmtL + ' deck') : T('MTG-deck', 'MTG deck');
  const lw = adm ? 'Admiral' : 'Commander';
  const title = esc(d.name) + ' · ' + esc(kind) + ' — Deckhand';
  const hero = L[0] && img(L[0].img) ? img(L[0].img).replace('/normal/', '/art_crop/') : '';
  const pips = String(d.ci || '').split('').filter(c=>COLORS[c]).map(c=>`<i class="pip" style="background:${COLORS[c]}" title="${c}"></i>`).join('');
  const curve = Array.isArray(st.curve) ? st.curve.slice(0, 12).map(num) : [];
  const cmax = Math.max(1, ...curve);
  const row = (c)=>`<li${img(c.img) ? ` data-img="${esc(img(c.img))}"` : ''}><span class="q">${num(c.q) || 1}</span><a class="n" href="https://scryfall.com/search?q=${encodeURIComponent('!"' + c.n + '"')}" target="_blank" rel="noopener">${esc(c.n)}</a>${c.gc ? '<span class="gc" title="Game Changer">GC</span>' : ''}<span class="mc">${sym(c.mc)}</span><span class="p">${eur(c.p)}</span></li>`;
  const groups = (Array.isArray(d.groups) ? d.groups : []).filter(gr=>gr && Array.isArray(gr.cards)).map(gr=>`<section class="grp"><h3>${esc(gr.t)} <span>${gr.cards.reduce((a, c)=>a + (num(c.q) || 1), 0)}</span></h3><ul>${gr.cards.map(row).join('')}</ul></section>`).join('');
  if(!Array.isArray(d.maybe)) d.maybe = [];
  // 2.86: below the deck, folded shut until opened
  const maybe = d.maybe.length ? `<details class="box fold"><summary><h2>Maybeboard <span>${d.maybe.reduce((a, c)=>a + (num(c.q) || 1), 0)}</span></h2></summary><ul class="grps mb">${d.maybe.map(row).join('')}</ul></details>` : '';
  const leaders = (L.length ? `<div class="lw">${L.length > 1 ? lw + 's' : lw}</div>` : '') + L.map(c=>`<a class="lead" href="https://scryfall.com/search?q=${encodeURIComponent('!"' + c.n + '"')}" target="_blank" rel="noopener">${img(c.img) ? `<img src="${esc(img(c.img))}" alt="${esc(c.n)}">` : esc(c.n)}</a>`).join('');
  const types = (Array.isArray(st.types) ? st.types : []).map(x=>Array.isArray(x) ? `<span><b>${num(x[1])}</b> ${esc(x[0])}</span>` : '').join('');
  if(g){ g.n = num(g.n); g.w = num(g.w); g.turns = num(g.turns); }
  const pairs = (a)=>(Array.isArray(a) ? a : []).filter(Array.isArray).map(([n, k])=>`${esc(n)} ×${num(k)}`).join(', ');
  const games = g && g.n ? `<section class="box"><h2>${T('Gespeelde potjes', 'Games played')}</h2>
      <div class="kpis"><span><b>${g.n}</b> ${T('potjes', 'games')}</span><span><b>${g.w}–${g.n - g.w}</b> ${T('gewonnen–verloren', 'won–lost')}</span><span><b>${Math.round(100 * g.w / g.n)}%</b> winrate</span>${g.turns ? `<span><b>${g.turns}</b> ${T('beurten gem.', 'turns avg')}</span>` : ''}</div>
      ${pairs(g.mvp) ? `<p class="sub">MVP: ${pairs(g.mvp)}</p>` : ''}
      ${pairs(g.weak) ? `<p class="sub">${T('Zwakste kaart', 'Weakest card')}: ${pairs(g.weak)}</p>` : ''}
      ${Array.isArray(g.an) && g.an.length ? `<h3 style="margin-top:12px">${T('Analyse en tips', 'Analysis and tips')}</h3><ul class="an">${g.an.slice(0, 12).map(l=>`<li>${esc(l)}</li>`).join('')}</ul>` : ''}
      <ul class="games">${(Array.isArray(g.list) ? g.list : []).map(x=>`<li><span class="res ${x.res === 'W' ? 'w' : 'l'}">${x.res === 'W' ? T('W', 'W') : T('V', 'L')}</span><span class="d">${esc(x.d)}</span><span>${esc(x.by || '')}${num(x.turns) ? ' · ' + T('beurt ', 'turn ') + num(x.turns) : ''}${num(x.pod) ? ' · ' + num(x.pod) + 'p' : ''}</span>${x.note ? `<span class="note">${esc(x.note)}</span>` : ''}</li>`).join('')}</ul></section>` : '';
  const log = Array.isArray(d.log) && d.log.length ? `<details class="box fold"><summary><h2>${T('Wijzigingen', 'Changes')} <span>${d.log.length}</span></h2></summary><ul class="log">${d.log.map(e=>`<li><span class="d">${esc(e.d)}</span><span class="a ${esc(e.k)}">${esc(e.a)}</span> ${esc(e.n)}</li>`).join('')}</ul></details>` : '';
  const desc = d.desc ? `<section class="box"><h2>${T('Over dit deck', 'About this deck')}</h2><p class="pre">${esc(d.desc)}</p></section>` : '';
  const primer = d.primer ? `<section class="box"><h2>Primer</h2><p class="pre">${esc(d.primer)}</p></section>` : '';
  const texts = { mox: moxText(d), arch: archText(d), txt: plainText(d), far: farList(d) };
  const openUrl = site + '/?ds=' + id;
  let updated = ''; try{ updated = d.t ? new Date(num(d.t)).toISOString().slice(0, 10) : ''; }catch(e){}
  return `<!doctype html><html lang="${nl ? 'nl' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<meta property="og:title" content="${esc(d.name)}"><meta property="og:description" content="${esc(kind + (L.length ? ' · ' + lw + ': ' + L.map(c=>c.n).join(' & ') : '') + ' · ' + num(st.cards) + ' ' + T('kaarten', 'cards'))}">${hero ? `<meta property="og:image" content="${esc(hero)}">` : ''}
<link rel="icon" href="${site}/icon-192.png">
<style>
:root{--bg:#0f1b26;--panel:#162634;--line:#26394a;--ink:#e6edf3;--sub:#9fb3c4;--brass:#e8be58;--w:#5cc489;--l:#e07a6a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
a{color:inherit}.wrap{max-width:1100px;margin:0 auto;padding:0 16px 40px}
.hero{position:relative;min-height:220px;background:#000 center/cover no-repeat;${hero ? `background-image:linear-gradient(180deg,rgba(15,27,38,.15),var(--bg) 92%),url('${esc(hero)}')` : ''}}
.hero .wrap{display:flex;align-items:flex-end;gap:16px;min-height:220px;padding-top:24px}
h1{font-family:Georgia,'Times New Roman',serif;color:var(--brass);font-size:clamp(26px,5vw,40px);margin:0 0 4px;line-height:1.1}
.meta{color:var(--sub);display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center}.pip{display:inline-block;width:14px;height:14px;border-radius:50%;margin-right:3px;vertical-align:-2px;box-shadow:0 0 0 1px rgba(0,0,0,.4)}
.btns{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0}
.btn{appearance:none;border:1.5px solid var(--brass);background:transparent;color:var(--brass);border-radius:10px;padding:10px 14px;font:600 14px Inter,system-ui,sans-serif;cursor:pointer;text-decoration:none}
.btn.main{background:var(--brass);color:#1a1405}.btn:active{transform:translateY(1px)}
.cols{display:grid;grid-template-columns:260px 1fr;gap:20px}@media(max-width:760px){.cols{grid-template-columns:1fr}}
.lw{color:var(--brass);font:600 12px Inter,system-ui,sans-serif;letter-spacing:.12em;text-transform:uppercase;margin:0 0 6px}
.lead img{width:100%;border-radius:4.75%/3.5%;display:block;box-shadow:0 10px 30px rgba(0,0,0,.5)}.lead{display:block;margin-bottom:12px}
.box{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin-bottom:16px}
h2{font-family:Georgia,serif;color:var(--brass);font-size:18px;margin:0 0 10px;font-weight:600}
.kpis{display:flex;flex-wrap:wrap;gap:8px 18px;color:var(--sub)}.kpis b{color:var(--ink);font-size:17px}
.curve{display:flex;align-items:flex-end;gap:6px;height:90px;margin:14px 0 4px}.curve div{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;color:var(--sub);font-size:12px}
.curve i{display:block;width:100%;background:var(--brass);border-radius:4px 4px 0 0;min-height:2px}.curve s{text-decoration:none;color:var(--ink);font-size:11px;margin-bottom:2px}
.grps{columns:2 300px;column-gap:20px}.grp{break-inside:avoid;margin-bottom:16px}
h3{font-family:Georgia,serif;color:var(--brass);font-weight:600;font-size:16px;margin:0 0 6px;border-bottom:1px solid var(--line);padding-bottom:4px}h3 span{color:var(--sub);font-family:Inter,sans-serif;font-size:13px}
ul{list-style:none;margin:0;padding:0}.grp li{display:flex;gap:8px;align-items:baseline;padding:3px 0;position:relative}
.q{color:var(--sub);min-width:18px;text-align:right}.n{text-decoration:none;flex:1;min-width:0}.n:hover{color:var(--brass)}
.mc{color:var(--sub);font-size:12px;white-space:nowrap}.ms{width:14px;height:14px;vertical-align:-2px;margin-left:1px}.p{color:var(--brass);font:12px ui-monospace,Menlo,monospace;min-width:52px;text-align:right}
.gc{background:#e07818;color:#fff;font-size:9px;font-weight:800;border-radius:4px;padding:1px 4px}
.sub{color:var(--sub);margin:6px 0}.pre{white-space:pre-wrap;margin:0}
.games li,.log li{display:flex;flex-wrap:wrap;gap:4px 10px;padding:6px 0;border-top:1px solid var(--line);color:var(--sub)}.games li:first-child,.log li:first-child{border-top:none}
.res{font-weight:800;width:20px;text-align:center;border-radius:5px;color:#0f1b26}.res.w{background:var(--w)}.res.l{background:var(--l)}
.d{min-width:84px;font-variant-numeric:tabular-nums}.note{flex-basis:100%;color:var(--ink);padding-left:114px}
ul.an{list-style:disc;padding-left:18px;margin:0 0 10px}ul.an li{padding:3px 0;color:var(--ink)}.a{font-weight:700}.a.add{color:var(--w)}.a.rem{color:var(--l)}.a.mov{color:var(--brass)}
#pv{position:fixed;width:240px;pointer-events:none;border-radius:4.75%/3.5%;box-shadow:0 14px 40px rgba(0,0,0,.6);display:none;z-index:10}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:var(--panel);border:1px solid var(--brass);color:var(--ink);padding:10px 16px;border-radius:10px;display:none}
details.fold>summary{list-style:none;cursor:pointer}details.fold>summary::-webkit-details-marker{display:none}
details.fold>summary h2{margin:0;display:flex;align-items:center;gap:8px}details.fold>summary h2::after{content:'\u25B8';color:var(--brass);margin-left:auto;transition:transform .2s}
details.fold[open]>summary h2::after{transform:rotate(90deg)}details.fold[open]>summary{margin-bottom:10px}h2 span{color:var(--sub);font-family:Inter,sans-serif;font-size:13px;font-weight:400}
ul.mb li{display:flex;gap:8px;align-items:baseline;padding:3px 0;break-inside:avoid}
.ask{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:12px 16px;margin:0 0 18px;color:var(--sub)}.ask b{color:var(--ink)}
.ask form{display:none;gap:8px;flex-wrap:wrap;margin-top:10px}.ask form.on{display:flex}.ask input{flex:1 1 180px;background:var(--bg);border:1px solid var(--line);color:var(--ink);border-radius:8px;padding:9px 10px;font:inherit}
.ask .st{margin-top:8px;color:var(--ink)}.ask .st a{color:var(--brass)}
footer{color:var(--sub);font-size:12px;text-align:center;margin-top:20px}footer a{color:var(--brass)}
</style></head><body>${secNote(nl)}
<header class="hero"><div class="wrap"><div><h1>${esc(d.name)}</h1>
<div class="meta">${pips ? `<span>${pips}</span>` : ''}<span>${esc(d.fmt || '')}</span>${L.length ? `<span>${L.map(c=>esc(c.n)).join(' &amp; ')}</span>` : ''}${d.by ? `<span>${T('door', 'by')} ${esc(d.by)}</span>` : ''}${updated ? `<span>${T('bijgewerkt', 'updated')} ${updated}</span>` : ''}</div></div></div></header>
<div class="wrap">
<div class="btns">
<a class="btn main" href="${esc(openUrl)}">${T('Open in Deckhand', 'Open in Deckhand')}</a>
${o.far && !adm && cardsOf(d).length ? `<a class="btn" id="far" target="_blank" rel="noopener" href="${esc(farDeckUrl(texts.far))}">${T('Open in mtgdeckhand.com', 'Open in mtgdeckhand.com')}</a>` : ''}
<button class="btn" data-copy="mox">${T('Kopieer voor Moxfield', 'Copy for Moxfield')}</button>
<button class="btn" data-copy="arch">${T('Kopieer voor Archidekt', 'Copy for Archidekt')}</button>
<button class="btn" data-copy="txt">${T('Kopieer lijst', 'Copy list')}</button>
<button class="btn" id="dl">${T('Download .txt', 'Download .txt')}</button>
</div>
${o.friend ? `<div class="ask"><span>${T('Gedeeld door', 'Shared by')} <b>${esc(o.friend.name)}</b></span> <a class="btn" style="padding:6px 12px;margin-left:6px" href="${esc(site)}/d/${o.friend.pid}">${T('Word vrienden', 'Become friends')}</a></div>` : ''}
${ask ? `<div class="ask" id="ask"><span>${T('Nog geen Deckhand? Deckhand is op uitnodiging.', 'No Deckhand yet? Deckhand is by invitation.')}</span> <button class="btn" id="askBtn" style="padding:6px 12px;margin-left:6px">${d.by ? T('Vraag ' + esc(d.by) + ' om een uitnodiging', 'Ask ' + esc(d.by) + ' for an invite') : T('Vraag een uitnodiging', 'Ask for an invite')}</button>
<form id="askF"><input id="askN" maxlength="60" placeholder="${T('Je naam', 'Your name')}" autocomplete="name"><input id="askM" maxlength="200" placeholder="${T('Bericht (optioneel)', 'Message (optional)')}"><button class="btn main" type="submit">${T('Versturen', 'Send')}</button></form>
<div class="st" id="askS"></div></div>` : `<div class="ask"><span>${T('Nog geen Deckhand? Maak een gratis account.', 'No Deckhand yet? Make a free account.')}</span> <a class="btn" style="padding:6px 12px;margin-left:6px" href="${esc(site)}/">${T('Begin', 'Start')}</a></div>`}
${acctNote(nl)}
<div class="cols"><aside>${leaders}
<section class="box"><h2>Stats</h2><div class="kpis">
<span><b>${num(st.cards)}</b> ${T('kaarten', 'cards')}</span><span><b>${num(st.lands)}</b> lands</span><span><b>${typeof st.avg === 'number' ? st.avg.toFixed(2) : '–'}</b> ${T('gem. MV', 'avg MV')}</span>${num(st.price) ? `<span><b>${eur(num(st.price))}</b></span>` : ''}${num(st.bracket) ? `<span>Bracket <b>~${num(st.bracket)}</b></span>` : ''}<span><b>${num(st.gc)}</b> GC</span></div>
${curve.length ? `<div class="curve">${curve.map((n, i)=>`<div><s>${n || ''}</s><i style="height:${Math.round(100 * n / cmax)}%"></i>${i === curve.length - 1 ? i + '+' : i}</div>`).join('')}</div>` : ''}
${types ? `<div class="kpis" style="margin-top:10px;font-size:13px">${types}</div>` : ''}</section>
</aside><main>${primer}${desc}<div class="grps">${groups}</div>${maybe}${games}${log}</main></div>
<footer>${T('Gemaakt met', 'Made with')} <a href="${esc(site)}/">Deckhand</a><br>${T('Onofficiële Fan Content, toegestaan onder het Fan Content-beleid. Niet goedgekeurd of ondersteund door Wizards. Delen van de materialen zijn eigendom van Wizards of the Coast. Kaartbeelden via Scryfall.', 'Unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. Card images via Scryfall.')}</footer>
</div><img id="pv" alt=""><div class="toast" id="toast"></div>
<script nonce="${o.nonce || ''}">
var T=${jsOut(texts).replace(/</g, '\\u003c')};
var tt=document.getElementById('toast');function toast(s){tt.textContent=s;tt.style.display='block';clearTimeout(window._t);window._t=setTimeout(function(){tt.style.display='none'},2200)}
document.querySelectorAll('[data-copy]').forEach(function(b){b.addEventListener('click',function(){var s=T[b.dataset.copy];(navigator.clipboard?navigator.clipboard.writeText(s):Promise.reject()).then(function(){toast(${jsOut(T('Gekopieerd — plak het in de import van je site.', 'Copied — paste it into your site’s import.'))})},function(){prompt('',s)})})});
${o.far ? `(function(){var f=document.getElementById('far');if(f)f.addEventListener('click',function(){try{navigator.clipboard.writeText(T.far).then(function(){toast(${jsOut(T('Lijst ook gekopieerd, voor als hij daar niet klaarstaat.', 'List copied too, in case it is not waiting there.'))})},function(){})}catch(e){}})})();` : ''}
document.getElementById('dl').addEventListener('click',function(){var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([T.txt],{type:'text/plain'}));a.download=${jsOut(String(d.name || 'deck').replace(/[^\w\- ]+/g, '').trim() || 'deck')}+'.txt';a.click()});
${ask ? `(function(){var ID=${jsOut(id)},K='dh_ask_'+ID,S=document.getElementById('askS'),F=document.getElementById('askF'),B=document.getElementById('askBtn'),who=${jsOut(d.by || T('de deler', 'the sharer'))};
var M=${jsOut({ new: T('Je vraag ligt bij ', 'Your request is with '), fwd: T(' heeft je vraag doorgestuurd naar de maker van Deckhand. Kom later terug voor het antwoord.', ' passed your request on to the maker of Deckhand. Come back later for the answer.'), ok: T('Goedgekeurd! Je persoonlijke uitnodiging: ', 'Allowed! Your personal invite: '), open: T('Open Deckhand met je uitnodiging', 'Open Deckhand with your invite'), apk: T('Android-app downloaden', 'Download the Android app'), no: T('Je vraag is afgewezen.', 'Your request was turned down.'), why: T('Reden: ', 'Reason: '), err: T('Versturen lukte niet. Probeer het later nog eens.', 'Sending failed. Try again later.'), name: T('Vul je naam in.', 'Fill in your name.') }).replace(/</g, '\\u003c')};
var site=${jsOut(site)};function rid(){try{return localStorage.getItem(K)}catch(e){return null}}
function e(t){var x=document.createElement('span');x.textContent=t;return x.innerHTML}
function show(r){if(!r||!r.ok)return;B.style.display='none';F.classList.remove('on');var h='';
if(r.st==='new')h=e(M.new+who+'.');else if(r.st==='fwd')h=e(who+M.fwd);
else if(r.st==='ok'&&r.invite){var c=r.invite;h=e(M.ok)+'<b>'+e(c.slice(0,4)+'-'+c.slice(4))+'</b><br><a href="'+site+'/?invite='+c+'">'+e(M.open)+'</a> · <a href="'+site+'/Deckhand.apk">'+e(M.apk)+'</a>'}
else if(r.st==='no')h=e(M.no);if(r.why)h+='<br>'+e(M.why+r.why);S.innerHTML=h}
var r0=rid();if(r0)fetch('/api/deck/'+ID+'/ask?rid='+r0).then(function(x){return x.json()}).then(show,function(){});
B.addEventListener('click',function(){F.classList.add('on');document.getElementById('askN').focus()});
F.addEventListener('submit',function(ev){ev.preventDefault();var n=document.getElementById('askN').value.trim();if(n.length<2){toast(M.name);return}
var r=rid();if(!r){var a=new Uint8Array(16);crypto.getRandomValues(a);r=Array.from(a).map(function(b){return(b<16?'0':'')+b.toString(16)}).join('');try{localStorage.setItem(K,r)}catch(e){}}
fetch('/api/deck/'+ID+'/ask',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({rid:r,name:n,msg:document.getElementById('askM').value.trim()})}).then(function(x){return x.json()}).then(function(j){if(j&&j.ok)show(j);else toast(M.err)},function(){toast(M.err)})})})();` : ''}
var pv=document.getElementById('pv');if(matchMedia('(hover:hover)').matches){document.querySelectorAll('li[data-img]').forEach(function(li){li.addEventListener('mouseenter',function(){pv.src=li.dataset.img;pv.style.display='block'});li.addEventListener('mouseleave',function(){pv.style.display='none'});li.addEventListener('mousemove',function(e){var x=e.clientX+24,y=Math.min(e.clientY-120,innerHeight-350);if(x+250>innerWidth)x=e.clientX-264;pv.style.left=x+'px';pv.style.top=Math.max(8,y)+'px'})})}
</script></body></html>`;
}

export async function onDeckPage(req, env, path, site){
  const id = path.split('/')[2] || '';
  // 3.38, 3.40: /d/P<code> and /d/G<code> invite you as a friend or to a playgroup
  // (the Android app opens /d/ links itself); 4.87: with a page that says so
  if(INVITE_RE.test(id)) return onInvitePage(req, env, id, site.replace(/\/$/, ''));
  // 4.75: /d/A<code> brings a sign-in back into the app
  if(/^A[A-Z0-9]{8}$/.test(id)) return Response.redirect(site.replace(/\/$/, '') + '/?ds=' + id, 302);
  // 4.8: /d/W<code> is a shared Wants list
  if(/^W[A-Z0-9]{8}$/.test(id)) return onWantsPage(req, env, id, site.replace(/\/$/, ''));
  const notFound = (msg)=>new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Deckhand</title><body style="background:#0f1b26;color:#e6edf3;font:16px system-ui;text-align:center;padding:60px 20px">${msg}<p><a style="color:#e8be58" href="${site}/">Deckhand</a></p></body>`, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
  if(!ID_RE.test(id) || !env.DB) return notFound('Deze deck-link bestaat niet (meer). · This deck link does not exist (any more).');
  const rec = await kvStore(env.DB, 'deck').get(id, { type: 'json' });
  if(!rec || !rec.d) return notFound('Deze deck-link bestaat niet (meer). · This deck link does not exist (any more).');
  const caps = await fedCaps(env).catch(()=>[]), by = FID.test(rec.d.fid || '') ? await player(env.DB, rec.d.fid).catch(()=>null) : null;   // the name as the profile has it, not as the link says
  const N = nonce();   // 4.151: only the page's own script may run
  return new Response(deckPageHtml(rec.d, id, site, await oldAppsOut(env), { nonce: N, far: caps.includes('friends-v1'), friend: by && by.name !== rec.d.fid ? { pid: rec.d.fid, name: by.name } : null }), { headers: pageHeaders(N, { 'cache-control': 'no-cache' }) });
}
