/* Deckhand 4.113: binders shared for a while. The collection is never open to
   friends by itself: someone asks to see binders for a day or a week, the
   owner picks which ones and for how long, or says no. It ends by itself and
   the owner can stop it sooner. There is no link: a share belongs to one
   person, and every look is checked here -- the right person, still a friend,
   not over. Once it is over the cards are deleted, not just hidden.
   Only a card's name, printing, foil, amount and market price come here: no
   prices paid, no notes, no other binders.

   POST /api/profile { key, action, ... }   (all need an account)
     bsask { pid, days, note }          -> {}         (3 a day per friend)
     bsgive { pid, days, binders:[{ id, n, img, cards:[...] }] } -> { id, exp }
     bsput { id, binders:[...] }        -> {}         (the owner's binder changed; the time stays)
     bsend { id }                       -> {}         (refuse, withdraw, stop or put away)
     bslist                             -> { now, items:[{ id, mine, other, name, st, days, note, t, exp, b:[{ id, n, c, img }] }] }
     bscards { id, bid }                -> { cards, exp }   ("over" when it ended)
   Events: bask, bgive, bno (refused), bstop (stopped sooner). */
import { ensureTables } from './store.js';
import { pack, unpack } from './pack.js';

const DAY = 86400000, DAYS = [1, 7];
const MAX_BINDERS = 12, MAX_CARDS = 4000, MAX_PAIR = 5, MAX_OWNER = 40, MAX_ASKS = 20;
const SID = /^[0-9a-f]{32}$/, PID = /^[0-9a-f]{16}$/, BID = /^[A-Za-z0-9_:-]{1,60}$/;
const ART = 'https://cards.scryfall.io/';
const str = (v, n)=>String(v == null ? '' : v).slice(0, n);
const art = (v)=>{ v = String(v || ''); return v.startsWith(ART) && /^[\w\/.?=-]{1,200}$/.test(v.slice(ART.length)) ? v : ''; };
const hexId = ()=>{ const b = new Uint8Array(16); crypto.getRandomValues(b); return Array.from(b).map(x=>x.toString(16).padStart(2, '0')).join(''); };

let ready = null, swept = 0;
export function bindTables(db){
  if(!ready) ready = ensureTables(db).then(()=>db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS bind_share (id TEXT PRIMARY KEY, owner TEXT NOT NULL, viewer TEXT NOT NULL, st TEXT NOT NULL, days INTEGER NOT NULL, note TEXT, t INTEGER NOT NULL, exp INTEGER NOT NULL, idx TEXT)"),
    db.prepare('CREATE INDEX IF NOT EXISTS bind_share_o ON bind_share (owner)'),
    db.prepare('CREATE INDEX IF NOT EXISTS bind_share_v ON bind_share (viewer)'),
    db.prepare('CREATE INDEX IF NOT EXISTS bind_share_e ON bind_share (exp)'),
    db.prepare('CREATE TABLE IF NOT EXISTS bind_card (share TEXT NOT NULL, bid TEXT NOT NULL, v TEXT, PRIMARY KEY (share, bid))')
  ])).catch(e=>{ ready = null; throw e; });
  return ready;
}
/* what is over goes for good; asked for by any player's visit, at most every ten minutes */
export async function bindSweep(db, now, force){
  if(!force && now - swept < 600000) return;
  swept = now;
  await bindTables(db);
  await db.batch([
    db.prepare('DELETE FROM bind_card WHERE share IN (SELECT id FROM bind_share WHERE exp <= ?)').bind(now),
    db.prepare('DELETE FROM bind_share WHERE exp <= ?').bind(now)
  ]);
}
const dropSql = (db, id)=>[db.prepare('DELETE FROM bind_card WHERE share = ?').bind(id), db.prepare('DELETE FROM bind_share WHERE id = ?').bind(id)];
/* no longer friends: nothing between the two stays */
export async function bindCut(db, a, b){
  await bindTables(db);
  const w = '((owner = ? AND viewer = ?) OR (owner = ? AND viewer = ?))';
  await db.batch([
    db.prepare(`DELETE FROM bind_card WHERE share IN (SELECT id FROM bind_share WHERE ${w})`).bind(a, b, b, a),
    db.prepare(`DELETE FROM bind_share WHERE ${w}`).bind(a, b, b, a)
  ]);
}
export async function bindWipe(db, pid){
  await bindTables(db);
  await db.batch([
    db.prepare('DELETE FROM bind_card WHERE share IN (SELECT id FROM bind_share WHERE owner = ? OR viewer = ?)').bind(pid, pid),
    db.prepare('DELETE FROM bind_share WHERE owner = ? OR viewer = ?').bind(pid, pid)
  ]);
}
function cleanBinders(list){
  const out = [], seen = new Set(); let n = 0;
  for(const b of Array.isArray(list) ? list : []){
    const id = str(b && b.id, 60);
    if(!BID.test(id) || id === '__wants__' || seen.has(id) || !Array.isArray(b.cards)) continue;
    seen.add(id);
    const cards = b.cards.map(c=>c && typeof c === 'object' ? { n: str(c.n, 140), q: Math.max(1, Math.min(999, Math.round(+c.q || 1))), s: str(c.s, 12), cn: str(c.cn, 12), ...(c.f ? { f: 1 } : {}), img: art(c.img), eur: typeof c.eur === 'number' && isFinite(c.eur) && c.eur >= 0 ? Math.round(c.eur * 100) / 100 : null } : null).filter(c=>c && c.n);
    n += cards.length;
    out.push({ id, n: str(b.n, 80), img: art(b.img), c: cards.reduce((a, c)=>a + c.q, 0), cards });
  }
  return { list: out, n };
}
const idxOf = (list)=>JSON.stringify(list.map(({ id, n, img, c })=>({ id, n, img, c })));
const cardSql = (db, id, b)=>db.prepare('INSERT INTO bind_card (share, bid, v) VALUES (?, ?, ?) ON CONFLICT (share, bid) DO UPDATE SET v = excluded.v').bind(id, b.id, pack(JSON.stringify(b.cards)));

/* what I share, what is shared with me and what is asked; also part of "friends" */
export async function bindList(db, pid, getP, isFriend, now){
  await bindTables(db);
  const rows = (await db.prepare('SELECT * FROM bind_share WHERE (owner = ? OR viewer = ?) AND exp > ? ORDER BY t DESC LIMIT 200').bind(pid, pid, now).all()).results || [], who = {}, items = [];
  for(const r of rows){
    const mine = r.owner === pid, other = mine ? r.viewer : r.owner;
    if(!(other in who)){ const p = await getP(other); who[other] = isFriend(other, p) ? p : null; }
    if(!who[other]) continue;
    items.push({ id: r.id, mine, other, name: who[other].name || '', st: r.st, days: r.days, note: r.note || '', t: r.t, exp: r.exp, b: r.idx ? JSON.parse(r.idx) : [] });
  }
  return items;
}
export const BIND_OPS = ['bsask', 'bsgive', 'bsput', 'bsend', 'bslist', 'bscards'];
/* x: what the profile code already knows -- { db, pid, acct, body, json, getP, isFriend, pushEvent, underLimit } */
export async function onBinders(x){
  const { db, pid, body, json, getP, isFriend, pushEvent, underLimit } = x, a = body.action, now = Date.now();
  const no = (error, st)=>json({ ok: false, error }, st || 400);
  if(!x.acct) return no('account', 403);
  await bindTables(db);
  if(a === 'bslist'){ await bindSweep(db, now, true); return json({ ok: true, now, items: await bindList(db, pid, getP, isFriend, now) }); }
  if(a === 'bsask' || a === 'bsgive'){
    const fp = String(body.pid || ''), days = +body.days;
    if(!PID.test(fp) || fp === pid || !DAYS.includes(days)) return no('id');
    const p = await getP(fp);
    if(!isFriend(fp, p)) return no('friend', 403);
    await bindSweep(db, now, true);
    if(a === 'bsask'){
      if(await db.prepare("SELECT 1 AS n FROM bind_share WHERE owner = ? AND viewer = ? AND st = 'ask'").bind(fp, pid).first()) return no('open');
      if(!(await underLimit(db, 'bq|' + pid + '|' + fp, 3)) || !(await underLimit(db, 'bq|' + pid, MAX_ASKS))) return no('limit', 429);
      // an ask nobody answers goes away after two weeks
      await db.prepare("INSERT INTO bind_share (id, owner, viewer, st, days, note, t, exp) VALUES (?, ?, ?, 'ask', ?, ?, ?, ?)").bind(hexId(), fp, pid, days, str(String(body.note || '').replace(/\s+/g, ' ').trim(), 200), now, now + 14 * DAY).run();
      await pushEvent(fp, p, { k: 'bask', d: days, x: 'Vraagt om mappen te zien \u00b7 Asks to see binders' });   // the Android app shows x for a kind it does not know
      return json({ ok: true });
    }
    const { list, n } = cleanBinders(body.binders);
    if(!list.length) return no('empty');
    if(list.length > MAX_BINDERS || n > MAX_CARDS) return no('size', 413);
    if(!(await underLimit(db, 'bg|' + pid, 40))) return no('limit', 429);
    const have = await db.prepare("SELECT COUNT(*) AS n, SUM(viewer = ?) AS p FROM bind_share WHERE owner = ? AND st = 'on'").bind(fp, pid).first();
    if((have.n || 0) >= MAX_OWNER || (have.p || 0) >= MAX_PAIR) return no('many');
    const id = hexId(), exp = now + days * DAY;
    await db.batch([
      ...list.map(b=>cardSql(db, id, b)),
      db.prepare("INSERT INTO bind_share (id, owner, viewer, st, days, note, t, exp, idx) VALUES (?, ?, ?, 'on', ?, '', ?, ?, ?)").bind(id, pid, fp, days, now, exp, idxOf(list)),
      db.prepare("DELETE FROM bind_share WHERE owner = ? AND viewer = ? AND st = 'ask'").bind(pid, fp)
    ]);
    await pushEvent(fp, p, { k: 'bgive', d: days, c: list.length, x: 'Deelt tijdelijk mappen \u00b7 Shares binders for a while' });
    return json({ ok: true, id, exp });
  }
  const id = String(body.id || '');
  if(!SID.test(id)) return no('id');
  const r = await db.prepare('SELECT * FROM bind_share WHERE id = ?').bind(id).first();
  const mine = !!r && r.owner === pid, theirs = !!r && r.viewer === pid;
  if(!r || !(mine || theirs) || r.exp <= now) return no('over', 410);   // over, stopped or someone else's: the same answer
  const other = mine ? r.viewer : r.owner, p = await getP(other);
  if(a === 'bsend'){
    await db.batch(dropSql(db, id));
    if(mine && isFriend(other, p)) await pushEvent(other, p, { k: r.st === 'ask' ? 'bno' : 'bstop', x: r.st === 'ask' ? 'Deelt nu geen mappen \u00b7 Shares no binders now' : 'Mappen niet meer gedeeld \u00b7 Binders no longer shared' });
    return json({ ok: true });
  }
  if(r.st !== 'on' || !isFriend(other, p)) return no('over', 410);
  if(a === 'bscards'){
    if(!theirs) return no('over', 410);
    if(!(await underLimit(db, 'bv|' + pid, 1000))) return no('limit', 429);
    const c = await db.prepare('SELECT v FROM bind_card WHERE share = ? AND bid = ?').bind(id, str(body.bid, 60)).first();
    if(!c) return no('over', 410);
    return json({ ok: true, exp: r.exp, now, cards: JSON.parse(unpack(c.v)) });
  }
  if(a === 'bsput'){   // only binders already in this share: it never grows by itself
    if(!mine) return no('over', 410);
    if(!(await underLimit(db, 'bp|' + pid, 300))) return no('limit', 429);
    const was = JSON.parse(r.idx || '[]'), { list, n } = cleanBinders(body.binders);
    if(n > MAX_CARDS) return no('size', 413);
    const put = list.filter(b=>was.some(w=>w.id === b.id)), gone = (Array.isArray(body.gone) ? body.gone : []).map(String).filter(g=>was.some(w=>w.id === g));
    const idx = was.filter(w=>!gone.includes(w.id)).map(w=>put.find(b=>b.id === w.id) || w);
    if(!idx.length){ await db.batch(dropSql(db, id)); return json({ ok: true, over: 1 }); }
    if(put.length || gone.length) await db.batch([
      ...put.filter(b=>!gone.includes(b.id)).map(b=>cardSql(db, id, b)), ...gone.map(g=>db.prepare('DELETE FROM bind_card WHERE share = ? AND bid = ?').bind(id, g)),
      db.prepare('UPDATE bind_share SET idx = ? WHERE id = ?').bind(idxOf(idx), id)
    ]);
    return json({ ok: true });
  }
  return no('action');
}
