/* Deckhand 4.127: a draft from the draft tools, live for everyone at the table.
   The phone of the host leads: it sends the whole draft on every change (put).
   A linked friend gets an invitation in the app; anyone else opens the page
   /g/draft-<code> (the QR code of the host) and picks a name there.
   An answer and a result are rows of their own, so two players who send at
   the same moment never overwrite each other. Of a result the newest counts.
     put  { id, now, d }              host   -> the draft, with the players' results
     get  { id | code, v? }           a player or the host; v = what I have already
     ans  { id, ok }                  accept or decline the invitation
     res  { id | code, as?, r, i, aw, bw, clear? }   the result of my own match
     stop { id }                      host
   A draft is wiped a week after the last change. */
import { kvStore, ensureTables } from './store.js';
import { unpack } from './pack.js';
const KEEP = 7 * 864e5, ID = /^[a-z0-9]{8,24}$/, CODE = /^[A-HJ-NP-Z2-9]{8}$/, PL = /^[a-z0-9]{2,30}$/, PID = /^[0-9a-f]{16}$/, FAR = /^mage-[0-9a-f]{12}@mtgdeckhand$/;
const str = (v, n)=>String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, n);
const int = (v, a, b)=>Math.max(a, Math.min(b, Math.round(+v || 0)));
const time = (t)=>t && typeof t === 'object' ? { total: int(t.total, 0, 864e5), endsAt: +t.endsAt || null, pausedLeft: t.pausedLeft == null ? null : int(t.pausedLeft, 0, 864e5), over: !!t.over } : null;
const score = (x)=>x && typeof x === 'object' ? { aw: int(x.aw, 0, 9), bw: int(x.bw, 0, 9), d: int(x.d, 0, 9) } : null;
function clean(d){
  if(!d || !Array.isArray(d.players)) return null;
  const players = d.players.slice(0, 32).filter(p=>p && PL.test(p.id || '')).map(p=>({ id: p.id, name: str(p.name, 24), pid: PID.test(p.pid || '') ? p.pid : '', far: !PID.test(p.pid || '') && FAR.test(p.far || '') ? p.far : '', dropped: !!p.dropped }));
  const ok = new Set(players.map(p=>p.id)); if(players.length < 2) return null;
  const p = d.pick && typeof d.pick === 'object' ? Object.assign(time(d.pick), { pack: int(d.pick.pack, 1, 9), left: int(d.pick.left, 0, 20), mode: ['wait', 'manual', 'pick', 'review', 'done'].includes(d.pick.mode) ? d.pick.mode : 'wait' }) : null;
  return { phase: ['seating', 'drafting', 'building', 'rounds', 'final'].includes(d.phase) ? d.phase : 'seating', players, seats: (Array.isArray(d.seats) ? d.seats : []).filter(x=>ok.has(x)).slice(0, 32),
    packSize: int(d.packSize, 1, 20), packs: int(d.packs, 1, 9), pickTimer: !!d.pickTimer, bo: +d.bo === 1 ? 1 : 3, rounds: int(d.rounds, 1, 8), roundMin: int(d.roundMin, 1, 200), buildMin: int(d.buildMin, 1, 200), pick: p, build: time(d.build),
    rs: (Array.isArray(d.rs) ? d.rs : []).slice(0, 8).map((r, k)=>({ n: k + 1, t: time(r && r.t), matches: ((r && r.matches) || []).slice(0, 16).filter(m=>m && ok.has(m.a) && (m.b == null || ok.has(m.b))).map(m=>({ a: m.a, b: m.b == null ? null : m.b, res: score(m.res), rt: +m.rt || 0 })) })) };
}
/* the same standings as in the app (MTR Appendix C), for the web page */
export function standings(d){
  const P = {}; d.players.forEach((p, i)=>{ P[p.id] = { id: p.id, name: p.name, dropped: p.dropped, o: i, mp: 0, m: 0, w: 0, l: 0, dr: 0, gp: 0, g: 0, opp: [] }; });
  d.rs.forEach(r=>r.matches.forEach(m=>{ if(!m.res) return; const { aw, bw, d: dg } = m.res;
    const add = (id, a, b, opp)=>{ const x = P[id]; if(!x) return; x.m++; x.g += a + b + dg; x.gp += 3 * a + dg; if(a > b){ x.w++; x.mp += 3; } else if(a < b) x.l++; else { x.dr++; x.mp++; } if(opp != null) x.opp.push(opp); };
    add(m.a, aw, bw, m.b); if(m.b != null) add(m.b, bw, aw, m.a); }));
  const mw = x=>x.m ? Math.max(.33, x.mp / (3 * x.m)) : .33, gw = x=>x.g ? Math.max(.33, x.gp / (3 * x.g)) : .33, avg = (x, f)=>x.opp.length ? x.opp.reduce((a, o)=>a + f(P[o]), 0) / x.opp.length : 0;
  return Object.values(P).map(x=>({ ...x, omw: avg(x, mw), gwp: gw(x), ogw: avg(x, gw) })).sort((a, b)=>b.mp - a.mp || b.omw - a.omw || b.gwp - a.gwp || b.ogw - a.ogw || a.o - b.o).map(x=>({ id: x.id, name: x.name, w: x.w, l: x.l, dr: x.dr, mp: x.mp, dropped: x.dropped }));
}
const newCode = ()=>{ const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = new Uint8Array(8); crypto.getRandomValues(b); return Array.from(b).map(x=>A[x % 32]).join(''); };
/* who: { pid, name } from the app, or nothing from the page (then the code is
   the key). api: { getP, canSee, push } for the invitations. */
/* 4.132: the clock that runs now, as a word: another word = the phones look again */
const clockWord = (d)=>{ const t = d.phase === 'building' ? d.build : d.phase === 'rounds' ? (d.rs[d.rs.length - 1] || {}).t : null; return !t ? '' : t.over ? 'over' : t.endsAt ? d.phase + d.rs.length + ':' + t.endsAt : ''; };
const clockNow = (d)=>d.phase === 'building' ? d.build : d.phase === 'rounds' ? (d.rs[d.rs.length - 1] || {}).t : null, clockKey = (d)=>d.phase === 'building' ? 'b' : 'r' + d.rs.length;
const clockEnds = (doc)=>{ const t = clockNow(doc.d); return t && t.endsAt && !t.over ? t.endsAt + (doc.skew || 0) : 0; };   // in this server's time
export async function draftOp(db, body, who, api, limit){
  const st = kvStore(db, 'draft'), op = String(body.op || ''), now = Date.now(), pid = (who && who.pid) || '';
  const no = (error)=>({ ok: false, error });
  let id = String(body.id || ''), viaCode = false;
  if(!pid){ if(!CODE.test(body.code || '')) return no('code'); id = (await st.get('c:' + body.code)) || ''; viaCode = true; }
  if(!ID.test(id)) return no(viaCode ? 'gone' : 'id');
  let doc = await st.get('d:' + id, { type: 'json' });
  const rows = async ()=>{ const r = await db.prepare("SELECT k, v FROM kv WHERE ns = 'draft' AND k >= ? AND k < ?").bind('x:' + id + ':', 'x:' + id + ';').all(), o = {}; for(const x of r.results || []){ try{ o[x.k.slice(id.length + 3)] = JSON.parse(unpack(x.v)); }catch(e){} } return o; };
  const meIn = ()=>pid ? (doc.d.players.find(p=>p.pid === pid) || {}).id || null : null;
  const view = async ()=>{
    const x = await rows(), d = JSON.parse(JSON.stringify(doc.d)), me = meIn(); let v = doc.t;
    d.rs.forEach(r=>r.matches.forEach((m, i)=>{ const q = x[`r:${r.n}:${i}`]; if(q && q.a === m.a && q.t > (m.rt || 0)){ m.res = q.res; m.rt = q.t; if(q.t > v) v = q.t; } }));
    d.players = d.players.map(p=>{ const a = x['a:' + p.id]; if(a && a.t > v) v = a.t; const o = { id: p.id, name: p.name, dropped: p.dropped, st: p.pid === doc.by ? 'host' : p.pid ? (a ? a.st : 'inv') : ((doc.far || {})[p.far] || {}).s === 'sent' ? 'far' : '' }; if(!viaCode) o.pid = p.pid; return o; });
    if(+body.v && +body.v === v) return { ok: true, same: 1, v, now };
    return { ok: true, id, v, now, skew: doc.skew, host: doc.name, code: doc.code, mine: !!pid && doc.by === pid, me, d, ...(viaCode ? { st: standings(d) } : {}) };
  };
  if(op === 'put'){
    if(!pid) return no('signin');
    if(doc && doc.by !== pid) return no('id');
    if(!(await limit(db, 'draft|' + pid, 1500))) return no('limit');
    const d = clean(body.d); if(!d) return no('draft');
    if(!doc){
      if(!(await limit(db, 'draftnew|' + pid, 30))) return no('limit');
      await db.prepare("DELETE FROM kv WHERE ns = 'draft' AND t < ?").bind(now - KEEP).run();
      doc = { by: pid, code: newCode(), inv: [], c: now }; await st.set('c:' + doc.code, id);
    }
    doc.name = str(who.name || body.name, 40); doc.skew = Math.abs(now - (+body.now || now)) < 864e5 ? now - (+body.now || now) : 0;
    const was = doc.d ? clockWord(doc.d) : '', is = clockWord(d);
    doc.d = d; doc.t = Math.max(now, (doc.t || 0) + 1);
    for(const p of d.players){
      if(!p.pid || p.pid === pid || doc.inv.includes(p.pid)) continue;
      const q = await api.getP(p.pid); if(!q || !api.canSee(p.pid, q)){ p.pid = ''; continue; }
      doc.inv.push(p.pid); await api.push(p.pid, q, { k: 'draft', deck: id, x: body.nl ? 'nodigt je uit voor een draft' : 'invites you to a draft' });
    }
    // 4.128: friends on the other Deckhand get the link there, once per draft
    const far = doc.far = doc.far || {};
    await Promise.all([...new Set(d.players.map(p=>p.far).filter(Boolean))].slice(0, 16).map(async (o)=>{
      const f = far[o] || (far[o] = { i: crypto.randomUUID(), s: '' });
      if(!f.s) f.s = await api.far(o, f.i, doc.code).catch(()=>'');
    }));
    await st.setJSON('d:' + id, doc); await st.set('c:' + doc.code, id);
    if(is !== was && is !== 'over' && api.clock){ const x = await rows(); api.clock(d.players.filter(p=>p.pid && p.pid !== pid && !p.dropped && (x['a:' + p.id] || {}).st === 'yes').map(p=>p.pid)); }   // 4.132
    if(is !== was && api.wclock){ const x = await rows(); await api.wclock(id, clockKey(d), clockEnds(doc), d.players.filter(p=>p.pid && !p.dropped && (p.pid === pid || (x['a:' + p.id] || {}).st === 'yes')).map(p=>p.pid)); }   // 4.138: Apple devices do not ring by themselves
    return view();
  }
  if(!doc) return no('gone');
  if(pid && doc.by !== pid && !meIn()) return no('gone');
  if(op === 'get') return view();
  if(op === 'ans'){
    const me = meIn(); if(!me || doc.by === pid) return no('id');
    await st.setJSON(`x:${id}:a:${me}`, { st: body.ok ? 'yes' : 'no', t: now });
    if(api.wclock) await api.wclock(id, clockKey(doc.d), body.ok ? clockEnds(doc) : 0, [pid], pid);   // 4.138
    return view();
  }
  if(op === 'res'){
    const me = pid ? meIn() : PL.test(body.as || '') && doc.d.players.some(p=>p.id === body.as) ? body.as : null;
    if(!me) return no('id');
    const r = int(body.r, 1, 8), i = int(body.i, 0, 15), R = doc.d.rs[r - 1], m = R && R.matches[i];
    if(doc.d.phase !== 'rounds' || r !== doc.d.rs.length) return no('round');   // only the round that is being played
    if(!m || m.b == null || (m.a !== me && m.b !== me)) return no('match');
    const s = score(body), top = doc.d.bo === 1 ? 1 : 2; if(s.aw > top || s.bw > top || (s.aw === top && s.bw === top) || (!body.clear && s.aw + s.bw + s.d < 1)) return no('score');
    await st.setJSON(`x:${id}:r:${r}:${i}`, { a: m.a, res: body.clear ? null : s, t: Math.max(now, (m.rt || 0) + 1) }); return view();
  }
  if(op === 'stop'){
    if(doc.by !== pid) return no('id');
    if(api.wclock) await api.wclock(id, '', 0, []);
    await st.delete('d:' + id); await st.delete('c:' + doc.code);
    await db.prepare("DELETE FROM kv WHERE ns = 'draft' AND k >= ? AND k < ?").bind('x:' + id + ':', 'x:' + id + ';').run();
    return { ok: true };
  }
  return no('op');
}
/* the page's own calls: the code of the draft is the key */
export async function onDraftApi(req, env, json, underLimit, ipKey){
  if(!env.DB) return json({ ok: false, error: 'store' }, 503);
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const t = await req.text(); if(t.length > 2000) return json({ ok: false, error: 'size' }, 413);
  let b; try{ b = JSON.parse(t); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  if(b.op !== 'get' && b.op !== 'res') return json({ ok: false, error: 'op' }, 400);
  if(!(await underLimit(env.DB, (b.op === 'res' ? 'drr|' : 'drg|') + ipKey, b.op === 'res' ? 400 : 20000))) return json({ ok: false, error: 'limit' }, 429);
  await ensureTables(env.DB);
  return json(await draftOp(env.DB, b, null, null, underLimit));
}
/* the page: read from the foot up, like the app */
export function draftPage(req, code){
  const nl = /^nl/i.test(req.headers.get('accept-language') || ''), T = (a, b)=>nl ? a : b, ok = CODE.test(code);
  const W = { who: T('Wie ben je?', 'Who are you?'), bye: T('Deze ronde ben je vrij (bye).', 'You have a bye this round.'), vs: T('Je speelt tegen', 'You play against'), table: T('Tafel', 'Table'), round: T('Ronde', 'Round'), of: T('van', 'of'), won: T('Jij wint', 'You win'), lost: T('Jij verliest', 'You lose'), draw: T('Gelijk', 'Draw'),
    stand: T('Stand', 'Standings'), other: T('Andere wedstrijden', 'Other matches'), lands: 'Basic lands', count: T('Hoeveel spells per kleur?', 'How many spells of each colour?'), tot: T('Lands in totaal', 'Lands in total'), seat: T('Aan tafel', 'At the table'), pack: 'Pack', pick: 'Pick', left: T('doorgeven naar links', 'pass left'), right: T('doorgeven naar rechts', 'pass right'),
    open: T('Zo begint pack', 'Coming up: pack'), rev: T('Bekijk je picks', 'Review your picks'), done: T('Draft klaar', 'Draft complete'), build: T('Deckbouwen', 'Deckbuilding'), soon: T('De ronde begint zo.', 'The round starts soon.'), next: T('Wacht op de volgende ronde.', 'Wait for the next round.'), final: T('Eindstand', 'Final standings'), champ: T('Winnaar', 'Champion'), not: T('Niet ik', 'Not me'),
    gone: T('Deze draft bestaat niet meer.', 'This draft no longer exists.'), off: T('Geen verbinding. Ik probeer het zo weer.', 'No connection. Trying again soon.'), time: T('Tijd!', 'Time!'), clear: T('Uitslag wissen', 'Clear result'), t0: T('Tijd! Maak deze beurt af.', 'Time! Finish this turn.'), tn: T('Nog # beurten', '# more turns'), t1: T('Laatste beurt', 'Last turn'), te: T('Geen winnaar? Dan is dit potje gelijk.', 'No winner? Then this game is a draw.'), td: T('Beurt klaar', 'Turn done'), tu: T('Beurt terug', 'One turn back'), m5: T('Nog # minuten', '# minutes left'), m1: T('Nog 1 minuut', '1 minute left'), basics: nl ? ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'] : ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'] };
  const html = `<!doctype html><html lang="${nl ? 'nl' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>Deckhand draft</title>
<meta property="og:title" content="${T('Doe mee met de draft', 'Join the draft')}"><meta property="og:description" content="${T('Tegenstanders, uitslagen en lands op je eigen telefoon.', 'Opponents, results and lands on your own phone.')}">
<style>*{box-sizing:border-box}body{margin:0;height:100dvh;background:#0f1b26;color:#e6edf3;font:16px/1.45 system-ui,sans-serif}main{height:100%;overflow-y:auto;display:flex;flex-direction:column-reverse;gap:12px;padding:16px 14px calc(16px + env(safe-area-inset-bottom));max-width:560px;margin:0 auto}
main>:last-child{margin-top:auto}section{flex:none;background:#162736;border:1px solid #2a4054;border-radius:14px;padding:14px}h1{flex:none;font:600 21px/1.3 Georgia,serif;margin:0;text-align:center}h2{font-size:14px;margin:0 0 8px;color:#a9bac9;font-weight:600}
button{font:600 16px system-ui,sans-serif;color:#e6edf3;background:#20384c;border:1px solid #365169;border-radius:11px;padding:13px 10px;cursor:pointer;min-height:48px}button.on{background:#d9b25f;border-color:#d9b25f;color:#241a04}button.t{background:none;border:none;color:#a9bac9;font-weight:500;min-height:40px;padding:6px 10px}
.g{display:grid;grid-template-columns:1fr 1fr;gap:8px}.r{display:grid;grid-template-columns:repeat(auto-fit,minmax(92px,1fr));gap:8px;margin-top:12px}.r small{display:block;font-weight:500;font-size:12px;opacity:.85}.big{font-size:25px;font-weight:700;text-align:center;line-height:1.25}.sub{color:#a9bac9;text-align:center;font-size:14.5px}.clk{font:700 46px/1.1 ui-monospace,monospace;color:#d9b25f;text-align:center;margin:4px 0}
.row{display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid #2a4054}.row:first-of-type{border-top:none}.row.me{color:#d9b25f;font-weight:700}.row span:last-child{white-space:nowrap}.st{display:flex;align-items:center;gap:8px}.st button{width:46px;min-height:44px;padding:0;font-size:20px}.st b{min-width:26px;text-align:center}.out{margin-top:8px;text-align:center;font-size:17px}.out b{color:#d9b25f}.msg{text-align:center;color:#a9bac9;padding:30px 0}.clk.low,.ov{color:#ff9a8c}.ov{display:block;text-align:center;font-weight:700;font-size:17px}.pp{display:flex;justify-content:center;gap:8px;margin:10px 0}.pp i{width:12px;height:12px;border-radius:50%;border:1.5px solid #d9b25f}.pp i.on{background:#d9b25f}.tt{display:flex;gap:8px;margin-bottom:14px}.tt button{flex:1}.tt .u{flex:0 0 56px;font-size:21px;padding:0}#t{position:fixed;left:50%;top:calc(16px + env(safe-area-inset-top));transform:translateX(-50%);background:#20384c;border:2px solid #d9b25f;border-radius:20px;padding:10px 18px;font-weight:600;white-space:nowrap}#t[hidden]{display:none}</style></head><body><main id="m"><p class="msg">…</p></main><div id="t" role="status" hidden></div>
<script>(()=>{const C=${JSON.stringify(ok ? code : '')},W=${JSON.stringify(W)},K='dhdraft:'+C,$=document.getElementById('m');let V=null,off=0,busy=0,S={};
try{S=JSON.parse(localStorage.getItem(K)||'{}')||{}}catch(e){}const keep=()=>{try{localStorage.setItem(K,JSON.stringify(S))}catch(e){}};
const e=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';'),nm=id=>e((V.d.players.find(p=>p.id===id)||{}).name||'?');
const call=async b=>{try{const r=await fetch('/api/draft',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.assign({code:C},b))});return await r.json()}catch(x){return null}};
const left=t=>!t?0:t.pausedLeft!=null?t.pausedLeft:t.endsAt?Math.max(0,t.endsAt+(V.skew||0)-(Date.now()+off)):t.total||0,fmt=ms=>{const s=Math.ceil(ms/1000);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0')};
const tm=()=>{const d=V&&V.d;return !d?null:d.phase==='drafting'&&d.pick&&(d.pick.mode==='pick'||d.pick.mode==='review')?d.pick:d.phase==='building'?d.build:d.phase==='rounds'?(d.rs[d.rs.length-1]||{}).t:null};
const key=()=>V.d.phase+V.d.rs.length,tn=()=>S.x&&S.x.k===key()?S.x.n:-1;
const turns=()=>{const n=tn();return '<b class="ov">'+(n<0?W.t0:n>1?W.tn.replace('#',n):n?W.t1:W.te)+'</b><div class="pp">'+[1,2,3,4,5].map(i=>'<i'+(n<0||i<=n?' class="on"':'')+'></i>').join('')+'</div><div class="tt">'+(n<0?'':'<button class="u" data-tu="1" aria-label="'+W.tu+'">↶</button>')+(n?'<button class="on" data-td="1">'+W.td+'</button>':'')+'</div>'};
let AC=null,W0={},E='';const arm=()=>{try{const X=window.AudioContext||window.webkitAudioContext;if(X&&!AC)AC=new X();if(AC&&AC.state==='suspended')AC.resume()}catch(x){}};
const beep=end=>{try{navigator.vibrate&&navigator.vibrate(end?[220,120,220]:[140,110,140])}catch(x){}try{if(AC)(end?[0]:[0,.28]).forEach(a=>{const o=AC.createOscillator(),g=AC.createGain(),b=AC.currentTime+a;o.frequency.value=end?660:880;g.gain.value=.18;o.connect(g);g.connect(AC.destination);o.start(b);o.stop(b+(end?.6:.16))})}catch(x){}};
const say=m=>{const b=document.getElementById('t');b.textContent=m;b.hidden=false;clearTimeout(say.h);say.h=setTimeout(()=>{b.hidden=true},5000)};
/* 4.131: warns at 5 minutes and at 1, and says when time is up */
const watch=()=>{const t=tm(),P=V&&V.d.phase;if(!t||(P!=='building'&&P!=='rounds'))return;const k=key(),l=left(t),was=W0.k===k?W0.l:null,now=Date.now();if(W0.k!==k)W0={k};W0.l=l;
if(t.over||(t.endsAt&&!l)){const mine=!t.over;if(mine){t.over=true;t.endsAt=null;t.pausedLeft=0}if(E!==k){E=k;if(was>0)beep(1)}if(mine)draw();return}
if(l>5000)E='';if(l>0&&S.x&&S.x.k===k){delete S.x;keep();draw()}const hit=t.endsAt&&was?[300000,60000].filter(x=>was>x&&l<=x&&now-(W0[x]||0)>30000).pop():0;if(hit){W0[hit]=now;const m=Math.ceil(l/60000);beep();say(m>1?W.m5.replace('#',m):W.m1)}};
const clk=()=>{const t=tm();return t?'<div class="clk" id="c">'+(t.over?W.time:fmt(left(t)))+'</div>':''};
const lands=()=>{const n=S.n||[0,0,0,0,0],T=S.t||17,sum=n.reduce((a,b)=>a+b,0);const o=n.map(x=>sum?x/sum*T:0),f=o.map(Math.floor),by=[0,1,2,3,4].filter(i=>n[i]).sort((a,b)=>(o[b]%1)-(o[a]%1)||n[b]-n[a]);for(let k=0,q=T-f.reduce((a,b)=>a+b,0);q>0&&by.length;k++,q--)f[by[k%by.length]]++;
const st=(k,v)=>'<span class="st"><button data-l="'+k+'-" aria-label="-">−</button><b>'+v+'</b><button data-l="'+k+'+" aria-label="+">+</button></span>';
return '<section><h2>'+W.lands+'</h2><div class="sub" style="text-align:left">'+W.count+'</div>'+n.map((x,i)=>'<div class="row" style="align-items:center"><span>'+W.basics[i]+'</span>'+st(i,x)+'</div>').join('')+'<div class="row" style="align-items:center"><span>'+W.tot+'</span>'+st('t',T)+'</div>'+(sum?'<div class="out">'+f.map((x,i)=>x?'<b>'+x+'</b> '+W.basics[i]:'').filter(Boolean).join(' · ')+'</div>':'')+'</section>'};
function draw(){if(!V){return}const d=V.d,P=d.phase,me=S.me&&d.players.some(p=>p.id===S.me)?S.me:'',L=[],row=(a,b,m)=>'<div class="row'+(m?' me':'')+'"><span>'+a+'</span><span>'+b+'</span></div>',y=$.scrollTop;
if(!me)L.push('<section><h2>'+W.who+'</h2><div class="g">'+d.players.map(p=>'<button data-me="'+p.id+'">'+e(p.name)+'</button>').join('')+'</div></section>');
else if(P==='rounds'){const r=d.rs[d.rs.length-1],i=r.matches.findIndex(m=>m.a===me||m.b===me),m=r.matches[i],h=W.round+' '+r.n+' '+W.of+' '+d.rounds;
if(!m)L.push('<section><div class="sub">'+h+'</div>'+clk()+'<div class="sub">'+W.next+'</div></section>');else if(m.b==null)L.push('<section><div class="sub">'+h+'</div><div class="big">'+W.bye+'</div>'+clk()+'</section>');
else{const A=m.a===me,o=d.bo===1?[[1,0],[0,0,1],[0,1]]:(r.t||{}).over||(m.res&&m.res.aw+m.res.bw<2)?[[2,0],[2,1],[1,0,1],[1,1],[0,0,1],[0,1,1],[1,2],[0,2]]:[[2,0],[2,1],[1,1],[1,2],[0,2]],is=x=>m.res&&(A?m.res.aw:m.res.bw)===x[0]&&(A?m.res.bw:m.res.aw)===x[1];
L.push('<section><div class="sub">'+h+' · '+W.table+' '+(i+1)+'</div><div class="sub" style="margin-top:8px">'+W.vs+'</div><div class="big">'+nm(A?m.b:m.a)+'</div>'+clk()+((r.t||{}).over&&!m.res?turns():'')+'<div class="r">'+o.map(x=>'<button data-s="'+x.join()+'"'+(is(x)?' class="on"':'')+'><small>'+(x[0]>x[1]?W.won:x[0]<x[1]?W.lost:W.draw)+'</small>'+(d.bo===1?'':x[0]+'–'+x[1])+'</button>').join('')+'</div>'+(m.res?'<div style="text-align:center"><button class="t" data-clr="1">'+W.clear+'</button></div>':'')+'</section>')}
const q=r.matches.filter((m,j)=>j!==i);if(q.length)L.push('<section><h2>'+W.other+'</h2>'+q.map(m=>m.b==null?row(nm(m.a),'bye'):row(nm(m.a)+' – '+nm(m.b),m.res?m.res.aw+'–'+m.res.bw:'…')).join('')+'</section>')}
else if(P==='final')L.push('<section><div class="sub">'+W.champ+'</div><div class="big">'+e((V.st[0]||{}).name)+'</div></section>');
else if(P==='building')L.push('<section><div class="big">'+W.build+'</div>'+clk()+'</section>');
else if(P==='drafting'){const p=d.pick||{pack:1,mode:'wait'},dir=p.pack%2?W.left:W.right;L.push('<section><div class="big">'+(p.mode==='done'?W.done:p.mode==='review'?W.rev:p.mode==='wait'?W.open+' '+p.pack:W.pack+' '+p.pack+(p.mode==='pick'?' · '+W.pick+' '+(d.packSize-p.left+1):''))+'</div>'+clk()+(p.mode==='done'?'':'<div class="sub">'+dir+'</div>')+'</section>')}
else L.push('<section><h2>'+W.seat+'</h2>'+d.seats.map((s,i)=>row((i+1)+'. '+nm(s),'',s===me)).join('')+'</section>');
if(me&&(P==='building'||P==='rounds'||(P==='drafting'&&(d.pick||{}).mode==='done')))L.push(lands());
if(P==='rounds'||P==='final')L.push('<section><h2>'+(P==='final'?W.final:W.stand)+'</h2>'+V.st.map((x,i)=>row((i+1)+'. '+e(x.name),x.w+'-'+x.l+(x.dr?'-'+x.dr:'')+' · '+x.mp,x.id===me)).join('')+'</section>');
L.push('<h1>'+(me?nm(me)+'<br><button class="t" data-not="1">'+W.not+'</button>':'Deckhand draft')+'</h1>');$.innerHTML=L.join('');$.scrollTop=y}
const take=j=>{if(!j){if(!V)$.innerHTML='<p class="msg">'+W.off+'</p>';return}if(!j.ok){if(j.error==='gone'||j.error==='code'){V=null;C2=1;$.innerHTML='<p class="msg">'+W.gone+'</p>'}else load(1);return}off=j.now-Date.now();if(j.same)return;V=j;draw()};let C2=0;
const load=async f=>{if(C2||busy||(document.hidden&&!f))return;busy=1;const j=await call({op:'get',v:f||!V?0:V.v});busy=0;take(j)};
$.addEventListener('click',async x=>{arm();const b=x.target.closest('button');if(!b)return;const D=b.dataset;if(D.td||D.tu){const n=tn(),q=D.tu?(n>=5?-1:n+1):n<0?5:Math.max(0,n-1);if(q<0)delete S.x;else S.x={k:key(),n:q};keep();draw()}else if(D.me){S.me=D.me;keep();draw();$.scrollTop=0}else if(D.not){S.me='';keep();draw();$.scrollTop=0}
else if(D.l){const n=S.n||[0,0,0,0,0],k=D.l[0],u=D.l[1]==='+'?1:-1;if(k==='t')S.t=Math.max(14,Math.min(19,(S.t||17)+u));else n[k]=Math.max(0,Math.min(30,n[k]+u));S.n=n;keep();draw()}
else if(D.s||D.clr){const r=V.d.rs[V.d.rs.length-1],i=r.matches.findIndex(m=>m.a===S.me||m.b===S.me),m=r.matches[i],q=(D.s||'0,0').split(',').map(Number),A=m.a===S.me;b.disabled=true;take(await call({op:'res',as:S.me,r:r.n,i,aw:A?q[0]:q[1],bw:A?q[1]:q[0],d:q[2]||0,clear:D.clr?1:0}))}});
setInterval(()=>{const c=document.getElementById('c'),t=tm();if(c&&t){const l=left(t);c.textContent=t.over||(t.endsAt&&!l)?W.time:fmt(l);c.classList.toggle('low',l>0&&l<=(V.d.phase==='drafting'?5000:300000))}watch()},250);setInterval(load,8000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)load()});if(C)load(1);else{C2=1;$.innerHTML='<p class="msg">'+W.gone+'</p>'}})()</script></body></html>`;
  return new Response(req.method === 'HEAD' ? null : html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" } });
}
