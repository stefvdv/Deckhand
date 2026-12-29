/* Deckhand 4.129: trading between friends on the two Deckhand servers, and
   looking at a shared Wants list (trades-v1 and wants-v1, offered to the
   other side as an addition to github.com/rjjong/deckhand-federation):

     POST /federation/v1/players/trade         { op: propose | withdraw | cancel | finish | remove, ... } -> { trade }
     POST /federation/v1/players/trade-update  { ..., trade }  -> { tradeId, revision }
     POST /federation/v1/players/trades        { actor, handle, requestId } -> { trades }
     POST /federation/v1/players/wants         { actor, handle, requestId } -> { complete, cards }

   The server of the one who was asked leads: it decides the order of all
   changes and counts them (revision). The other server keeps a copy. So a
   trade lies here once per player of ours, as leader (lead = 1) or as copy.
   What a player of ours does with a copy goes to the other server first;
   what it cannot take now waits in fed_trq, in order per pair. Prices, what
   was paid and where a card lies never travel. Cards move in the app only,
   when its own player finishes. */
import { kvStore } from './store.js';
import { farHandle, tell, byId, active, post, slow, busy, ask3, fedKeys, fedTables, peerCaps, only, CARD_ID, UUID4, MAX_REPLY, STOP } from './fedfriends.js';

export const TRADE_PATHS = ['/players/trade', '/players/trade-update', '/players/trades', '/players/wants'], BIG_PATHS = TRADE_PATHS.slice(0, 2), BIG_BODY = 65536;
const LINES = 60, OPEN = 10, PAGE = 100, MAX_WANTS = 2000, KEEP_DAYS = 90, SEND_DAYS = 30, DAY = 86400000;
const HEAD = ['actor', 'handle', 'requestId'], STATES = ['open', 'accepted', 'declined', 'withdrawn', 'countered', 'cancelled', 'done'], live = (s)=>s === 'open' || s === 'accepted';
const ours = (pid)=>pid + '@deckhand', plain = (v, n)=>String(v || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, n).trim();

let made = null;
async function tables(db){
  if(!made) made = fedTables(db).then(()=>db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS fed_tr (tid TEXT PRIMARY KEY, pid TEXT NOT NULL, other TEXT NOT NULL, lead INTEGER NOT NULL, st TEXT NOT NULL, rev INTEGER NOT NULL, ev TEXT NOT NULL DEFAULT '', v TEXT NOT NULL, t INTEGER NOT NULL)"),
    db.prepare('CREATE INDEX IF NOT EXISTS fed_tr_pid ON fed_tr (pid, other, st)'),
    db.prepare("CREATE TABLE IF NOT EXISTS fed_trq (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, pid TEXT NOT NULL, other TEXT NOT NULL, tid TEXT NOT NULL, op TEXT NOT NULL, v TEXT NOT NULL DEFAULT '', t INTEGER NOT NULL, next INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0)"),
    db.prepare('CREATE INDEX IF NOT EXISTS fed_trq_pid ON fed_trq (pid, other)'),
    db.prepare('CREATE TABLE IF NOT EXISTS fed_trev (id TEXT PRIMARY KEY, t INTEGER NOT NULL)')
  ])).catch(e=>{ made = null; throw e; });
  return made;
}
const rowOf = async (db, tid)=>{ const r = await db.prepare('SELECT * FROM fed_tr WHERE tid = ?').bind(tid).first(); if(r) r.v = JSON.parse(r.v); return r; };

/* ---------- the rules ---------- */
/* one change; null = not possible now */
function step(t, who, op, side, line){
  const next = (c)=>({ ...t, ...c, revision: t.revision + 1, updatedAt: Date.now() }), asker = who === t.from;
  if(!asker && who !== t.to) return null;
  if(op === 'withdraw') return asker && t.state === 'open' ? next({ state: 'withdrawn' }) : null;
  const say = { accept: 'accepted', decline: 'declined', counter: 'countered' }[op];
  if(say) return !asker && t.state === 'open' ? next({ state: say }) : null;
  if(t.state !== 'accepted') return null;
  if(op === 'finish'){ if(t.finished.includes(who)) return null; const f = t.finished.concat(who); return next({ finished: f, state: f.length === 2 ? 'done' : 'accepted' }); }
  if(t.finished.length) return null;   // somebody's cards moved already
  if(op === 'cancel') return next({ state: 'cancelled' });
  if(op !== 'remove' || (side !== 'want' && side !== 'give') || !t[side][line]) return null;
  const l = { want: t.want, give: t.give, [side]: t[side].filter((_, i)=>i !== line) };
  return next({ ...l, state: l.want.length + l.give.length ? 'accepted' : 'cancelled' });
}
const text = (v, n)=>typeof v === 'string' && v.length > 0 && v.length <= n, whole = (v, a, b)=>Number.isInteger(v) && v >= a && v <= b;
const okLines = (a)=>Array.isArray(a) && a.length <= LINES && a.every(c=>only(c, ['name', 'set', 'collectorNumber', 'scryfallId', 'foil', 'quantity']) && text(c.name, 250) && (c.set === null || (typeof c.set === 'string' && /^[a-z0-9]{2,8}$/.test(c.set)))
  && (c.collectorNumber === null || text(c.collectorNumber, 16)) && (c.scryfallId === null || (typeof c.scryfallId === 'string' && CARD_ID.test(c.scryfallId))) && typeof c.foil === 'boolean' && whole(c.quantity, 1, 99));
const okId = (v)=>typeof v === 'string' && UUID4.test(v), okNote = (v)=>typeof v === 'string' && v.length <= 500;
const okTrade = (t)=>only(t, ['tradeId', 'counterOf', 'from', 'to', 'state', 'revision', 'want', 'give', 'note', 'finished', 'createdAt', 'updatedAt']) && okId(t.tradeId) && (t.counterOf === null || okId(t.counterOf)) && typeof t.from === 'string' && typeof t.to === 'string'
  && STATES.includes(t.state) && whole(t.revision, 1, 1e9) && okLines(t.want) && okLines(t.give) && okNote(t.note) && Array.isArray(t.finished) && new Set(t.finished).size === t.finished.length && t.finished.every(f=>f === t.from || f === t.to) && whole(t.createdAt, 0, STOP) && whole(t.updatedAt, 0, STOP);
const same = (a, b)=>JSON.stringify([a.want, a.give].map(l=>l.map(key))) === JSON.stringify([b.want, b.give].map(l=>l.map(key)));
const key = (c)=>[c.name, c.set, c.collectorNumber, c.scryfallId, c.foil, c.quantity].join('|');
/* cards only ever leave a trade; nobody can slip one in */
const within = (now, was)=>['want', 'give'].every(s=>{ let i = 0; return now[s].every(c=>{ while(i < was[s].length && key(was[s][i]) !== key(c)) i++; return i++ < was[s].length; }); });

/* ---------- telling our player ---------- */
const short = (l)=>l.slice(0, 4).map(c=>c.quantity + ' ' + c.name).join(', ') + (l.length > 4 ? ' +' + (l.length - 4) : '');
/* what is new for our player; own = what they just did themselves */
function news(was, t, me, own){
  const mine = t.from === me, base = { xid: t.tradeId, x: short(t.give) + ' \u21c4 ' + short(t.want), g: short(mine ? t.want : t.give), w: short(mine ? t.give : t.want) }, ans = (st, more)=>({ k: 'xans', kk: 'trade', st, ...base, ...more });
  if(!was) return { k: 'trade', ...base, ...(t.counterOf ? { re: 1 } : {}) };
  if(t.state === 'withdrawn') return own ? null : ans('gone', { wd: 1 });
  if(t.state === 'cancelled') return own === 'cancel' || own === 'remove' ? null : ans('gone', { x: short(was.give) + ' \u21c4 ' + short(was.want) });
  if(t.state === 'declined') return ans('no');
  const other = mine ? t.to : t.from; if(t.finished.includes(other) && !was.finished.includes(other)) return ans('done');
  if(was.state === 'open' && t.state === 'accepted') return ans('ok');
  if(own !== 'remove' && t.want.length + t.give.length < was.want.length + was.give.length){ const left = t.want.concat(t.give).map(key), c = was.want.concat(was.give).find(c=>{ const i = left.indexOf(key(c)); if(i < 0) return true; left.splice(i, 1); return false; }); return ans('cut', { x: c ? c.name : '' }); }
  return null;   // countered: the counter-offer itself says it
}
async function hear(db, pid, other, was, t, own){
  const ev = news(was, t, ours(pid), own); if(!ev) return;
  const e = await active(db, pid, other), p = await kvStore(db, 'prof').get('p:' + pid, { type: 'json' });
  await tell(db, pid, p, { from: other, name: (e && e.name) || '', ...ev }, 'trd');
}

/* ---------- keeping it ---------- */
/* change the row if nobody else did; more = statements that only count when it worked */
async function change(db, row, t, ev, more = ()=>[]){
  const mark = ev || crypto.randomUUID();
  const r = await db.batch([db.prepare('UPDATE fed_tr SET st = ?, rev = ?, ev = ?, v = ?, t = ? WHERE tid = ? AND rev = ?').bind(t.state, t.revision, mark, JSON.stringify(t), Date.now(), row.tid, row.rev)].concat(more(mark)));
  return r[0].meta.changes > 0;
}
const heard = (db, tid, id)=>db.prepare('INSERT INTO fed_trev (id, t) SELECT ?, ? FROM fed_tr WHERE tid = ? AND ev = ? ON CONFLICT DO NOTHING').bind(id, Date.now(), tid, id);
const queue = (db, tid, op, v, mark)=>db.prepare(`INSERT INTO fed_trq (id, pid, other, tid, op, v, t) SELECT ?, pid, other, tid, ?, ?, ? FROM fed_tr WHERE tid = ?${mark ? ' AND ev = ?' : ''}`).bind(crypto.randomUUID(), op, v ? JSON.stringify(v) : '', Date.now(), tid, ...(mark ? [mark] : []));
/* a newer version from the server that leads */
async function adopt(db, pid, other, t, own){
  for(let i = 0; i < 3; i++){
    const row = await rowOf(db, t.tradeId); if(!row || row.pid !== pid || row.other !== other || row.lead) return 'gone';
    if(row.rev >= t.revision || !live(row.st)) return '';
    if(!within(t, row.v)) return 'bad';
    if(await change(db, row, { ...t, note: row.v.note, counterOf: row.v.counterOf, createdAt: row.v.createdAt })){ await hear(db, pid, other, row.v, t, own); return ''; }
  }
  return '';
}

/* ---------- what the other server sends us (signature and friendship were checked) ---------- */
export async function onFarTrade(env, sub, d, pid, x, underLimit){
  const db = env.DB, no = (s, error)=>({ s, o: { error } }), me = d.handle, from = d.actor; await tables(db);
  if(sub === '/players/wants') return only(d, HEAD) ? wantsFor(db, pid, x.p) : no(400, 'fields');
  if(sub === '/players/trades'){
    if(!only(d, HEAD)) return no(400, 'fields');
    const l = (await db.prepare('SELECT v FROM fed_tr WHERE pid = ? AND other = ? AND lead = 1 ORDER BY t DESC LIMIT ?').bind(pid, from, PAGE).all()).results || [], trades = []; let n = 0;
    for(const r of l){ n += new TextEncoder().encode(r.v).length + 1; if(n > MAX_REPLY - 1000) break; trades.push(JSON.parse(r.v)); }
    return { o: { trades } };
  }
  if(sub === '/players/trade-update'){
    const t = d.trade; if(!only(d, HEAD.concat('trade')) || !okTrade(t)) return no(400, 'fields');
    if(t.from !== me || t.to !== from) return no(404, 'not_found');
    const r = await adopt(db, pid, from, t); if(r) return no(r === 'bad' ? 400 : 404, r === 'bad' ? 'cards' : 'not_found');   // our player never asked for it
    return { o: { tradeId: t.tradeId, revision: (await rowOf(db, t.tradeId)).rev } };
  }
  const op = d.op, make = op === 'propose';
  if(!only(d, HEAD.concat('op', 'eventId', 'tradeId', make ? ['counterOf', 'want', 'give', 'note'] : ['withdraw', 'cancel', 'finish'].includes(op) ? 'revision' : op === 'remove' ? ['revision', 'side', 'line'] : '?')) || !okId(d.eventId) || !okId(d.tradeId)) return no(400, 'fields');
  if(make ? !(d.counterOf === null || okId(d.counterOf)) || !okLines(d.want) || !okLines(d.give) || !(d.want.length + d.give.length) || !okNote(d.note) : !whole(d.revision, 1, 1e9) || (op === 'remove' && (!['want', 'give'].includes(d.side) || !whole(d.line, 0, LINES - 1)))) return no(400, 'fields');
  const row = await rowOf(db, d.tradeId); if(row && (row.pid !== pid || row.other !== from || !row.lead)) return no(404, 'not_found');
  if(row && await db.prepare('SELECT 1 AS n FROM fed_trev WHERE id = ?').bind(d.eventId).first()) return { o: { trade: row.v } };   // sent again: it was done already
  const now = (r)=>({ s: 409, o: { trade: r.v } });
  if(make){
    if(row) return now(row);
    if((await db.prepare("SELECT COUNT(*) AS n FROM fed_tr WHERE pid = ? AND other = ? AND lead = 1 AND st = 'open'").bind(pid, from).first()).n >= OPEN || !(await underLimit(db, 'ft|' + from, 120))) return no(429, 'limit');
    const t = { tradeId: d.tradeId, counterOf: d.counterOf, from, to: me, state: 'open', revision: 1, want: d.want, give: d.give, note: d.note, finished: [], createdAt: Date.now(), updatedAt: Date.now() };
    const r = await db.batch([db.prepare("INSERT INTO fed_tr (tid, pid, other, lead, st, rev, ev, v, t) VALUES (?, ?, ?, 1, 'open', 1, ?, ?, ?) ON CONFLICT (tid) DO NOTHING").bind(t.tradeId, pid, from, d.eventId, JSON.stringify(t), Date.now()), heard(db, t.tradeId, d.eventId)]);
    if(r[0].meta.changes) await hear(db, pid, from, null, t);
    if(Math.random() < 0.05) await tidy(db);
    return { o: { trade: (await rowOf(db, t.tradeId)).v } };
  }
  if(!row) return no(404, 'not_found');
  if(!(await underLimit(db, 'fa|' + from, 600))) return no(429, 'limit');
  const t = row.rev === d.revision ? step(row.v, from, op, d.side, d.line) : null;
  if(!t || !(await change(db, row, t, d.eventId, ()=>[heard(db, t.tradeId, d.eventId)]))) return now(await rowOf(db, d.tradeId));
  await hear(db, pid, from, row.v, t);
  return { o: { trade: t } };
}
async function tidy(db){
  await db.batch([db.prepare("DELETE FROM fed_tr WHERE st NOT IN ('open', 'accepted') AND t < ?").bind(Date.now() - KEEP_DAYS * DAY), db.prepare('DELETE FROM fed_trev WHERE t < ?').bind(Date.now() - KEEP_DAYS * DAY)]);
}
/* the Wants of our player, only when they set them to Friends */
async function wantsFor(db, pid, p){
  const b = (p.binders || []).find(q=>q && q.id === '__wants__' && /^W[A-Z0-9]{8}$/.test(q.wid || '')), w = b && await kvStore(db, 'wants').get('w:' + b.wid, { type: 'json' });
  if(!w || w.o !== pid || !Array.isArray(w.cards)) return { s: 404, o: { error: 'not_found' } };
  const all = w.cards.map(c=>{ const id = (/^https:\/\/cards\.scryfall\.io\/[^?#]*\/([0-9a-f-]{36})\./.exec(String(c.img || '')) || [])[1]; return { name: plain(c.n, 250), scryfallId: id && CARD_ID.test(id) ? id : null, quantity: Math.max(1, Math.floor(+c.q || 1)) }; }).filter(c=>c.name);
  return { o: { complete: all.length <= MAX_WANTS && !(b.c > all.length), cards: all.slice(0, MAX_WANTS) } };
}

/* ---------- what we send ---------- */
let due = false;
/* in order per pair; the answers by number of the message, for who is waiting on the screen */
export async function flushTrades(env, pid, other){
  const got = new Map(); if(!(await fedKeys(env)).ok) return got;
  const db = env.DB; await tables(db); if(!pid) due = false;
  for(let i = 0; i < 8; i++){
    const now = Date.now(), one = pid ? ' AND pid = ? AND other = ?' : '';
    const e = await db.prepare(`UPDATE fed_trq SET next = ?, tries = tries + 1 WHERE seq = (SELECT seq FROM fed_trq WHERE next <= ?${one} AND seq IN (SELECT MIN(seq) FROM fed_trq GROUP BY pid, other) ORDER BY seq LIMIT 1) AND next <= ? RETURNING *`).bind(now + 30000, now, ...(pid ? [pid, other] : []), now).first();
    if(!e) break;
    const drop = ()=>db.prepare('DELETE FROM fed_trq WHERE seq = ?').bind(e.seq).run(), later = (ms)=>db.prepare('UPDATE fed_trq SET next = ? WHERE seq = ?').bind(now + ms, e.seq).run();
    const l = await active(db, e.pid, e.other), row = await rowOf(db, e.tid), up = e.op === 'up';
    if(!l || l.st !== 'accepted' || !row){ await drop(); continue; }
    const close = async (st)=>{ await drop(); const r = await rowOf(db, e.tid); if(r && !r.lead && live(r.st)) await change(db, r, { ...r.v, state: st, revision: r.rev + 1, updatedAt: Date.now() }); };
    if(now - e.t > SEND_DAYS * DAY){ if(e.op === 'propose') await close('cancelled'); else await drop(); continue; }
    const caps = busy() ? null : await peerCaps(); if(!caps || !caps.includes('trades-v1')){ await later(caps ? 3600000 : 60000); break; }   // it cannot, or it is out
    const r = await post(env, up ? '/players/trade-update' : '/players/trade', { ...ask3(l), ...(up ? { trade: row.v } : { op: e.op, eventId: e.id, tradeId: e.tid, ...JSON.parse(e.v) }) }, MAX_REPLY), t = !up && r.j && only(r.j, ['trade']) && okTrade(r.j.trade) && r.j.trade.tradeId === e.tid && r.j.trade.from === row.v.from && r.j.trade.to === row.v.to ? r.j.trade : null;
    got.set(e.tid + e.op, r.s);
    if(up ? r.s === 200 && r.j && r.j.tradeId === e.tid : r.s === 200 && t){ await drop(); if(t) await adopt(db, e.pid, e.other, t, e.op); }
    else if(r.s === 409 && t){
      await adopt(db, e.pid, e.other, t, ''); const n = await rowOf(db, e.tid);
      // the other finished first: the same cards, so mine still counts
      const again = e.op === 'finish' && n.st === 'accepted' && same(t, row.v) && !n.v.finished.includes(ours(e.pid)) && e.tries < 20;
      if(again){ const id = crypto.randomUUID(); await db.prepare('UPDATE fed_trq SET id = ?, v = ?, next = 0 WHERE seq = ?').bind(id, JSON.stringify({ revision: n.rev }), e.seq).run(); }
      else await drop();
    }
    else if([400, 403, 404, 409].includes(r.s) || (r.s === 429 && e.op === 'propose' && pid)){ console.log('federation: trade refused', r.s, e.op); if(!up && (e.op === 'propose' || r.s === 403 || r.s === 404)) await close(row.st === 'open' && e.op !== 'propose' ? 'withdrawn' : 'cancelled'); else await drop(); }
    else { slow(r); await later(Math.max(r.ra * 1000, Math.min(6 * 3600000, 30000 * 2 ** Math.min(e.tries - 1, 12)))); if(pid || r.s === 0) break; }
  }
  return got;
}
/* right after the answer to our player */
export function tradesAfter(env, ctx){
  if(!due || !ctx || !ctx.waitUntil) return; due = false;
  ctx.waitUntil(flushTrades(env).catch(e=>console.log('federation trades', String(e && e.name || e))));
}
/* the friendship is over: nothing stays open. What was finished remains. */
export async function endTrades(db, pid, other){
  await tables(db);
  await db.prepare('DELETE FROM fed_trq WHERE pid = ? AND other = ?').bind(pid, other).run();
  for(const { tid } of (await db.prepare("SELECT tid FROM fed_tr WHERE pid = ? AND other = ? AND st IN ('open', 'accepted')").bind(pid, other).all()).results || []){
    const r = await rowOf(db, tid); if(r && live(r.st)) await change(db, r, { ...r.v, state: r.st === 'open' ? 'withdrawn' : 'cancelled', revision: r.rev + 1, updatedAt: Date.now() });
  }
}
export async function forgetTrades(db, pid){ await tables(db); await db.batch([db.prepare('DELETE FROM fed_tr WHERE pid = ?').bind(pid), db.prepare('DELETE FROM fed_trq WHERE pid = ?').bind(pid)]); }

/* ---------- for our own players (called by profiles.js), in the words of a trade here ---------- */
const lineOut = (c)=>({ n: c.name, q: c.quantity, ...(c.set ? { s: c.set } : {}), ...(c.collectorNumber ? { cn: c.collectorNumber } : {}), ...(c.foil ? { f: 1 } : {}), ...(c.scryfallId ? { id: c.scryfallId } : {}) });
const lineIn = (c)=>({ name: c.n, set: c.s || null, collectorNumber: c.cn || null, scryfallId: c.id || null, foil: !!c.f, quantity: c.q });
const ST = { open: 'open', accepted: 'ok', declined: 'no', done: 'done' };
const off = (op)=>op === 'withdraw' || op === 'cancel';
/* waits: what of ours is still on its way */
function item(row, name, waits){
  const t = row.v, me = ours(row.pid), id = (h)=>h === me ? row.pid : h, w = waits.filter(q=>q.tid === row.tid && q.op !== 'up');
  if(!ST[t.state] || w.some(q=>off(q.op))) return null;
  const dn = {}; for(const f of t.finished) dn[id(f)] = t.updatedAt;
  return { xid: t.tradeId, k: 'trade', by: id(t.from), to: id(t.to), t: t.createdAt, upd: t.updatedAt, st: ST[t.state], data: { v: 2, note: plain(t.note, 500), gc: t.give.map(lineOut), wc: t.want.map(lineOut), give: t.give.map(c=>c.quantity + ' ' + c.name), want: t.want.map(c=>c.quantity + ' ' + c.name), ...(t.counterOf ? { re: 1 } : {}) },
    ...(t.finished.length ? { dn } : {}), mine: t.from === me, other: row.other, oname: name, far: 1, ...(w.length ? { wait: w[w.length - 1].op } : {}) };
}
const waiting = async (db, pid, other)=>(await db.prepare("SELECT tid, op, id FROM fed_trq WHERE pid = ? AND op <> 'up'" + (other ? ' AND other = ?' : '')).bind(...[pid].concat(other ? [other] : [])).all()).results || [];
const show = async (db, tid, name)=>{ const r = await rowOf(db, tid); return r ? item(r, name, await waiting(db, r.pid, r.other)) : null; };
async function ready(env, pid, other){
  if(!farHandle(other)) return { error: 'id' };
  if(!(await fedKeys(env)).ok) return { error: 'peer' };
  await tables(env.DB);
  const e = await active(env.DB, pid, other); if(!e || e.st !== 'accepted') return { error: 'friend' };
  const caps = await peerCaps(); return caps && !(caps.includes('friends-v1') && caps.includes('trades-v1')) ? { error: 'off' } : { e };   // out for a moment: it waits
}
/* a new request, or a counter-offer to the one it answers */
export async function farPropose(env, pid, other, want, give, note, re){
  const q = await ready(env, pid, other); if(q.error) return q;
  if(!want.length && !give.length) return { error: 'empty' };
  if(want.length > LINES || give.length > LINES) return { error: 'many' };
  const db = env.DB, me = ours(pid);
  if((await db.prepare("SELECT COUNT(*) AS n FROM fed_tr WHERE pid = ? AND other = ? AND lead = 0 AND st = 'open'").bind(pid, other).first()).n >= OPEN) return { error: 'limit' };
  const v = { counterOf: re || null, want: want.map(lineIn), give: give.map(lineIn), note: String(note || '').slice(0, 500) }, t = { tradeId: crypto.randomUUID(), counterOf: v.counterOf, from: me, to: other, state: 'open', revision: 1, want: v.want, give: v.give, note: v.note, finished: [], createdAt: Date.now(), updatedAt: Date.now() };
  if(!okTrade(t)) return { error: 'card' };
  if(new TextEncoder().encode(JSON.stringify(t)).length > BIG_BODY - 4000) return { error: 'many' };
  const add = (mark)=>[db.prepare(`INSERT INTO fed_tr (tid, pid, other, lead, st, rev, v, t) SELECT ?, ?, ?, 0, 'open', 1, ?, ?${mark ? ' FROM fed_tr WHERE tid = ? AND ev = ?' : ''}`).bind(t.tradeId, pid, other, JSON.stringify(t), Date.now(), ...(mark ? [re, mark] : [])), queue(db, t.tradeId, 'propose', v)];
  if(re){
    const o = okId(re) ? await rowOf(db, re) : null, n = o && o.pid === pid && o.other === other && o.lead ? step(o.v, me, 'counter') : null;
    if(!n || !(await change(db, o, n, '', (mark)=>[queue(db, re, 'up', null, mark)].concat(add(mark))))) return { error: 'gone' };
  } else await db.batch(add());
  const got = await flushTrades(env, pid, other); due = true;
  const row = await rowOf(db, t.tradeId); if(!row || !live(row.st)) return { error: got.get(t.tradeId + 'propose') === 429 ? 'limit' : 'refused' };
  return { item: await show(db, t.tradeId, q.e.name) };
}
/* accept, decline, withdraw or call off, take a card out, finish */
export async function farChange(env, pid, tid, op, side, line, n){
  const db = env.DB; if(!(await fedKeys(env)).ok) return { error: 'peer' }; await tables(db);
  const first = await rowOf(db, tid); if(!first || first.pid !== pid) return { error: 'gone' };
  const e = await active(db, pid, first.other), me = ours(pid); if(!e || e.st !== 'accepted') return { error: 'friend' };
  for(let i = 0; i < 3; i++){
    const row = await rowOf(db, tid), want = op === 'off' ? (row.st === 'open' ? 'withdraw' : 'cancel') : op;
    if(want === 'finish' && row.v.finished.includes(me)) return { item: await show(db, tid, e.name), row };
    const w = row.lead ? [] : (await waiting(db, pid, row.other)).filter(q=>q.tid === tid);
    if(w.some(q=>q.op === want) && (off(want) || want === 'finish')) return { item: await show(db, tid, e.name), row };
    if(w.length && !(want === 'withdraw' && w.every(q=>q.op === 'propose'))) return { error: 'wait' };
    if(want === 'remove' && (!row.v[side] || !row.v[side][line] || row.v[side][line].name !== n)) return { error: 'card' };
    const t = step(row.v, me, want, side, line); if(!t) return { error: 'move' };
    if(row.lead){ if(!(await change(db, row, t, '', (mark)=>[queue(db, tid, 'up', null, mark)]))) continue; due = true; return { item: await show(db, tid, e.name), row }; }
    const id = crypto.randomUUID();
    await db.prepare('INSERT INTO fed_trq (id, pid, other, tid, op, v, t) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(id, pid, row.other, tid, want, JSON.stringify({ revision: row.rev, ...(want === 'remove' ? { side, line } : {}) }), Date.now()).run();
    await flushTrades(env, pid, row.other); due = true;
    const now = await rowOf(db, tid), left = (await waiting(db, pid, row.other)).some(q=>q.tid === tid), did = left || (want === 'finish' ? now.v.finished.includes(me) : want === 'remove' ? now.rev === t.revision && now.st !== 'done' : now.st === t.state);
    return did ? { item: await show(db, tid, e.name), row } : { error: 'changed' };
  }
  return { error: 'changed' };
}
/* everything open, agreed or lately closed, with far friends */
const synced = new Map();
export async function farTrades(env, pid){
  const o = { items: [] }; if(!env.DB || !env.FED_PRIVATE_KEY || !(await fedKeys(env)).ok) return o;
  const db = env.DB; await tables(db);
  const links = new Map(((await db.prepare("SELECT * FROM fed_link WHERE pid = ? AND st = 'accepted'").bind(pid).all()).results || []).map(e=>[e.other, e])); if(!links.size) return o;
  const caps = await peerCaps(); if(caps){ o.on = caps.includes('friends-v1') && caps.includes('trades-v1') ? 1 : 0; o.wants = caps.includes('wants-v1') ? 1 : 0; }
  const rows = async ()=>((await db.prepare("SELECT * FROM fed_tr WHERE pid = ? AND (st IN ('open', 'accepted') OR t > ?) ORDER BY t DESC LIMIT 200").bind(pid, Date.now() - 14 * DAY).all()).results || []).map(r=>({ ...r, v: JSON.parse(r.v) }));
  let l = await rows();
  if(o.on && !busy()){   // copies: now and then the whole list again, for what got lost on the way
    if(synced.size > 2000) synced.clear();
    const ask = [...new Set(l.filter(r=>!r.lead && live(r.st)).map(r=>r.other))].filter(h=>links.has(h) && Date.now() - (synced.get(links.get(h).id) || 0) > 300000).slice(0, 4);
    await Promise.all(ask.map(async h=>{ const e = links.get(h); synced.set(e.id, Date.now());
      const r = await post(env, '/players/trades', ask3(e), MAX_REPLY); slow(r); if(r.s !== 200 || !only(r.j, ['trades']) || !Array.isArray(r.j.trades)) return;
      const q = await waiting(db, pid, h);
      for(const t of r.j.trades.slice(0, PAGE)) if(okTrade(t) && t.from === ours(pid) && t.to === h && !q.some(w=>w.tid === t.tradeId)) await adopt(db, pid, h, t);
    })).catch(()=>{});
    if(ask.length) l = await rows();
  }
  const w = await waiting(db, pid);
  for(const r of l){ const e = links.get(r.other), i = e && item(r, e.name, w); if(i) o.items.push(i); }
  return o;
}
/* the Wants of a far friend: five minutes in memory at most, never stored */
const lists = new Map();
export async function farWants(env, pid, other){
  const q = await ready(env, pid, other); if(q.error && q.error !== 'off') return q;
  const e = q.e || await active(env.DB, pid, other), m = lists.get(e.id), old = m && Date.now() - m.t < 300000 ? m.o : null; if(old && Date.now() - m.t < 60000) return old;
  const caps = await peerCaps(); if(!caps || busy()) return old || { error: 'down' }; if(!caps.includes('wants-v1')) return { error: 'off' };
  const r = await post(env, '/players/wants', ask3(e), MAX_REPLY), j = r.j; slow(r);
  if(r.s === 403 || r.s === 404){ lists.delete(e.id); return { error: r.s === 403 ? 'friend' : 'none' }; }
  if(r.s !== 200 || !only(j, ['complete', 'cards']) || typeof j.complete !== 'boolean' || !Array.isArray(j.cards) || j.cards.length > MAX_WANTS || !j.cards.every(c=>only(c, ['name', 'scryfallId', 'quantity']) && text(c.name, 250) && (c.scryfallId === null || (typeof c.scryfallId === 'string' && CARD_ID.test(c.scryfallId))) && whole(c.quantity, 1, 1e9))) return old || { error: 'down' };
  const a = await byId(env.DB, e.id); if(!a || a.st !== 'accepted') return { error: 'friend' };
  if(lists.size > 300) lists.clear();
  const o = { cards: j.cards.map(c=>({ n: c.name, q: c.quantity, id: c.scryfallId || '' })), full: j.complete ? 1 : 0 }; lists.set(e.id, { t: Date.now(), o });
  return o;
}
