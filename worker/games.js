/* Deckhand 2.89: a played game from the life counter (Pro mode), shared by link.
   POST /api/game { game }  -> { ok, id }     (a summary, written once)
   GET  /g/<id>             -> a public page: who played which commander, who
                               won, turns, time, damage, mulligans, the analysis
   POST /api/deckimport { url } -> { ok, name, commanders, cards }
                               (a Moxfield or Archidekt deck, read here because
                               those sites do not answer the app directly) */
import { kvStore } from './store.js';

const MAX = 60_000;
const ID_RE = /^[A-Za-z0-9]{8}$/;
const esc = (s)=>String(s == null ? '' : s).replace(/[&<>"']/g, c=>({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v)=>{ const n = Number(v); return isFinite(n) ? n : 0; };
const sha = async (s)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(b=>b.toString(16).padStart(2, '0')).join('');
const newId = ()=>{
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', b = new Uint8Array(8);
  crypto.getRandomValues(b);
  return Array.from(b).map(x=>A[x % A.length]).join('');
};
const safeImg = (u)=>/^https:\/\/cards\.scryfall\.io\/[a-z_]+\/[a-z]+\/[0-9a-f]\/[0-9a-f]\/[0-9a-f-]+\.jpg(\?\d+)?$/i.test(String(u || '')) ? String(u) : '';

export async function onGameApi(req, env, json, underLimit){
  const db = env.DB;
  if(!db) return json({ ok: false, error: 'store' }, 503);
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const text = await req.text();
  if(!text || text.length > MAX) return json({ ok: false, error: 'size' }, 413);
  let body; try{ body = JSON.parse(text); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  const g = body && body.game;
  if(!g || typeof g !== 'object' || !Array.isArray(g.players) || !g.players.length || g.players.length > 8) return json({ ok: false, error: 'game' }, 400);
  const ip = req.headers.get('cf-connecting-ip') || '';
  if(!(await underLimit(db, 'gm|' + await sha(ip), 60)) || !(await underLimit(db, 'gm|all', 4000))) return json({ ok: false, error: 'limit' }, 429);
  const st = kvStore(db, 'game');
  let id = '';
  for(let i = 0; i < 5; i++){ id = newId(); if(!(await st.get(id))) break; }
  g.saved = Date.now();
  await st.setJSON(id, g);
  return json({ ok: true, id });
}

const mmss = (ms)=>{ ms = Math.max(0, num(ms)); const m = Math.floor(ms / 60000), s = Math.round((ms % 60000) / 1000); return m + ':' + String(s).padStart(2, '0'); };
const hmm = (ms)=>{ ms = Math.max(0, num(ms)); const m = Math.round(ms / 60000); return m >= 60 ? Math.floor(m / 60) + 'u' + String(m % 60).padStart(2, '0') : m + ' min'; };

function gamePageHtml(g, site){
  const nl = g.lang === 'nl';
  const T = (a, b)=>nl ? a : b;
  const P = g.players.slice(0, 8).map((p, i)=>Object.assign({ i }, p || {}));
  const win = P.find(p=>p.i === num(g.winner) && g.winner != null && g.winner >= 0) || null;
  const order = P.slice().sort((a, b)=>(num(a.place) || 99) - (num(b.place) || 99));
  const hero = safeImg(win && win.art) || safeImg((P.find(p=>safeImg(p.art)) || {}).art);
  let day = ''; try{ day = new Date(num(g.t)).toISOString().slice(0, 10); }catch(e){}
  const rows = order.map(p=>`<tr${win && p.i === win.i ? ' class="win"' : ''}>
    <td>${num(p.place) ? num(p.place) : '–'}</td>
    <td><b>${esc(p.name)}</b>${p.cmdr ? `<br><span class="sub">${esc(p.cmdr)}</span>` : ''}${p.deck ? `<br><span class="sub">${esc(p.deck)}</span>` : ''}</td>
    <td>${num(p.life)}${num(p.poison) ? ` <span class="sub">· ${num(p.poison)} poison</span>` : ''}</td>
    <td>${num(p.dealt)}${num(p.cmd) ? ` <span class="sub">(${num(p.cmd)} cmdr)</span>` : ''}</td>
    <td>${num(p.mull)}</td><td>${num(p.missed)}</td><td>${p.avgTurn ? mmss(p.avgTurn) : '–'}</td>
    <td>${p.out ? T('beurt ', 'turn ') + num(p.out) + (p.by ? `<br><span class="sub">${T('door', 'by')} ${esc(p.by)}</span>` : '') : (win && p.i === win.i ? '🏆' : '–')}</td></tr>`).join('');
  const lines = (Array.isArray(g.lines) ? g.lines : []).slice(0, 12).map(l=>`<li>${esc(l)}</li>`).join('');
  return `<!doctype html><html lang="${nl ? 'nl' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(T('Potje', 'Game'))} · ${esc(P.map(p=>p.cmdr || p.name).join(' vs '))}</title>
<meta property="og:title" content="${esc(win ? (win.name + (win.cmdr ? ' (' + win.cmdr + ')' : '') + T(' wint', ' wins')) : T('Een potje Magic', 'A game of Magic'))}">
<meta property="og:description" content="${esc(P.map(p=>p.cmdr || p.name).join(' · ') + ' · ' + num(g.rounds) + ' ' + T('rondes', 'rounds'))}">${hero ? `<meta property="og:image" content="${esc(hero)}">` : ''}
<link rel="icon" href="${site}/icon-192.png">
<style>
:root{--bg:#0f1b26;--panel:#162634;--line:#26394a;--ink:#e6edf3;--sub:#9fb3c4;--brass:#e8be58;--w:#5cc489;--l:#e07a6a}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.wrap{max-width:1000px;margin:0 auto;padding:0 16px 40px}
.hero{min-height:200px;background:#000 center/cover no-repeat;${hero ? `background-image:linear-gradient(180deg,rgba(15,27,38,.1),var(--bg) 92%),url('${esc(hero)}')` : ''}}
.hero .wrap{display:flex;align-items:flex-end;min-height:200px;padding-top:24px}
h1{font-family:Georgia,serif;color:var(--brass);font-size:clamp(24px,5vw,38px);margin:0 0 4px;line-height:1.1}
h2{font-family:Georgia,serif;color:var(--brass);font-size:18px;margin:0 0 10px;font-weight:600}
.box{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:14px 16px;margin:16px 0;overflow-x:auto}
.kpis{display:flex;flex-wrap:wrap;gap:8px 18px;color:var(--sub)}.kpis b{color:var(--ink);font-size:17px}
table{border-collapse:collapse;width:100%;min-width:640px}th,td{text-align:left;padding:8px 8px;border-top:1px solid var(--line);vertical-align:top}th{color:var(--sub);font-weight:600;font-size:13px;border-top:none}
tr.win td{color:var(--brass)}.sub{color:var(--sub);font-size:13px}ul{margin:0;padding-left:18px}li{margin:4px 0}
.btn{display:inline-block;border:1.5px solid var(--brass);color:var(--brass);border-radius:10px;padding:10px 14px;font-weight:600;text-decoration:none;margin-top:6px}
footer{color:var(--sub);font-size:12px;text-align:center;margin-top:20px}footer a{color:var(--brass)}
</style></head><body>
<header class="hero"><div class="wrap"><div><h1>${win ? esc(win.name) + T(' wint', ' wins') + (win.cmdr ? ' · ' + esc(win.cmdr) : '') : esc(T('Potje gespeeld', 'Game played'))}</h1>
<div class="kpis"><span>${esc(day)}</span><span>${esc(g.fmt || '')}</span><span><b>${num(g.rounds)}</b> ${T('rondes', 'rounds')}</span><span><b>${hmm(g.dur)}</b></span>${g.ended ? `<span>${T('Beslist door', 'Ended by')} <b>${esc(g.ended)}</b></span>` : ''}${g.best ? `<span>${T('Beste kaart', 'Best card')} <b>${esc(g.best)}</b></span>` : ''}</div></div></div></header>
<div class="wrap">
<section class="box"><h2>${T('Spelers', 'Players')}</h2><table><thead><tr><th>#</th><th>${T('Speler', 'Player')}</th><th>${T('Levens', 'Life')}</th><th>${T('Schade gedaan', 'Damage dealt')}</th><th>Mulligans</th><th>${T('Gemiste landdrops', 'Missed land drops')}</th><th>${T('Gem. beurt', 'Avg turn')}</th><th>${T('Eruit', 'Out')}</th></tr></thead><tbody>${rows}</tbody></table>
${P.some(p=>p.first) ? `<p class="sub">${T('Begon', 'Went first')}: ${esc((P.find(p=>p.first) || {}).name || '')}</p>` : ''}</section>
${lines ? `<section class="box"><h2>${T('Analyse', 'Analysis')}</h2><ul>${lines}</ul></section>` : ''}
${g.note ? `<section class="box"><h2>${T('Notities', 'Notes')}</h2><p style="white-space:pre-wrap;margin:0">${esc(g.note)}</p></section>` : ''}
<a class="btn" href="${site}/">${T('Deckhand openen', 'Open Deckhand')}</a>
<footer>${T('Bijgehouden met', 'Tracked with')} <a href="${site}/">Deckhand</a><br>${T('Onofficiële Fan Content, toegestaan onder het Fan Content-beleid. Niet goedgekeurd of ondersteund door Wizards. Delen van de materialen zijn eigendom van Wizards of the Coast. Kaartbeelden via Scryfall.', 'Unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. Card images via Scryfall.')}</footer>
</div></body></html>`;
}

export async function onGamePage(req, env, path, site){
  const id = path.split('/')[2] || '';
  const notFound = ()=>new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Deckhand</title><body style="background:#0f1b26;color:#e6edf3;font-family:sans-serif;padding:40px;text-align:center">Dit potje bestaat niet (meer). · This game does not exist (any more).</body>`, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
  if(!ID_RE.test(id) || !env.DB) return notFound();
  const g = await kvStore(env.DB, 'game').get(id, { type: 'json' });
  if(!g || !Array.isArray(g.players)) return notFound();
  return new Response(gamePageHtml(g, site), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } });
}

/* ---- deck import: Moxfield and Archidekt ---- */
function fromMoxfield(j){
  const out = { name: String(j.name || ''), commanders: [], cards: [] };
  const take = (board, into)=>{
    if(!board) return;
    const cards = board.cards || board;          // v3: { cards: {...} }, v2: { name: {...} }
    Object.values(cards || {}).forEach(e=>{ const n = e && e.card && e.card.name; if(n) into.push({ n: String(n), q: num(e.quantity) || 1 }); });
  };
  const B = j.boards || null;
  take(B ? B.commanders : j.commanders, out.commanders);
  take(B ? B.mainboard : j.mainboard, out.cards);
  return out;
}
function fromArchidekt(j){
  const out = { name: String(j.name || ''), commanders: [], cards: [] };
  (Array.isArray(j.cards) ? j.cards : []).forEach(e=>{
    const n = e && e.card && e.card.oracleCard && e.card.oracleCard.name;
    if(!n) return;
    const cats = Array.isArray(e.categories) ? e.categories.map(String) : [];
    if(cats.some(c=>/^(maybeboard|sideboard)$/i.test(c))) return;
    (cats.some(c=>/^commander$/i.test(c)) ? out.commanders : out.cards).push({ n: String(n), q: num(e.quantity) || 1 });
  });
  return out;
}
export async function onDeckImport(req, env, json, underLimit){
  if(req.method !== 'POST') return json({ ok: false }, 405);
  let body; try{ body = await req.json(); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  const ip = req.headers.get('cf-connecting-ip') || '';
  if(env.DB && !(await underLimit(env.DB, 'imp|' + await sha(ip), 60))) return json({ ok: false, error: 'limit' }, 429);
  const u = String(body && body.url || '').trim();
  let m, api, kind;
  if((m = u.match(/^https?:\/\/(?:www\.)?moxfield\.com\/decks\/([A-Za-z0-9_-]{6,40})/))){ api = 'https://api2.moxfield.com/v3/decks/all/' + m[1]; kind = 'mox'; }
  else if((m = u.match(/^https?:\/\/(?:www\.)?archidekt\.com\/(?:api\/)?decks\/(\d{1,10})/))){ api = 'https://archidekt.com/api/decks/' + m[1] + '/'; kind = 'arch'; }
  else return json({ ok: false, error: 'url' }, 400);
  try{
    const r = await fetch(api, { headers: { 'accept': 'application/json', 'user-agent': 'Deckhand/1.0 (deck import)' }, cf: { cacheTtl: 120 } });
    if(!r.ok) return json({ ok: false, error: 'fetch', status: r.status }, 502);
    const j = await r.json();
    const d = kind === 'mox' ? fromMoxfield(j) : fromArchidekt(j);
    if(!d.commanders.length && !d.cards.length) return json({ ok: false, error: 'empty' }, 502);
    d.cards = d.cards.slice(0, 250); d.commanders = d.commanders.slice(0, 3);
    return json(Object.assign({ ok: true, src: kind }, d));
  }catch(e){ return json({ ok: false, error: 'fetch' }, 502); }
}
