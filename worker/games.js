/* Deckhand 2.89: a played game from the life counter (Pro mode), shared by link.
   POST /api/game { game }  -> { ok, id }     (a summary, written once)
   GET  /g/<id>             -> a public page: who played which commander, who
                               won, turns, time, damage, mulligans, the analysis
   POST /api/deckimport { url } -> { ok, name, commanders, cards }
                               (a Moxfield or Archidekt deck, read here because
                               those sites do not answer the app directly) */
import { kvStore } from './store.js';
import { nonce, pageHeaders, secNote } from './secure.js';   // 4.151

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

function gamePageHtml(g, site, N){
  const nl = g.lang === 'nl';
  const T = (a, b)=>nl ? a : b;
  const P = g.players.slice(0, 8).map((p, i)=>Object.assign({ i }, p || {}));
  const win = P.find(p=>p.i === num(g.winner) && g.winner != null && g.winner >= 0) || null;
  const order = P.slice().sort((a, b)=>(num(a.place) || 99) - (num(b.place) || 99));
  const hero = safeImg(win && win.art) || safeImg((P.find(p=>safeImg(p.art)) || {}).art);
  const bestImg = safeImg(g.bestImg);
  // 3.14: one fixed colour per seat (validated for this dark surface)
  const COL = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
  const col = (i)=>COL[i % COL.length];
  let day = ''; try{ day = new Date(num(g.t)).toISOString().slice(0, 10); }catch(e){}
  // ---- the per-turn points
  const S = (Array.isArray(g.snaps) ? g.snaps : []).slice(0, 300).filter(x=>x && Array.isArray(x.l)).map(x=>({ r: num(x.r) || 1, w: num(x.w), l: P.map(p=>num(x.l[p.i])), c: P.map(p=>num((x.c || [])[p.i])), p: P.map(p=>num((x.p || [])[p.i])) }));
  // 3.14: the charts are drawn in the browser at the real width (crisp text on
  // a phone); without script the table below still shows every turn
  const legend = `<div class="legend">${P.map(p=>`<span><i style="background:${col(p.i)}"></i>${esc(p.name)}</span>`).join('')}</div>`;
  const chart = (key, title, ref, refLab, dash, tall)=>{
    if(S.length < 2) return '';
    const flat = [].concat.apply([], S.map(x=>x[key]));
    if(key !== 'l' && !flat.some(v=>v > 0)) return '';
    const data = JSON.stringify({ k: key, ref: ref || 0, refLab: refLab || '', dash: dash || '', tall: !!tall, start: key === 'l' ? num(g.start) : 0, r: S.map(x=>x.r), w: S.map(x=>x.w), v: S.map(x=>x[key]), n: P.map(p=>p.name || ''), c: P.map(p=>col(p.i)) }).replace(/</g, '\\u003c');
    return `<section class="box chart"><h2>${esc(title)}</h2>${legend}<div class="cw"><svg role="img" aria-label="${esc(title)}"></svg><div class="tip" hidden></div></div><script type="application/json" class="cd">${data}</script></section>`;
  };
  const lifeChart = chart('l', T('Levens per beurt', 'Life per turn'), 0, '', '', true);
  const cmdChart = chart('c', T('Commanderschade ontvangen', 'Commander damage taken'), 21, T('21 = uit', '21 = out'), '7 5', false);
  const poiChart = chart('p', T('Gif (infect)', 'Poison (infect)'), 10, T('10 = uit', '10 = out'), '2 5', false);
  const table = S.length >= 2 ? `<details class="box"><summary>${T('Tabel: levens per beurt', 'Table: life per turn')}</summary><div class="tw"><table><thead><tr><th>${T('Beurt', 'Turn')}</th>${P.map(p=>`<th>${esc(p.name)}</th>`).join('')}</tr></thead><tbody>${S.map((x, k)=>`<tr><td>R${x.r}${x.w >= 0 && P[x.w] ? ' · ' + esc(P[x.w].name) : ''}</td>${P.map((p, j)=>`<td>${x.l[j]}${x.c[j] ? ` <span class="sub">· ${x.c[j]} cmdr</span>` : ''}${x.p[j] ? ` <span class="sub">· ${x.p[j]} ☣</span>` : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div></details>` : '';
  // ---- players as cards (phones first)
  const pcard = (p)=>`<article class="pc${win && p.i === win.i ? ' win' : ''}">
  <div class="pa"${safeImg(p.art) ? ` style="background-image:url('${esc(safeImg(p.art))}')"` : ''}><span class="pl">${win && p.i === win.i ? '🏆' : num(p.place) ? '#' + num(p.place) : '–'}</span></div>
  <div class="pb"><div class="pn"><i style="background:${col(p.i)}"></i><b>${esc(p.name)}</b>${p.first ? `<em>${T('begon', 'went first')}</em>` : ''}</div>
  ${p.cmdr || p.deck ? `<div class="sub">${esc(p.cmdr || '')}${p.cmdr && p.deck ? ' · ' : ''}${esc(p.deck || '')}</div>` : ''}
  <dl><div><dt>${T('Levens', 'Life')}</dt><dd>${num(p.life)}${num(p.poison) ? ` · ${num(p.poison)}☣` : ''}</dd></div>
  <div><dt>${T('Schade', 'Damage')}</dt><dd>${num(p.dealt)}${num(p.cmd) ? ` <small>(${num(p.cmd)} cmdr)</small>` : ''}</dd></div>
  <div><dt>Mulligans</dt><dd>${num(p.mull)}</dd></div>
  <div><dt>${T('Landdrops gemist', 'Land drops missed')}</dt><dd>${num(p.missed)}</dd></div>
  <div><dt>${T('Gem. beurt', 'Avg turn')}</dt><dd>${p.avgTurn ? mmss(p.avgTurn) : '–'}</dd></div>
  <div><dt>${T('Eruit', 'Out')}</dt><dd>${p.out ? 'R' + num(p.out) + (p.by ? ` <small>${T('door', 'by')} ${esc(p.by)}</small>` : '') : '–'}</dd></div></dl></div></article>`;
  const lines = (Array.isArray(g.lines) ? g.lines : []).slice(0, 12).map(l=>`<li>${esc(l)}</li>`).join('');
  const first = P.find(p=>p.first);
  const tiles = [[num(g.rounds), T('rondes', 'rounds')], [hmm(g.dur), T('speeltijd', 'played')], [P.length, T('spelers', 'players')]].concat(first ? [[esc(first.name), T('begon', 'went first')]] : []).concat(g.ended ? [[esc(g.ended), T('beslist door', 'ended by')]] : []);
  return `<!doctype html><html lang="${nl ? 'nl' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(T('Potje', 'Game'))} · ${esc(P.map(p=>p.cmdr || p.name).join(' vs '))}</title>
<meta property="og:title" content="${esc(win ? (win.name + (win.cmdr ? ' (' + win.cmdr + ')' : '') + T(' wint', ' wins')) : T('Een potje Magic', 'A game of Magic'))}">
<meta property="og:description" content="${esc(P.map(p=>p.cmdr || p.name).join(' · ') + ' · ' + num(g.rounds) + ' ' + T('rondes', 'rounds'))}">${hero ? `<meta property="og:image" content="${esc(hero)}">` : ''}
<link rel="icon" href="${site}/icon-192.png">
<style>
:root{--bg:#0f1b26;--panel:#162634;--line:#26394a;--ink:#e6edf3;--sub:#9fb3c4;--brass:#e8be58}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.wrap{max-width:860px;margin:0 auto;padding:0 16px 40px}
.hero{background:#000 center 30%/cover no-repeat;${hero ? `background-image:linear-gradient(180deg,rgba(15,27,38,.05),rgba(15,27,38,.55) 55%,var(--bg) 96%),url('${esc(hero)}')` : ''}}
.hero .wrap{display:flex;align-items:flex-end;min-height:clamp(190px,46vw,300px);padding-top:24px}
.kick{color:var(--sub);font-size:13px;letter-spacing:.4px;text-transform:uppercase}
h1{font-family:Georgia,serif;color:var(--brass);font-size:clamp(26px,6vw,40px);margin:2px 0 6px;line-height:1.1;text-shadow:0 2px 12px rgba(0,0,0,.6)}
h2{font-family:Georgia,serif;color:var(--brass);font-size:18px;margin:0 0 10px;font-weight:600}
.box{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:14px;margin:14px 0}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px;margin:14px 0}
.tile{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:10px 12px}.tile b{display:block;font-size:20px;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tile span{color:var(--sub);font-size:12.5px}
.best{display:flex;gap:16px;align-items:center}.best img{width:min(46vw,230px);aspect-ratio:63/88;border-radius:4.75%/3.5%;box-shadow:0 10px 30px rgba(0,0,0,.55);background:#000}.best b{font-size:20px;font-family:Georgia,serif;color:var(--ink)}
.legend{display:flex;flex-wrap:wrap;gap:6px 14px;margin:0 0 10px;font-size:13.5px}.legend span{display:inline-flex;align-items:center;gap:6px}.legend i,.pn i{width:12px;height:12px;border-radius:3px;flex:none;display:inline-block}
.cw{position:relative}.cw svg{width:100%;height:auto;display:block;touch-action:pan-y}
.gl{stroke:var(--line);stroke-width:1}.gl.z{stroke:#3a5164}.gl.v{stroke-dasharray:2 4;opacity:.7}.ref{stroke:var(--sub);stroke-width:1;stroke-dasharray:4 4}
.ax{fill:var(--sub);font-size:11px;font-family:Inter,system-ui,sans-serif}.cx{stroke:var(--ink);stroke-width:1;opacity:.55}
.tip{position:absolute;top:4px;min-width:130px;max-width:70%;background:#0b141d;border:1px solid var(--line);border-radius:10px;padding:8px 10px;font-size:13px;pointer-events:none;box-shadow:0 6px 18px rgba(0,0,0,.5)}
.tip b{display:block;color:var(--sub);font-weight:600;margin-bottom:3px}.tip div{display:flex;align-items:center;gap:6px;white-space:nowrap}.tip i{width:9px;height:9px;border-radius:2px;flex:none}.tip span{margin-left:auto;padding-left:10px;font-weight:700}
.pcs{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px}
.pc{background:var(--panel);border:1px solid var(--line);border-radius:16px;overflow:hidden}.pc.win{border-color:var(--brass)}
.pa{height:78px;background:#0b141d center 25%/cover no-repeat;position:relative}.pl{position:absolute;left:10px;bottom:8px;background:rgba(0,0,0,.7);border-radius:999px;padding:2px 10px;font-weight:700;font-size:14px}.pc.win .pl{color:var(--brass)}
.pb{padding:10px 12px 12px}.pn{display:flex;align-items:center;gap:8px;font-size:16px}.pn em{margin-left:auto;font-style:normal;font-size:12px;color:var(--sub);border:1px solid var(--line);border-radius:999px;padding:1px 8px}
dl{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:10px 0 0}dl div{min-width:0}dt{color:var(--sub);font-size:11.5px;line-height:1.2}dd{margin:2px 0 0;font-weight:700;font-size:15px}dd small{color:var(--sub);font-weight:500}
.sub{color:var(--sub);font-size:13px}ul{margin:0;padding-left:18px}li{margin:5px 0}
details summary{cursor:pointer;color:var(--brass);font-weight:600}.tw{overflow-x:auto;margin-top:10px}table{border-collapse:collapse;width:100%;font-size:13px}th,td{text-align:left;padding:6px 8px;border-top:1px solid var(--line);white-space:nowrap}th{color:var(--sub);border-top:none}
.btn{display:inline-block;border:1.5px solid var(--brass);color:var(--brass);border-radius:12px;padding:11px 16px;font-weight:600;text-decoration:none;margin-top:6px}
footer{color:var(--sub);font-size:12px;text-align:center;margin-top:20px}footer a{color:var(--brass)}
@media (max-width:420px){.best{flex-direction:column;align-items:flex-start}.best img{width:54vw}}
</style></head><body>${secNote(nl)}
<header class="hero"><div class="wrap"><div><div class="kick">${esc(day)}${g.fmt ? ' · ' + esc(g.fmt) : ''}${g.name ? ' · ' + esc(String(g.name).slice(0, 60)) : ''}</div><h1>${win ? esc(win.name) + T(' wint', ' wins') + (win.cmdr ? ' · ' + esc(win.cmdr) : '') : esc(T('Potje gespeeld', 'Game played'))}</h1></div></div></header>
<div class="wrap">
<div class="tiles">${tiles.map(t=>`<div class="tile"><b>${t[0]}</b><span>${t[1]}</span></div>`).join('')}</div>
${g.best ? `<section class="box"><h2>${T('Beste kaart', 'Best card')}</h2><div class="best">${bestImg ? `<img src="${esc(bestImg)}" alt="${esc(g.best)}" loading="lazy">` : ''}<b>${esc(g.best)}</b></div></section>` : ''}
${lifeChart}
${cmdChart}${poiChart}${table}
<section><h2 style="margin-top:18px">${T('Spelers', 'Players')}</h2><div class="pcs">${order.map(pcard).join('')}</div></section>
${lines ? `<section class="box"><h2>${T('Analyse', 'Analysis')}</h2><ul>${lines}</ul></section>` : ''}
${g.note ? `<section class="box"><h2>${T('Notities', 'Notes')}</h2><p style="white-space:pre-wrap;margin:0">${esc(g.note)}</p></section>` : ''}
<a class="btn" href="${site}/">${T('Deckhand openen', 'Open Deckhand')}</a>
<footer>${T('Bijgehouden met', 'Tracked with')} <a href="${site}/">Deckhand</a><br>${T('Onofficiële Fan Content, toegestaan onder het Fan Content-beleid. Niet goedgekeurd of ondersteund door Wizards. Delen van de materialen zijn eigendom van Wizards of the Coast. Kaartbeelden via Scryfall.', 'Unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. Card images via Scryfall.')}</footer>
</div>
<script nonce="${N || ''}">
(function(){
var R = ${JSON.stringify(nl ? 'Ronde' : 'Round')}, AF = ${JSON.stringify(nl ? 'na beurt ' : 'after ')}, NS = 'http://www.w3.org/2000/svg';
function esc(s){ return String(s).replace(/[&<>"']/g, function(c){ return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function el(n, a, p){ var e = document.createElementNS(NS, n); for(var k in a) e.setAttribute(k, a[k]); if(p) p.appendChild(e); return e; }
document.querySelectorAll('.chart').forEach(function(sec){
  var d; try{ d = JSON.parse(sec.querySelector('.cd').textContent); }catch(e){ return; }
  var svg = sec.querySelector('svg'), tip = sec.querySelector('.tip'), cw = sec.querySelector('.cw'), X = [], Wd = 0, cx = null, Tp = 14, B = 24;
  function draw(){
    Wd = Math.round(cw.clientWidth); if(!Wd) return;
    var Hd = d.tall ? Math.round(Math.max(220, Math.min(320, Wd * 0.55))) : Math.round(Math.max(150, Math.min(210, Wd * 0.36)));
    svg.setAttribute('viewBox', '0 0 ' + Wd + ' ' + Hd); svg.setAttribute('width', Wd); svg.setAttribute('height', Hd);
    while(svg.firstChild) svg.removeChild(svg.firstChild);
    var flat = [].concat.apply([], d.v), hi0 = Math.max.apply(null, flat.concat([d.ref, d.start])), lo = Math.min(0, Math.min.apply(null, flat));
    var span = hi0 - lo, step = span > 60 ? 20 : span > 24 ? 10 : span > 10 ? 5 : 2;
    var hi = Math.ceil(hi0 / step) * step || step, lo2 = Math.floor(lo / step) * step, L = 30, Rr = 10, n = d.v.length;
    X = d.v.map(function(_, k){ return L + (n < 2 ? 0 : k * (Wd - L - Rr) / (n - 1)); });
    var Y = function(v){ return Tp + (hi - v) * (Hd - Tp - B) / ((hi - lo2) || 1); };
    for(var v = lo2; v <= hi; v += step){ el('line', { x1: L, x2: Wd - Rr, y1: Y(v), y2: Y(v), 'class': 'gl' + (v === 0 ? ' z' : '') }, svg); el('text', { x: L - 6, y: Y(v) + 4, 'class': 'ax', 'text-anchor': 'end' }, svg).textContent = v; }
    var firsts = []; d.r.forEach(function(r, k){ if(k === 0 || r !== d.r[k - 1]) firsts.push(k); });
    var every = Math.max(1, Math.ceil(firsts.length / Math.max(3, Math.floor(Wd / 54))));
    firsts.forEach(function(k, j){ if(j % every) return; el('line', { x1: X[k], x2: X[k], y1: Tp, y2: Hd - B, 'class': 'gl v' }, svg); el('text', { x: X[k], y: Hd - 7, 'class': 'ax', 'text-anchor': k === 0 ? 'start' : 'middle' }, svg).textContent = 'R' + d.r[k]; });
    if(d.ref){ el('line', { x1: L, x2: Wd - Rr, y1: Y(d.ref), y2: Y(d.ref), 'class': 'ref' }, svg); el('text', { x: L + 6, y: Y(d.ref) - 5, 'class': 'ax', 'text-anchor': 'start' }, svg).textContent = d.refLab; }
    d.n.forEach(function(_, j){
      el('polyline', { points: d.v.map(function(row, k){ return X[k].toFixed(1) + ',' + Y(row[j]).toFixed(1); }).join(' '), fill: 'none', stroke: d.c[j], 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'stroke-dasharray': d.dash || 'none' }, svg);
      el('circle', { cx: X[n - 1], cy: Y(d.v[n - 1][j]), r: 4, fill: d.c[j], stroke: '#162634', 'stroke-width': 2 }, svg);
    });
    cx = el('line', { x1: 0, x2: 0, y1: Tp, y2: Hd - B, 'class': 'cx', style: 'display:none' }, svg);
    var hit = el('rect', { x: 0, y: 0, width: Wd, height: Hd, fill: 'transparent' }, svg);
    hit.addEventListener('pointermove', show); hit.addEventListener('pointerdown', show);
    hit.addEventListener('pointerleave', function(e){ if(e.pointerType === 'mouse') hide(); });
    tip.hidden = true;
  }
  function show(ev){
    var b = svg.getBoundingClientRect(), x = ev.clientX - b.left, k = 0, best = 1e9;
    X.forEach(function(v, j){ var dd = Math.abs(v - x); if(dd < best){ best = dd; k = j; } });
    cx.setAttribute('x1', X[k]); cx.setAttribute('x2', X[k]); cx.style.display = '';
    var rows = d.n.map(function(nm, j){ return { n: nm, c: d.c[j], v: d.v[k][j] }; }).sort(function(a, b){ return b.v - a.v; });
    tip.innerHTML = '<b>' + R + ' ' + d.r[k] + (d.w[k] >= 0 && d.n[d.w[k]] != null ? ' · ' + AF + esc(d.n[d.w[k]]) : '') + '</b>' + rows.map(function(r){ return '<div><i style="background:' + r.c + '"></i>' + esc(r.n) + '<span>' + r.v + '</span></div>'; }).join('');
    tip.hidden = false;
    var w = tip.offsetWidth; tip.style.left = Math.max(0, Math.min(Wd - w, X[k] + (X[k] > Wd / 2 ? -w - 12 : 12))) + 'px';
  }
  function hide(){ tip.hidden = true; if(cx) cx.style.display = 'none'; }
  document.addEventListener('pointerdown', function(e){ if(!sec.contains(e.target)) hide(); });
  draw(); var t = null; window.addEventListener('resize', function(){ clearTimeout(t); t = setTimeout(draw, 120); });
});
})();
</script>
</body></html>`;
}

export async function onGamePage(req, env, path, site){
  const id = path.split('/')[2] || '';
  const notFound = ()=>new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Deckhand</title><body style="background:#0f1b26;color:#e6edf3;font-family:sans-serif;padding:40px;text-align:center">Dit potje bestaat niet (meer). · This game does not exist (any more).</body>`, { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
  if(!ID_RE.test(id) || !env.DB) return notFound();
  const g = await kvStore(env.DB, 'game').get(id, { type: 'json' });
  if(!g || !Array.isArray(g.players)) return notFound();
  const N = nonce();
  return new Response(gamePageHtml(g, site, N), { headers: pageHeaders(N, { 'cache-control': 'public, max-age=300' }) });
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
