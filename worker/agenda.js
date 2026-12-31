/* Deckhand 4.141: the play calendar ("Speelagenda"), step 1.
   Who can play Magic when, and an invitation to play on a day.

   D1:
     ag_slot (pid, d)   one line per player per day: from, to, formats, and who
                        may see it: 'f' = my friends, else the ids of playgroups
     ag_ses  (id)       an invitation: the day, the time, who hosts, who was
                        asked and what they answered (doc = JSON)
     ag_in   (pid, id)  which invitations a player is in, by day

   4.143, step 2: a game night that someone accepted has a chat for a while.
     ag_msg  (id, n)    the messages of a game night's chat: who, when, and a
                        text (k 'm') or the result of a game (k 'g', JSON)
   The chat is open until a week after the play date. Then it closes, every
   member is told once (they may keep a copy on their own device, or turn the
   group into a playgroup), and a few days later all of it is erased.

   4.145: a calendar link, for devices whose calendar the app cannot reach
   (iPad, iPhone, Mac, a pc). A player switches it on and gets a secret
   address; the calendar app asks that address for the game nights that are
   agreed on (text/calendar). Whoever has the address can read them, so it
   is long, random, and gone the moment the player switches it off.
     ag_feed (tok)      the secret of a link -> whose game nights, and in which language

   4.147, step 4: a page for who has no Deckhand (/g/play-<key>, playweb.js).
   A player switches a link on and passes it on. Whoever opens it gives a name
   and is then a guest of that player: they see the days the player can play
   (those meant for all friends), say when they can themselves, answer the
   game nights the player opened to the link or asked them to, and read the
   results of the nights they joined.
     ag_web   (k)       the key of a player's link -> that player
     ag_guest (tok)     a guest: the secret their browser keeps, their id
                        (w + 15 hex, never a player's id), whose guest, a name
   A guest's days are lines in ag_slot (vis 'w') that only their host reads; in
   a game night a guest stands in inv with g: 1. Guests are in no chat.

   Days are the player's own calendar days (YYYY-MM-DD) and times their own
   clock (HH:MM): players who meet at a table share a clock.
   Read through /api/profile { action: 'cal', op }. */
import { linkHash, isLinkHash } from './secure.js';   // 4.175: a link's secret is kept as a hash and a sealed copy
const DAY = /^\d{4}-\d\d-\d\d$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/, FMT = /^[a-z0-9]{1,20}$/, GID = /^[A-Z0-9]{10}$/, PID = /^[0-9a-f]{16}$/, SID = /^[0-9a-f]{20}$/;
const WID = /^w[0-9a-f]{15}$/, WKEY = /^[A-Za-z0-9]{22}$/, WTOK = /^[0-9a-f]{32}$/, MAX_GUESTS = 60, GUEST_DAYS = 62, GUEST_KEEP = 120;   // 4.147: guests of a link; days a guest is kept after their last visit
export const PLAY_KEY = WKEY;
const MAX_SLOTS = 200, MAX_TO = 24, OPEN = 7, KEEP = 11, MAX_MSG = 2000;   // days the chat is open after the play date; days until all of it is erased
const dayAt = (n)=>new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const real = (d)=>typeof d === 'string' && DAY.test(d) && !isNaN(Date.parse(d + 'T00:00:00Z')) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const okDay = (d)=>real(d) && d >= dayAt(-2) && d <= dayAt(400);
const str = (v, n)=>String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const fmts = (v)=>[...new Set((Array.isArray(v) ? v : []).map(String).filter(x=>FMT.test(x)))].slice(0, 6);
const hex = (n)=>Array.from(crypto.getRandomValues(new Uint8Array(n)), x=>x.toString(16).padStart(2, '0')).join('');
const WD = [['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'], ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']], MON = [['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'], ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']];
/* "za 3 jan" */
export function playDay(d, nl){ if(!real(d)) return ''; const x = new Date(d + 'T12:00:00Z'), i = nl ? 0 : 1; return WD[i][x.getUTCDay()] + ' ' + x.getUTCDate() + ' ' + MON[i][x.getUTCMonth()]; }

let made = null;
export function agendaTables(db){
  return made || (made = db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS ag_slot (pid TEXT NOT NULL, d TEXT NOT NULL, f TEXT NOT NULL, t TEXT NOT NULL, fmt TEXT NOT NULL DEFAULT '', vis TEXT NOT NULL DEFAULT 'f', u INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (pid, d))"),
    db.prepare('CREATE INDEX IF NOT EXISTS ag_slot_d ON ag_slot (d)'),
    db.prepare("CREATE TABLE IF NOT EXISTS ag_ses (id TEXT PRIMARY KEY, own TEXT NOT NULL, d TEXT NOT NULL, doc TEXT NOT NULL, u INTEGER NOT NULL DEFAULT 0)"),
    db.prepare('CREATE TABLE IF NOT EXISTS ag_in (pid TEXT NOT NULL, id TEXT NOT NULL, d TEXT NOT NULL, PRIMARY KEY (pid, id))'),
    db.prepare("CREATE TABLE IF NOT EXISTS ag_msg (id TEXT NOT NULL, n INTEGER NOT NULL, pid TEXT NOT NULL, t INTEGER NOT NULL, k TEXT NOT NULL DEFAULT 'm', x TEXT NOT NULL, PRIMARY KEY (id, n))"),
    db.prepare('CREATE TABLE IF NOT EXISTS ag_feed (tok TEXT PRIMARY KEY, pid TEXT NOT NULL, nl INTEGER NOT NULL DEFAULT 0, t INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ag_feed_pid ON ag_feed (pid)'),
    db.prepare('CREATE TABLE IF NOT EXISTS ag_web (k TEXT PRIMARY KEY, pid TEXT NOT NULL, t INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ag_web_pid ON ag_web (pid)'),
    db.prepare('CREATE TABLE IF NOT EXISTS ag_guest (tok TEXT PRIMARY KEY, gk TEXT NOT NULL, own TEXT NOT NULL, n TEXT NOT NULL, t INTEGER NOT NULL DEFAULT 0, u INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ag_guest_own ON ag_guest (own)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ag_guest_gk ON ag_guest (gk)')
  ]).then(async ()=>{   // 4.175: the sealed copy of a link's secret
    for(const t of ['ag_feed', 'ag_web']){ try{ await db.prepare('SELECT sl FROM ' + t + ' LIMIT 1').first(); }catch(e){ try{ await db.prepare('ALTER TABLE ' + t + " ADD COLUMN sl TEXT NOT NULL DEFAULT ''").run(); }catch(e2){} } }
  }).catch(e=>{ made = null; throw e; }));
}
/* 4.175: how a link's secret is stored. With a seal: its hash and the sealed copy. Without one: as it was. */
async function linkPut(api, x){ const sl = api && api.seal ? await api.seal(x) : ''; return sl ? [await linkHash(x), sl] : [x, '']; }
/* the readable secret of a stored link, or null when the seal can no longer be opened */
async function linkShow(api, key, sl){ return !isLinkHash(key) ? key : (api && api.open && sl ? await api.open(sl) : null); }
const slotOut = (r)=>({ d: r.d, f: r.f, t: r.t, fmt: r.fmt ? r.fmt.split(',') : [], vis: r.vis === 'f' ? 'f' : r.vis.split(',') });
/* who is in the chat: the one who asked and everyone who accepted (4.147: with an account; a guest of the link is not) */
const members = (s)=>[s.by].concat(Object.keys(s.inv || {}).filter(p=>s.inv[p].st === 'ok' && !s.inv[p].g));
const guestIn = (s)=>Object.values(s.inv || {}).some(e=>e.g && e.st === 'ok');   // a guest joins: the night is on, and its results have a place to go
const closed = (s)=>!!s.off || s.d < dayAt(-OPEN);
const nameIn = (s, p)=>p === s.by ? s.bn || '' : ((s.inv || {})[p] || {}).n || '';
const sesOut = (s, pid)=>{ const m = members(s), inC = (m.length > 1 || guestIn(s)) && m.includes(pid);
  return { id: s.id, by: s.by, bn: s.bn || '', d: s.d, f: s.f, t: s.t, fmt: s.fmt || [], host: s.host || '', hn: !s.host ? '' : s.host === s.by ? s.bn || '' : (s.inv[s.host] || {}).n || '', note: s.note || '', off: s.off ? 1 : 0, mine: s.by === pid, ...(s.web && s.by === pid ? { web: 1 } : {}),
    inv: Object.entries(s.inv || {}).map(([p, e])=>({ pid: p, n: e.n || '', st: e.st || '', msg: e.msg || '', ...(e.g ? { g: 1 } : {}) })),
    ...(inC ? { chat: 1, cn: s.cn || '', mn: s.mn || 0, un: Math.max(0, (s.mn || 0) - ((s.seen || {})[pid] || 0)), shut: closed(s) ? 1 : 0, ...(s.end ? { end: s.end, gone: Date.parse(s.d + 'T12:00:00Z') + (KEEP + 1) * 864e5 } : {}), ...(s.gid ? { gid: s.gid } : {}), ...(s.at && (s.host || s.al) ? { at: s.at } : {}) } : {}) }; };   // 4.171: the address, for the chat's own players only
/* the result of a game, as its player's device sends it: names and numbers only */
function gameOf(g){
  if(!g || typeof g !== 'object') return null;
  const pl = (Array.isArray(g.pl) ? g.pl : []).slice(0, 8).map(x=>({ n: str(x && x.n, 40), d: str(x && x.d, 60), ...(x && x.w ? { w: 1 } : {}), ...(Number.isFinite(+(x && x.l)) ? { l: Math.max(-999, Math.min(9999, Math.round(+x.l))) } : {}) })).filter(x=>x.n);
  if(pl.length < 2) return null;
  return { pl, f: FMT.test(String(g.f || '')) ? String(g.f) : '', min: Math.max(0, Math.min(1440, Math.round(+g.min || 0))), tn: Math.max(0, Math.min(999, Math.round(+g.tn || 0))), id: str(g.id, 40) };
}
async function sesGet(db, id){ if(!SID.test(String(id || ''))) return null; const r = await db.prepare('SELECT doc FROM ag_ses WHERE id = ?').bind(id).first(); try{ return r ? JSON.parse(r.doc) : null; }catch(e){ return null; } }
const sesPut = (db, s)=>db.prepare('UPDATE ag_ses SET doc = ?, u = ? WHERE id = ?').bind(JSON.stringify(s), Date.now(), s.id);
async function sesOf(db, pid){
  const r = await db.prepare('SELECT s.doc FROM ag_in i JOIN ag_ses s ON s.id = i.id WHERE i.pid = ? AND i.d >= ? ORDER BY i.d').bind(pid, dayAt(-KEEP)).all(), out = [];
  for(const x of r.results || []){ try{ out.push(sesOut(JSON.parse(x.doc), pid)); }catch(e){} }
  return out;
}
const mineOf = async (db, pid)=>((await db.prepare('SELECT * FROM ag_slot WHERE pid = ? AND d >= ? ORDER BY d').bind(pid, dayAt(-2)).all()).results || []).map(slotOut);

/* 4.185: address suggestions while someone types the location of a game night.
   The typed text goes from OUR server to Photon, Komoot's open address search
   on OpenStreetMap: Photon sees the text, not who typed it. Nothing is kept. */
const NUM_FIRST = new Set(['US', 'GB', 'CA', 'AU', 'NZ', 'IE', 'FR', 'LU', 'IN', 'ZA', 'SG']);   // "12 Main Street"; elsewhere "Kerkstraat 12"
export function geoLabel(p){
  p = p || {}; const s = (v)=>String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  const cc = s(p.countrycode).toUpperCase(), type = s(p.type), name = s(p.name), hn = s(p.housenumber);
  const street = s(p.street) || (type === 'street' ? name : '');
  const line = street ? (hn ? (NUM_FIRST.has(cc) ? hn + ' ' + street : street + ' ' + hn) : street) : '';
  const town = s(p.city) || s(p.town) || s(p.village) || (['city', 'town', 'village', 'locality', 'district'].includes(type) ? name : '') || s(p.district) || s(p.county);
  const poi = name && name !== street && name !== town && type !== 'street' ? name : '';
  const parts = [poi, line, town].filter(Boolean);
  if(parts.length === 1 && s(p.country)) parts.push(s(p.country));   // a town alone: the country tells two of the same name apart
  return parts.join(', ').slice(0, 160);
}
export async function geoFind(q, nl){
  const u = 'https://photon.komoot.io/api/?limit=8&q=' + encodeURIComponent(q) + (nl ? '&lat=52.2&lon=5.3&zoom=7' : '');   // Dutch: places in the Netherlands first
  let tm = null;
  try{
    const ac = new AbortController(); tm = setTimeout(()=>ac.abort(), 2500);
    const r = await fetch(u, { signal: ac.signal, headers: { 'User-Agent': 'Deckhand game night location search', Accept: 'application/json' }, cf: { cacheTtl: 86400, cacheEverything: true } });
    if(!r || !r.ok) return [];
    const j = await r.json(), out = [];
    for(const f of (j && Array.isArray(j.features) ? j.features : [])){ const t = geoLabel(f && f.properties); if(t && !out.includes(t)) out.push(t); if(out.length >= 5) break; }
    return out;
  }catch(e){ return []; }
  finally{ if(tm) clearTimeout(tm); }
}
/* who: { pid, me }; api: getP, getG, isFriend(pid, profile), push(to, profile, event), limit(key, n) */
export async function agendaOp(db, b, who, api){
  const pid = who.pid, me = who.me, op = b.op, no = (error)=>({ ok: false, error });
  if(!me) return no('profile');
  await agendaTables(db);
  // everyone I may see: my friends, and who shares a playgroup with me
  const circle = async ()=>{
    const mates = new Map();
    for(const gid of (me.groups || []).slice(0, 20)){ const g = await api.getG(gid); if(!g || !(g.members || []).includes(pid)) continue; for(const m of g.members) if(m !== pid) mates.set(m, (mates.get(m) || []).concat(gid)); }
    return { mates, friends: new Set((me.friends || []).filter(x=>x !== pid)) };
  };
  if(op === 'get'){
    const from = real(b.from) ? b.from : dayAt(-1), to = real(b.to) && b.to >= from ? b.to : dayAt(62), c = await circle();
    const ids = [...new Set([...c.friends, ...c.mates.keys()])].slice(0, 500), profs = new Map(), slots = [];
    const rows = ids.length ? (await db.prepare('SELECT * FROM ag_slot WHERE d >= ? AND d <= ? AND pid IN (SELECT value FROM json_each(?)) ORDER BY d, f').bind(from, to, JSON.stringify(ids)).all()).results || [] : [];
    for(const r of rows){
      if(!profs.has(r.pid)) profs.set(r.pid, await api.getP(r.pid));
      const p = profs.get(r.pid); if(!p) continue;
      const g = r.vis === 'f' ? null : r.vis.split(',').filter(x=>(c.mates.get(r.pid) || []).includes(x));
      if(g ? !g.length : !(c.friends.has(r.pid) && api.isFriend(r.pid, p))) continue;   // not meant for me
      slots.push({ pid: r.pid, name: p.name || '', d: r.d, f: r.f, t: r.t, fmt: r.fmt ? r.fmt.split(',') : [], ...(g ? { g } : {}) });
    }
    // 4.147: who came in through my link, and the days they can
    const wl = await db.prepare('SELECT k FROM ag_web WHERE pid = ?').bind(pid).first(), gs = wl ? (await db.prepare('SELECT gk, n FROM ag_guest WHERE own = ? ORDER BY t').bind(pid).all()).results || [] : [];
    if(gs.length){
      const gn = new Map(gs.map(g=>[g.gk, g.n]));
      for(const r of (await db.prepare('SELECT * FROM ag_slot WHERE d >= ? AND d <= ? AND pid IN (SELECT value FROM json_each(?)) ORDER BY d, f').bind(from, to, JSON.stringify([...gn.keys()])).all()).results || [])
        slots.push({ pid: r.pid, name: gn.get(r.pid) || '', d: r.d, f: r.f, t: r.t, fmt: r.fmt ? r.fmt.split(',') : [], w: 1 });
    }
    return { ok: true, now: Date.now(), from, to, slots, mine: await mineOf(db, pid), ses: await sesOf(db, pid), web: wl ? { on: 1, k: wl.k, guests: gs.map(g=>({ pid: g.gk, name: g.n })) } : { on: 0 } };
  }
  if(op === 'set'){
    const days = [...new Set((Array.isArray(b.days) ? b.days : [b.d]).filter(okDay))].slice(0, 62);
    if(!days.length || !TIME.test(b.f) || !TIME.test(b.t) || b.f === b.t) return no('time');
    const vis = Array.isArray(b.vis) ? [...new Set(b.vis.map(String).filter(g=>GID.test(g) && (me.groups || []).includes(g)))].slice(0, 10).join(',') : 'f';
    if(!vis) return no('vis');
    if(!(await api.limit('agset|' + pid, 600))) return no('limit');
    const have = new Set(((await db.prepare('SELECT d FROM ag_slot WHERE pid = ? AND d >= ?').bind(pid, dayAt(-2)).all()).results || []).map(x=>x.d));
    if(have.size + days.filter(d=>!have.has(d)).length > MAX_SLOTS) return no('full');
    const f = fmts(b.fmt).join(','), now = Date.now();
    await db.batch([db.prepare('DELETE FROM ag_slot WHERE pid = ? AND d < ?').bind(pid, dayAt(-2))].concat(days.map(d=>db.prepare('INSERT OR REPLACE INTO ag_slot (pid, d, f, t, fmt, vis, u) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(pid, d, b.f, b.t, f, vis, now))));
    return { ok: true, mine: await mineOf(db, pid) };
  }
  if(op === 'del'){
    const days = [...new Set((Array.isArray(b.days) ? b.days : [b.d]).filter(real))].slice(0, 62);
    if(days.length) await db.prepare('DELETE FROM ag_slot WHERE pid = ? AND d IN (SELECT value FROM json_each(?))').bind(pid, JSON.stringify(days)).run();
    return { ok: true, mine: await mineOf(db, pid) };
  }
  if(op === 'inv'){
    if(!okDay(b.d) || !TIME.test(b.f) || !TIME.test(b.t) || b.f === b.t) return no('time');
    const to = [...new Set((Array.isArray(b.to) ? b.to : []).map(String).filter(x=>(PID.test(x) || WID.test(x)) && x !== pid))].slice(0, MAX_TO);
    const web = b.web ? !!(await db.prepare('SELECT k FROM ag_web WHERE pid = ?').bind(pid).first()) : false;   // 4.147: also for who opens my link
    if(!to.length && !web) return no('to');
    if(!(await api.limit('aginv|' + pid, 40))) return no('limit');
    const c = await circle(), inv = {}, ps = {};
    for(const x of to){
      if(WID.test(x)){ const g = await db.prepare('SELECT n FROM ag_guest WHERE gk = ? AND own = ?').bind(x, pid).first(); if(g) inv[x] = { n: g.n || '', st: '', msg: '', t: 0, g: 1 }; continue; }   // a guest of my own link
      const p = await api.getP(x); if(p && ((c.friends.has(x) && api.isFriend(x, p)) || c.mates.has(x))){ inv[x] = { n: p.name || '', st: '', msg: '', t: 0 }; ps[x] = p; }
    }
    if(!Object.keys(inv).length && !web) return no('to');
    const now = Date.now(), s = { id: hex(10), by: pid, bn: me.name || '', d: b.d, f: b.f, t: b.t, fmt: fmts(b.fmt), host: b.host ? pid : '', note: str(b.note, 300), inv, c: now, nl: b.nl ? 1 : 0, ...(web ? { web: 1 } : {}) }, old = dayAt(-KEEP - 1);
    await db.batch([db.prepare('DELETE FROM ag_msg WHERE id IN (SELECT id FROM ag_ses WHERE d < ?)').bind(old), db.prepare('DELETE FROM ag_ses WHERE d < ?').bind(old), db.prepare('DELETE FROM ag_in WHERE d < ?').bind(old),
      db.prepare('INSERT INTO ag_ses (id, own, d, doc, u) VALUES (?, ?, ?, ?, ?)').bind(s.id, pid, s.d, JSON.stringify(s), now)]
      .concat([pid].concat(Object.keys(inv)).map(x=>db.prepare('INSERT OR IGNORE INTO ag_in (pid, id, d) VALUES (?, ?, ?)').bind(x, s.id, s.d))));
    for(const x of Object.keys(ps)) await api.push(x, ps[x], { k: 'play', xid: s.id, d: s.d, f: s.f, host: s.host ? 1 : 0, x: (b.nl ? 'nodigt je uit om te spelen op ' : 'invites you to play on ') + playDay(s.d, b.nl) + ', ' + s.f });
    return { ok: true, ses: sesOut(s, pid) };
  }
  if(op === 'feed'){   // 4.145: my calendar link; peek only tells whether there is one
    const r = await db.prepare('SELECT tok, sl FROM ag_feed WHERE pid = ?').bind(pid).first();
    if(r){
      const tok = await linkShow(api, r.tok, r.sl);
      if(tok){
        if(!isLinkHash(r.tok)){ const [h, sl] = await linkPut(api, tok); if(sl) await db.prepare('UPDATE ag_feed SET tok = ?, sl = ? WHERE pid = ?').bind(h, sl, pid).run(); }   // 4.175: an older link, sealed now
        if(!b.peek) await db.prepare('UPDATE ag_feed SET nl = ? WHERE pid = ?').bind(b.nl ? 1 : 0, pid).run();
        return { ok: true, on: 1, tok };
      }
      if(b.peek) return { ok: true, on: 1 };
      await db.prepare('DELETE FROM ag_feed WHERE pid = ?').bind(pid).run();   // its seal no longer opens: a new link takes its place
    }
    if(b.peek) return { ok: true, on: 0 };
    if(!(await api.limit('agfeed|' + pid, 12))) return no('limit');
    const tok = hex(16), [h, sl] = await linkPut(api, tok);
    await db.prepare('INSERT INTO ag_feed (tok, pid, nl, t, sl) VALUES (?, ?, ?, ?, ?)').bind(h, pid, b.nl ? 1 : 0, Date.now(), sl).run();
    return { ok: true, on: 1, tok, fresh: 1 };
  }
  if(op === 'feedoff'){ await db.prepare('DELETE FROM ag_feed WHERE pid = ?').bind(pid).run(); return { ok: true, on: 0 }; }
  if(op === 'web'){   // 4.147: my link for who has no Deckhand; peek only tells whether there is one
    const r = await db.prepare('SELECT k, sl FROM ag_web WHERE pid = ?').bind(pid).first();
    if(r){
      const k = await linkShow(api, r.k, r.sl);
      if(k){
        if(!isLinkHash(r.k)){ const [h, sl] = await linkPut(api, k); if(sl) await db.prepare('UPDATE ag_web SET k = ?, sl = ? WHERE pid = ?').bind(h, sl, pid).run(); }   // 4.175
        return { ok: true, on: 1, k };
      }
      if(b.peek) return { ok: true, on: 1 };
      await webGone(db, pid);   // its seal no longer opens: the link and its guests go, a new one takes its place
    }
    if(b.peek) return { ok: true, on: 0 };
    if(!(await api.limit('agweb|' + pid, 12))) return no('limit');
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789', k = Array.from(crypto.getRandomValues(new Uint8Array(22)), x=>A[x % A.length]).join(''), [h, sl] = await linkPut(api, k);
    await db.prepare('INSERT INTO ag_web (k, pid, t, sl) VALUES (?, ?, ?, ?)').bind(h, pid, Date.now(), sl).run();
    return { ok: true, on: 1, k, fresh: 1 };
  }
  if(op === 'weboff'){ await webGone(db, pid); return { ok: true, on: 0 }; }   // the link stops, and its guests go with it
  if(op === 'gdel'){   // one guest goes
    if(!WID.test(String(b.gk || ''))) return no('gone');
    const g = await db.prepare('SELECT gk FROM ag_guest WHERE gk = ? AND own = ?').bind(b.gk, pid).first();
    if(g) await guestGone(db, [g.gk]);
    return { ok: true };
  }
  if(op === 'geo'){   // 4.185: places that fit what is typed so far
    const qy = str(b.q, 80).replace(/[\u0000-\u001f<>]/g, '');
    if(qy.length < 3) return { ok: true, l: [] };
    if(!(await api.limit('aggeo|' + pid, 800))) return no('limit');
    return { ok: true, l: await geoFind(qy, !!b.nl) };
  }
  const s = await sesGet(db, b.id);
  if(!s || (s.by !== pid && !(s.inv || {})[pid])) return no('gone');
  if(op === 'ses') return { ok: true, ses: sesOut(s, pid) };
  if(op === 'ans'){
    const e = s.inv[pid]; if(!e) return no('own');
    if(s.off) return no('off');
    if(!(await api.limit('agans|' + pid, 200))) return no('limit');
    const st = b.ok ? 'ok' : 'no', msg = str(b.msg, 300), was = [e.st, e.msg, s.host === pid].join('|');
    e.st = st; e.msg = msg; e.t = Date.now(); if(me.name) e.n = me.name;
    const h0 = s.host || '';
    if(st === 'ok' && b.host && !s.host) s.host = pid; else if(s.host === pid && (st === 'no' || b.host === false)) s.host = '';
    if((s.host || '') !== h0 && !s.al) s.at = '';   // 4.171: another place: the old address goes (4.185: not a location given on its own)
    await sesPut(db, s).run();
    if(was !== [e.st, e.msg, s.host === pid].join('|')){
      const p = await api.getP(s.by), day = playDay(s.d, b.nl);
      if(p) await api.push(s.by, p, { k: 'playans', xid: s.id, d: s.d, st, m: msg, host: s.host === pid ? 1 : 0, x: (b.nl ? (st === 'ok' ? 'doet mee op ' : 'kan niet op ') : (st === 'ok' ? 'joins on ' : 'cannot make it on ')) + day + (msg ? ': ' + msg : '') });
    }
    return { ok: true, ses: sesOut(s, pid) };
  }
  if(op === 'more'){   // 4.170: one more player for a night that stands; who asked, or who joins, may ask a friend along
    if(s.by !== pid && (s.inv[pid] || {}).st !== 'ok') return no('own');
    if(closed(s)) return no('off');
    const x = String(b.to || ''); if(!PID.test(x) || x === pid || x === s.by) return no('to');
    if(s.inv[x]) return { ok: true, ses: sesOut(s, pid) };
    if(Object.keys(s.inv).length >= MAX_TO) return no('full');
    if(!(await api.limit('aginv|' + pid, 40))) return no('limit');
    const c = await circle(), p = await api.getP(x);
    if(!p || !((c.friends.has(x) && api.isFriend(x, p)) || c.mates.has(x))) return no('to');
    s.inv[x] = { n: p.name || '', st: '', msg: '', t: 0 };
    await db.batch([sesPut(db, s), db.prepare('INSERT OR IGNORE INTO ag_in (pid, id, d) VALUES (?, ?, ?)').bind(x, s.id, s.d)]);
    await api.push(x, p, { k: 'play', xid: s.id, d: s.d, f: s.f, host: s.host ? 1 : 0, x: (b.nl ? 'nodigt je uit om te spelen op ' : 'invites you to play on ') + playDay(s.d, b.nl) + ', ' + s.f });
    return { ok: true, ses: sesOut(s, pid) };
  }
  if(op === 'sweb'){   // 4.147: my own game night, open to who has my link or not
    if(s.by !== pid) return no('own');
    const on = b.on ? !!(await db.prepare('SELECT k FROM ag_web WHERE pid = ?').bind(pid).first()) : false;
    if(b.on && !on) return no('web');
    if(!!s.web !== on){ if(on) s.web = 1; else delete s.web; await sesPut(db, s).run(); }
    return { ok: true, ses: sesOut(s, pid) };
  }
  if(op === 'off'){   // the one who asked calls it off
    if(s.by !== pid) return no('own');
    if(!s.off){
      s.off = Date.now(); await sesPut(db, s).run();
      for(const [x, e] of Object.entries(s.inv)){ if(e.st === 'no' || e.g) continue; const p = await api.getP(x); if(p) await api.push(x, p, { k: 'playoff', xid: s.id, d: s.d, x: (b.nl ? 'zegt de afspraak af van ' : 'calls off the game of ') + playDay(s.d, b.nl) }); }
    }
    return { ok: true, ses: sesOut(s, pid) };
  }
  if(op === 'gone'){   // 4.185: out of my list. A night still to come: the one who asked calls it off, another player no longer joins
    if(!(await api.limit('aggone|' + pid, 200))) return no('limit');
    if(!closed(s)){
      if(s.by === pid){
        s.off = Date.now(); await sesPut(db, s).run();
        for(const [x, e] of Object.entries(s.inv)){ if(e.st === 'no' || e.g) continue; const p = await api.getP(x); if(p) await api.push(x, p, { k: 'playoff', xid: s.id, d: s.d, x: (b.nl ? 'zegt de afspraak af van ' : 'calls off the game of ') + playDay(s.d, b.nl) }); }
      } else {
        const e = s.inv[pid];
        if(e && e.st !== 'no'){
          const was = e.st; e.st = 'no'; e.msg = ''; e.t = Date.now(); if(me.name) e.n = me.name;
          if(s.host === pid){ s.host = ''; if(!s.al) s.at = ''; }
          await sesPut(db, s).run();
          if(was === 'ok'){ const p = await api.getP(s.by); if(p) await api.push(s.by, p, { k: 'playans', xid: s.id, d: s.d, st: 'no', m: '', host: 0, x: (b.nl ? 'kan niet op ' : 'cannot make it on ') + playDay(s.d, b.nl) }); }
        }
      }
    }
    await db.prepare('DELETE FROM ag_in WHERE pid = ? AND id = ?').bind(pid, s.id).run();
    return { ok: true, gone: 1 };
  }
  /* ---- 4.143: the chat of a game night ---- */
  const mem = members(s), inChat = (mem.length > 1 || guestIn(s)) && mem.includes(pid);
  if(op === 'chat' || op === 'say' || op === 'cname' || op === 'togroup' || op === 'place'){ if(!inChat) return no('chat'); }
  if(op === 'chat'){   // the messages after `since`; what I have now read
    const since = Math.max(0, Math.floor(+b.since || 0));
    const r = await db.prepare('SELECT n, pid, t, k, x FROM ag_msg WHERE id = ? AND n > ? ORDER BY n DESC LIMIT ?').bind(s.id, since, MAX_MSG).all();
    const msgs = (r.results || []).reverse().map(m=>{ let g = null; if(m.k === 'g'){ try{ g = JSON.parse(m.x); }catch(e){} } return { n: m.n, pid: m.pid, name: nameIn(s, m.pid), t: m.t, k: m.k, ...(g ? { g } : { x: m.x }) }; });
    s.seen = s.seen || {};
    if((s.seen[pid] || 0) < (s.mn || 0)){ s.seen[pid] = s.mn || 0; await sesPut(db, s).run(); }
    return { ok: true, msgs, ses: sesOut(s, pid) };
  }
  if(op === 'say'){
    if(closed(s)) return no('shut');
    const g = b.g ? gameOf(b.g) : null, x = g ? JSON.stringify(g) : String(b.x == null ? '' : b.x).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, 600);
    if(!x || (b.g && !g)) return no('text');
    if(g && g.id){   // 4.144: the same game again (sent twice, or ended again after playing on) takes its old place
      const old = await db.prepare("SELECT n, x FROM ag_msg WHERE id = ? AND k = 'g' AND pid = ?").bind(s.id, pid).all();
      const hit = (old.results || []).find(r=>{ try{ return JSON.parse(r.x).id === g.id; }catch(e){ return false; } });
      if(hit){ if(hit.x !== x) await db.prepare('UPDATE ag_msg SET x = ? WHERE id = ? AND n = ?').bind(x, s.id, hit.n).run(); return { ok: true, n: hit.n, was: 1, ses: sesOut(s, pid) }; }
    }
    if((s.mn || 0) >= MAX_MSG) return no('full');
    if(!(await api.limit('agsay|' + pid, 400))) return no('limit');
    const now = Date.now();
    await db.prepare('INSERT INTO ag_msg (id, n, pid, t, k, x) SELECT ?, COALESCE(MAX(n), 0) + 1, ?, ?, ?, ? FROM ag_msg WHERE id = ?').bind(s.id, pid, now, g ? 'g' : 'm', x, s.id).run();
    const top = await db.prepare('SELECT MAX(n) AS n FROM ag_msg WHERE id = ?').bind(s.id).first(), n = (top && top.n) || 1;
    const cur = (await sesGet(db, s.id)) || s; cur.seen = cur.seen || {};
    const quiet = mem.filter(p=>p !== pid && (cur.seen[p] || 0) >= (cur.mn || 0));   // had read everything: they hear of the first new one, not of each
    cur.mn = n; cur.seen[pid] = n; if(me.name){ if(cur.by === pid) cur.bn = me.name; else if(cur.inv[pid]) cur.inv[pid].n = me.name; }
    await sesPut(db, cur).run();
    const text = g ? (b.nl ? 'Uitslag: ' : 'Result: ') + ((g.pl.find(p=>p.w) || g.pl[0]).n) + (b.nl ? ' wint' : ' wins') : x.slice(0, 120);
    for(const p of quiet){ const pr = await api.getP(p); if(pr) await api.push(p, pr, { k: 'playmsg', xid: s.id, d: s.d, cn: cur.cn || '', x: text }); }
    return { ok: true, n, ses: sesOut(cur, pid) };
  }
  if(op === 'cname'){   // every member may name the chat
    const cn = str(b.name, 40); if(s.cn !== cn){ s.cn = cn; await sesPut(db, s).run(); }
    return { ok: true, ses: sesOut(s, pid) };
  }
  if(op === 'place'){   // 4.171: every member may say the night is at their place, with the address; only the chat's players read it
    if(closed(s)) return no('shut');
    if(!(await api.limit('agplace|' + pid, 60))) return no('limit');
    if(b.loc){   // 4.185: the location on its own: where it is, whoever's place that is (empty = no location)
      s.at = str(b.at, 160).replace(/[\u0000-\u001f<>]/g, '');
      if(b.mine === true){ s.host = pid; if(me.name){ if(s.by === pid) s.bn = me.name; else if(s.inv[pid]) s.inv[pid].n = me.name; } }
      else if(b.mine === false && s.host === pid) s.host = '';
      if(s.at && s.host !== pid) s.al = 1; else delete s.al;   // an address of my own place goes when I no longer host; another stands on its own
      await sesPut(db, s).run();
      return { ok: true, ses: sesOut(s, pid) };
    }
    if(b.mine === false){ if(s.host === pid){ s.host = ''; s.at = ''; delete s.al; await sesPut(db, s).run(); } return { ok: true, ses: sesOut(s, pid) }; }
    s.host = pid; s.at = str(b.at, 160).replace(/[\u0000-\u001f<>]/g, ''); delete s.al;
    if(me.name){ if(s.by === pid) s.bn = me.name; else if(s.inv[pid]) s.inv[pid].n = me.name; }
    await sesPut(db, s).run();
    return { ok: true, ses: sesOut(s, pid) };
  }
  if(op === 'togroup'){   // the chat's players become a playgroup; the others are asked to join
    if(s.gid && await api.getG(s.gid)) return { ok: true, gid: s.gid, was: 1, ses: sesOut(s, pid) };
    if(!api.mkGroup) return no('op');
    const r = await api.mkGroup(str(b.name, 40) || s.cn || playDay(s.d, b.nl), mem.filter(p=>p !== pid));
    if(!r || !r.gid) return no((r && r.error) || 'group');
    s.gid = r.gid; await sesPut(db, s).run();
    return { ok: true, gid: r.gid, ses: sesOut(s, pid) };
  }
  return no('op');
}
/* once a day, from the server's clock: days that have passed go; a chat that
   is a week past its play date closes and its members are told once; a few
   days later the game night, its answers and its chat are erased for good.
   tell(to, from, event) puts the notice in a player's box. */
export async function agendaSweep(db, tell, api){
  await agendaTables(db); const old = dayAt(-KEEP);
  try{ await linkSealAll(db, api); }catch(e){}   // 4.175
  const due = (await db.prepare('SELECT doc FROM ag_ses WHERE d < ? AND d >= ? LIMIT 200').bind(dayAt(-OPEN), old).all()).results || [];
  for(const r of due){
    let s; try{ s = JSON.parse(r.doc); }catch(e){ continue; }
    if(s.end) continue;
    s.end = Date.now(); await sesPut(db, s).run();
    const m = members(s); if(m.length < 2 || !s.mn || !tell) continue;
    for(const p of m){ const from = s.by === p ? m.find(x=>x !== p) : s.by; await tell(p, { from, name: nameIn(s, from), k: 'playend', xid: s.id, d: s.d, cn: s.cn || '', x: (s.nl ? 'De chat van ' : 'The chat of ') + (s.cn || playDay(s.d, s.nl)) + (s.nl ? ' sluit. Wil je hem bewaren?' : ' is closing. Keep a copy?') }).catch(()=>{}); }
  }
  await db.batch([db.prepare('DELETE FROM ag_slot WHERE d < ?').bind(dayAt(-2)), db.prepare('DELETE FROM ag_msg WHERE id IN (SELECT id FROM ag_ses WHERE d < ?)').bind(old), db.prepare('DELETE FROM ag_ses WHERE d < ?').bind(old), db.prepare('DELETE FROM ag_in WHERE d < ?').bind(old)]);
  const stale = ((await db.prepare('SELECT gk FROM ag_guest WHERE u < ? LIMIT 200').bind(Date.now() - GUEST_KEEP * 864e5).all()).results || []).map(x=>x.gk);   // 4.147: a guest who has not come back for months
  if(stale.length) await guestGone(db, stale);
}
/* 4.175: links made before secrets were sealed: hashed (guests) or hashed and sealed (calendar and guest links), a few hundred a night */
export async function linkSealAll(db, api){
  await agendaTables(db); let n = 0;
  for(const r of (await db.prepare('SELECT tok FROM ag_guest WHERE length(tok) = 32 LIMIT 300').all()).results || []){ await db.prepare('UPDATE ag_guest SET tok = ? WHERE tok = ?').bind(await linkHash(r.tok), r.tok).run(); n++; }
  if(!api || !api.seal) return n;
  for(const r of (await db.prepare('SELECT tok FROM ag_feed WHERE length(tok) = 32 LIMIT 300').all()).results || []){ const [h, sl] = await linkPut(api, r.tok); if(!sl) return n; await db.prepare('UPDATE ag_feed SET tok = ?, sl = ? WHERE tok = ?').bind(h, sl, r.tok).run(); n++; }
  for(const r of (await db.prepare('SELECT k FROM ag_web WHERE length(k) = 22 LIMIT 300').all()).results || []){ const [h, sl] = await linkPut(api, r.k); if(!sl) return n; await db.prepare('UPDATE ag_web SET k = ?, sl = ? WHERE k = ?').bind(h, sl, r.k).run(); n++; }
  return n;
}
/* ---------- 4.147: the link for who has no Deckhand ---------- */
/* guests go: their days, their place in game nights that are still to come, their record */
async function guestGone(db, gks){
  const l = [], today = dayAt(-1);
  for(const gk of gks.slice(0, 200)){
    for(const x of (await db.prepare('SELECT id FROM ag_in WHERE pid = ?').bind(gk).all()).results || []){
      const s = await sesGet(db, x.id); if(!s || !s.inv || !s.inv[gk] || s.d < today) continue;   // what was played stays as it was
      delete s.inv[gk]; l.push(sesPut(db, s));
    }
    l.push(db.prepare('DELETE FROM ag_slot WHERE pid = ?').bind(gk), db.prepare('DELETE FROM ag_in WHERE pid = ?').bind(gk), db.prepare('DELETE FROM ag_guest WHERE gk = ?').bind(gk));
  }
  for(let i = 0; i < l.length; i += 40) await db.batch(l.slice(i, i + 40));
}
/* a player's link stops: the key, the guests, and no game night is open to it any more */
async function webGone(db, pid){
  const gs = ((await db.prepare('SELECT gk FROM ag_guest WHERE own = ?').bind(pid).all()).results || []).map(x=>x.gk);
  if(gs.length) await guestGone(db, gs);
  const l = [db.prepare('DELETE FROM ag_web WHERE pid = ?').bind(pid), db.prepare('DELETE FROM ag_guest WHERE own = ?').bind(pid)];
  for(const x of (await db.prepare('SELECT doc FROM ag_ses WHERE own = ? AND d >= ?').bind(pid, dayAt(-KEEP)).all()).results || []){ let s; try{ s = JSON.parse(x.doc); }catch(e){ continue; } if(s.web){ delete s.web; l.push(sesPut(db, s)); } }
  await db.batch(l);
}
/* what the page asks: { key, tok?, op }. api: getP(pid), limit(key, n), tell(to, profile, event).
   Without a name there is only reading; a name makes a guest, whose browser keeps the secret. */
export async function agendaWeb(db, b, api){
  const no = (error)=>({ ok: false, error });
  if(!b || !WKEY.test(String(b.key || ''))) return no('gone');
  await agendaTables(db);
  const w = await db.prepare('SELECT pid FROM ag_web WHERE k IN (?, ?)').bind(await linkHash(b.key), b.key).first(); if(!w) return no('gone');   // 4.175: stored as a hash
  const own = w.pid, o = await api.getP(own), op = b.op; if(!o) return no('gone');
  let g = WTOK.test(String(b.tok || '')) ? await db.prepare('SELECT tok, gk, n, u FROM ag_guest WHERE tok IN (?, ?) AND own = ?').bind(await linkHash(b.tok), b.tok, own).first() : null;
  if(g && !isLinkHash(g.tok)){ const h = await linkHash(g.tok); await db.prepare('UPDATE ag_guest SET tok = ? WHERE tok = ?').bind(h, g.tok).run(); g.tok = h; }   // 4.175: a guest's secret is kept as a hash only
  const view = async (extra)=>{
    const from = dayAt(-1), days = ((await db.prepare("SELECT d, f, t, fmt FROM ag_slot WHERE pid = ? AND vis = 'f' AND d >= ? AND d <= ? ORDER BY d").bind(own, from, dayAt(GUEST_DAYS)).all()).results || []).map(r=>({ d: r.d, f: r.f, t: r.t, fmt: r.fmt ? r.fmt.split(',') : [] }));
    const mine = g ? ((await db.prepare('SELECT d, f, t FROM ag_slot WHERE pid = ? AND d >= ? ORDER BY d').bind(g.gk, from).all()).results || []).map(r=>({ d: r.d, f: r.f, t: r.t })) : [], ses = [];
    for(const x of (await db.prepare('SELECT doc FROM ag_ses WHERE own = ? AND d >= ? ORDER BY d LIMIT 80').bind(own, dayAt(-KEEP)).all()).results || []){
      let s; try{ s = JSON.parse(x.doc); }catch(e){ continue; }
      const e = g ? (s.inv || {})[g.gk] : null; if(!(e || (s.web && !s.off && s.d >= from))) continue;   // not meant for this guest, or over before they answered
      const yes = Object.keys(s.inv || {}).filter(p=>s.inv[p].st === 'ok' && !(g && p === g.gk)), res = [];
      if(e && e.st === 'ok' && s.mn) for(const m of (await db.prepare("SELECT x FROM ag_msg WHERE id = ? AND k = 'g' ORDER BY n LIMIT 40").bind(s.id).all()).results || []){ try{ const r = JSON.parse(m.x); res.push({ pl: (r.pl || []).map(p=>({ n: p.n, ...(p.d ? { d: p.d } : {}), ...(p.w ? { w: 1 } : {}), ...(p.l != null ? { l: p.l } : {}) })), f: r.f || '', min: r.min || 0 }); }catch(er){} }
      ses.push({ id: s.id, d: s.d, f: s.f, t: s.t, fmt: s.fmt || [], host: s.host ? (s.host === own ? o.name || s.bn || '' : nameIn(s, s.host)) : '', note: s.note || '', cn: s.cn || '', off: s.off ? 1 : 0, st: e ? e.st || '' : '', msg: e ? e.msg || '' : '', yes: [s.bn || o.name || ''].concat(yes.map(p=>s.inv[p].n)).filter(Boolean), ...(res.length ? { res } : {}) });
    }
    return { ok: true, by: o.name || '', pid: own, me: g ? { n: g.n } : null, days, mine, ses, ...(extra || {}) };
  };
  if(op === 'get'){ if(g && Date.now() - (g.u || 0) > 864e5) await db.prepare('UPDATE ag_guest SET u = ? WHERE tok = ?').bind(Date.now(), g.tok).run(); return view(); }
  if(op === 'hello'){   // a name: a new guest, or the same one under another name
    const n = str(b.n, 30).replace(/[<>]/g, ''); if(!n) return no('name');
    if(g){ if(g.n !== n){ await db.prepare('UPDATE ag_guest SET n = ?, u = ? WHERE tok = ?').bind(n, Date.now(), g.tok).run(); g.n = n; } return view(); }
    if(!(await api.limit('agwh|' + own, 60))) return no('limit');
    const c = await db.prepare('SELECT COUNT(*) AS c FROM ag_guest WHERE own = ?').bind(own).first(); if(c && c.c >= MAX_GUESTS) return no('full');
    const tok = hex(16), th = await linkHash(tok), gk = 'w' + hex(8).slice(1), now = Date.now();
    await db.prepare('INSERT INTO ag_guest (tok, gk, own, n, t, u) VALUES (?, ?, ?, ?, ?, ?)').bind(th, gk, own, n, now, now).run();
    g = { tok: th, gk, n, u: now };
    return view({ tok });
  }
  if(!g) return no('who');
  if(op === 'set'){   // the days I can, with one pair of hours
    const days = [...new Set((Array.isArray(b.days) ? b.days : [b.d]).filter(d=>okDay(d) && d <= dayAt(GUEST_DAYS + 30)))].slice(0, 31);
    if(!days.length || !TIME.test(b.f) || !TIME.test(b.t) || b.f === b.t) return no('time');
    if(!(await api.limit('agws|' + g.gk, 300))) return no('limit');
    const have = new Set(((await db.prepare('SELECT d FROM ag_slot WHERE pid = ? AND d >= ?').bind(g.gk, dayAt(-2)).all()).results || []).map(x=>x.d));
    if(have.size + days.filter(d=>!have.has(d)).length > GUEST_DAYS) return no('full');
    const now = Date.now();
    await db.batch(days.map(d=>db.prepare("INSERT OR REPLACE INTO ag_slot (pid, d, f, t, fmt, vis, u) VALUES (?, ?, ?, ?, '', 'w', ?)").bind(g.gk, d, b.f, b.t, now)));
    return view();
  }
  if(op === 'del'){
    const days = [...new Set((Array.isArray(b.days) ? b.days : [b.d]).filter(real))].slice(0, 62);
    if(days.length) await db.prepare('DELETE FROM ag_slot WHERE pid = ? AND d IN (SELECT value FROM json_each(?))').bind(g.gk, JSON.stringify(days)).run();
    return view();
  }
  if(op === 'ans'){   // I join, or I cannot: the one who asked hears it
    const s = await sesGet(db, b.id);
    if(!s || s.by !== own || !((s.inv || {})[g.gk] || s.web)) return no('gone');
    if(s.off) return no('off');
    if(s.d < dayAt(-1)) return no('past');
    if(!(await api.limit('agwa|' + g.gk, 120))) return no('limit');
    s.inv = s.inv || {};
    if(!s.inv[g.gk]){ if(Object.keys(s.inv).length >= MAX_TO + 16) return no('full'); s.inv[g.gk] = { n: g.n, st: '', msg: '', t: 0, g: 1 }; }
    const e = s.inv[g.gk], st = b.ok ? 'ok' : 'no', msg = str(b.msg, 300), was = e.st + '|' + e.msg;
    e.st = st; e.msg = msg; e.t = Date.now(); e.n = g.n;
    await db.batch([sesPut(db, s), db.prepare('INSERT OR IGNORE INTO ag_in (pid, id, d) VALUES (?, ?, ?)').bind(g.gk, s.id, s.d)]);
    if(was !== e.st + '|' + e.msg && api.tell){ const nl = !!s.nl, day = playDay(s.d, nl);
      await api.tell(own, o, { k: 'playans', from: g.gk, name: g.n, w: 1, xid: s.id, d: s.d, st, m: msg, x: (nl ? (st === 'ok' ? 'doet mee op ' : 'kan niet op ') : (st === 'ok' ? 'joins on ' : 'cannot make it on ')) + day + (msg ? ': ' + msg : '') }).catch(()=>{}); }
    return view();
  }
  if(op === 'bye'){ await guestGone(db, [g.gk]); return { ok: true, bye: 1 }; }   // everything of this guest goes
  return no('op');
}
/* an account goes: its days, its own invitations, and its name in those of others */
/* 4.145: the game nights of one player as a calendar (iCalendar), for the
   address in their calendar app. Times are the table's own clock, so they are
   written without a time zone: 20:00 is 20:00 wherever the calendar is read. */
const FLAB = { commander: 'Commander', admiral: 'Admiral', paupercommander: 'Pauper Commander', predh: 'PreDH', duel: 'Duel Commander', standard: 'Standard', pauper: 'Pauper', modern: 'Modern', legacy: 'Legacy', vintage: 'Vintage', premodern: 'Premodern' };
const icsText = (v)=>String(v == null ? '' : v).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([;,])/g, '\\$1').replace(/[\u0000-\u001f\u007f]/g, '');
function icsFold(line){   // lines of at most 75 bytes, the rest on lines that begin with a space
  const enc = new TextEncoder(); let out = '', cur = '', n = 0;
  for(const ch of line){ const k = enc.encode(ch).length; if(n + k > 73){ out += cur + '\r\n '; cur = ''; n = 1; } cur += ch; n += k; }
  return out + cur;
}
const icsAt = (d, hm, plus)=>{ const x = new Date(d + 'T00:00:00Z'); if(plus) x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10).replace(/-/g, '') + 'T' + hm.replace(':', '') + '00'; };
const icsUtc = (t)=>new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
export async function agendaFeed(db, tok){
  if(!/^[0-9a-f]{32}$/.test(String(tok || ''))) return null;
  await agendaTables(db);
  const f = await db.prepare('SELECT pid, nl FROM ag_feed WHERE tok IN (?, ?)').bind(await linkHash(tok), tok).first(); if(!f) return null;   // 4.175: stored as a hash
  const pid = f.pid, nl = !!f.nl, T = (a, b)=>nl ? a : b;
  const r = await db.prepare('SELECT s.doc, s.u FROM ag_in i JOIN ag_ses s ON s.id = i.id WHERE i.pid = ? AND i.d >= ? ORDER BY i.d').bind(pid, dayAt(-KEEP)).all();
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Deckhand//Play calendar//' + T('NL', 'EN'), 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:Deckhand', 'NAME:Deckhand', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for(const x of r.results || []){
    let s; try{ s = JSON.parse(x.doc); }catch(e){ continue; }
    const yes = Object.keys(s.inv || {}).filter(p=>s.inv[p].st === 'ok');
    if(s.off || !(s.by === pid ? yes.length > 0 : yes.includes(pid)) || !real(s.d) || !TIME.test(s.f) || !TIME.test(s.t)) continue;   // only what is agreed on
    const names = [s.bn].concat(yes.map(p=>s.inv[p].n)).filter(Boolean), fm = (s.fmt || []).map(k=>FLAB[k] || k.charAt(0).toUpperCase() + k.slice(1)).join(', ');
    const where = !s.host ? '' : s.host === pid ? T('Bij mij', 'At mine') : T('Bij ', 'At ') + nameIn(s, s.host);
    const title = 'Magic' + (where ? ' ' + where.charAt(0).toLowerCase() + where.slice(1) : '') + (s.cn ? ': ' + s.cn : fm ? ' \u00b7 ' + fm : '');   // 4.167: the name says at whose place
    const about = (names.length ? T('Met ', 'With ') + names.join(', ') : '') + (s.note ? '\n' + s.note : '');
    L.push('BEGIN:VEVENT', 'UID:' + s.id + '@deckhand', 'DTSTAMP:' + icsUtc(x.u || Date.now()), 'LAST-MODIFIED:' + icsUtc(x.u || Date.now()),
      'DTSTART:' + icsAt(s.d, s.f), 'DTEND:' + icsAt(s.d, s.t, s.t <= s.f), 'SUMMARY:' + icsText(title));
    if(where || (s.at && s.al)) L.push('LOCATION:' + icsText((s.at && (s.host || s.al) ? s.at : '') || where));   // 4.171: the address, when one was given
    if(about) L.push('DESCRIPTION:' + icsText(about));
    L.push('STATUS:CONFIRMED', 'TRANSP:OPAQUE', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsText(title), 'TRIGGER:-PT1H', 'END:VALARM', 'END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(icsFold).join('\r\n') + '\r\n';
}
export async function agendaForget(db, pid){
  await agendaTables(db);
  const mine = (await db.prepare('SELECT id FROM ag_ses WHERE own = ?').bind(pid).all()).results || [], l = [db.prepare('DELETE FROM ag_slot WHERE pid = ?').bind(pid)];
  for(const x of mine) l.push(db.prepare('DELETE FROM ag_in WHERE id = ?').bind(x.id), db.prepare('DELETE FROM ag_msg WHERE id = ?').bind(x.id), db.prepare('DELETE FROM ag_ses WHERE id = ?').bind(x.id));
  for(const x of (await db.prepare('SELECT id FROM ag_in WHERE pid = ?').bind(pid).all()).results || []){
    const s = await sesGet(db, x.id); if(!s || s.by === pid || !s.inv[pid]) continue;
    delete s.inv[pid]; if(s.host === pid){ s.host = ''; if(!s.al) s.at = ''; } if(s.seen) delete s.seen[pid]; l.push(sesPut(db, s));
  }
  l.push(db.prepare('DELETE FROM ag_in WHERE pid = ?').bind(pid), db.prepare('DELETE FROM ag_msg WHERE pid = ?').bind(pid));   // what they wrote in a chat goes too
  l.push(db.prepare('DELETE FROM ag_feed WHERE pid = ?').bind(pid));   // 4.145: and their calendar link stops
  await db.batch(l);
  await webGone(db, pid);   // 4.147: and the link for who has no Deckhand, with its guests
}
/* a profile from before the account moves into it */
export async function agendaMove(db, from, to){
  await agendaTables(db);
  const l = [db.prepare('UPDATE OR IGNORE ag_slot SET pid = ? WHERE pid = ?').bind(to, from), db.prepare('UPDATE ag_feed SET pid = ? WHERE pid = ?').bind(to, from), db.prepare('UPDATE ag_web SET pid = ? WHERE pid = ?').bind(to, from), db.prepare('UPDATE ag_guest SET own = ? WHERE own = ?').bind(to, from)];
  for(const x of (await db.prepare('SELECT id FROM ag_in WHERE pid = ?').bind(from).all()).results || []){
    const s = await sesGet(db, x.id); if(!s) continue;
    if(s.by === from) s.by = to; if(s.host === from) s.host = to;
    if(s.inv[from]){ if(!s.inv[to] && s.by !== to) s.inv[to] = s.inv[from]; delete s.inv[from]; }
    if(s.seen && s.seen[from] != null){ s.seen[to] = Math.max(s.seen[to] || 0, s.seen[from]); delete s.seen[from]; }
    l.push(sesPut(db, s), db.prepare('UPDATE ag_ses SET own = ? WHERE id = ? AND own = ?').bind(to, s.id, from));
  }
  l.push(db.prepare('UPDATE OR IGNORE ag_in SET pid = ? WHERE pid = ?').bind(to, from), db.prepare('UPDATE ag_msg SET pid = ? WHERE pid = ?').bind(to, from));
  await db.batch(l);
}
