/* Deckhand 4.141: the play calendar ("Speelagenda"), step 1.
   Who can play Magic when, and an invitation to play on a day.

   D1:
     ag_slot (pid, d)   one line per player per day: from, to, formats, and who
                        may see it: 'f' = my friends, else the ids of playgroups
     ag_ses  (id)       an invitation: the day, the time, who hosts, who was
                        asked and what they answered (doc = JSON)
     ag_in   (pid, id)  which invitations a player is in, by day

   Days are the player's own calendar days (YYYY-MM-DD) and times their own
   clock (HH:MM): players who meet at a table share a clock.
   Read through /api/profile { action: 'cal', op }. */
const DAY = /^\d{4}-\d\d-\d\d$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/, FMT = /^[a-z0-9]{1,20}$/, GID = /^[A-Z0-9]{10}$/, PID = /^[0-9a-f]{16}$/, SID = /^[0-9a-f]{20}$/;
const MAX_SLOTS = 200, MAX_TO = 24, KEEP = 8;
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
    db.prepare('CREATE TABLE IF NOT EXISTS ag_in (pid TEXT NOT NULL, id TEXT NOT NULL, d TEXT NOT NULL, PRIMARY KEY (pid, id))')
  ]).catch(e=>{ made = null; throw e; }));
}
const slotOut = (r)=>({ d: r.d, f: r.f, t: r.t, fmt: r.fmt ? r.fmt.split(',') : [], vis: r.vis === 'f' ? 'f' : r.vis.split(',') });
const sesOut = (s, pid)=>({ id: s.id, by: s.by, bn: s.bn || '', d: s.d, f: s.f, t: s.t, fmt: s.fmt || [], host: s.host || '', hn: !s.host ? '' : s.host === s.by ? s.bn || '' : (s.inv[s.host] || {}).n || '', note: s.note || '', off: s.off ? 1 : 0, mine: s.by === pid,
  inv: Object.entries(s.inv || {}).map(([p, e])=>({ pid: p, n: e.n || '', st: e.st || '', msg: e.msg || '' })) });
async function sesGet(db, id){ if(!SID.test(String(id || ''))) return null; const r = await db.prepare('SELECT doc FROM ag_ses WHERE id = ?').bind(id).first(); try{ return r ? JSON.parse(r.doc) : null; }catch(e){ return null; } }
const sesPut = (db, s)=>db.prepare('UPDATE ag_ses SET doc = ?, u = ? WHERE id = ?').bind(JSON.stringify(s), Date.now(), s.id);
async function sesOf(db, pid){
  const r = await db.prepare('SELECT s.doc FROM ag_in i JOIN ag_ses s ON s.id = i.id WHERE i.pid = ? AND i.d >= ? ORDER BY i.d').bind(pid, dayAt(-KEEP)).all(), out = [];
  for(const x of r.results || []){ try{ out.push(sesOut(JSON.parse(x.doc), pid)); }catch(e){} }
  return out;
}
const mineOf = async (db, pid)=>((await db.prepare('SELECT * FROM ag_slot WHERE pid = ? AND d >= ? ORDER BY d').bind(pid, dayAt(-2)).all()).results || []).map(slotOut);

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
    return { ok: true, now: Date.now(), from, to, slots, mine: await mineOf(db, pid), ses: await sesOf(db, pid) };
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
    const to = [...new Set((Array.isArray(b.to) ? b.to : []).map(String).filter(x=>PID.test(x) && x !== pid))].slice(0, MAX_TO);
    if(!to.length) return no('to');
    if(!(await api.limit('aginv|' + pid, 40))) return no('limit');
    const c = await circle(), inv = {}, ps = {};
    for(const x of to){ const p = await api.getP(x); if(p && ((c.friends.has(x) && api.isFriend(x, p)) || c.mates.has(x))){ inv[x] = { n: p.name || '', st: '', msg: '', t: 0 }; ps[x] = p; } }
    if(!Object.keys(inv).length) return no('to');
    const now = Date.now(), s = { id: hex(10), by: pid, bn: me.name || '', d: b.d, f: b.f, t: b.t, fmt: fmts(b.fmt), host: b.host ? pid : '', note: str(b.note, 300), inv, c: now }, old = dayAt(-KEEP);
    await db.batch([db.prepare('DELETE FROM ag_ses WHERE d < ?').bind(old), db.prepare('DELETE FROM ag_in WHERE d < ?').bind(old),
      db.prepare('INSERT INTO ag_ses (id, own, d, doc, u) VALUES (?, ?, ?, ?, ?)').bind(s.id, pid, s.d, JSON.stringify(s), now)]
      .concat([pid].concat(Object.keys(inv)).map(x=>db.prepare('INSERT OR IGNORE INTO ag_in (pid, id, d) VALUES (?, ?, ?)').bind(x, s.id, s.d))));
    for(const x of Object.keys(inv)) await api.push(x, ps[x], { k: 'play', xid: s.id, d: s.d, f: s.f, host: s.host ? 1 : 0, x: (b.nl ? 'nodigt je uit om te spelen op ' : 'invites you to play on ') + playDay(s.d, b.nl) + ', ' + s.f });
    return { ok: true, ses: sesOut(s, pid) };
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
    if(st === 'ok' && b.host && !s.host) s.host = pid; else if(s.host === pid && (st === 'no' || b.host === false)) s.host = '';
    await sesPut(db, s).run();
    if(was !== [e.st, e.msg, s.host === pid].join('|')){
      const p = await api.getP(s.by), day = playDay(s.d, b.nl);
      if(p) await api.push(s.by, p, { k: 'playans', xid: s.id, d: s.d, st, m: msg, host: s.host === pid ? 1 : 0, x: (b.nl ? (st === 'ok' ? 'doet mee op ' : 'kan niet op ') : (st === 'ok' ? 'joins on ' : 'cannot make it on ')) + day + (msg ? ': ' + msg : '') });
    }
    return { ok: true, ses: sesOut(s, pid) };
  }
  if(op === 'off'){   // the one who asked calls it off
    if(s.by !== pid) return no('own');
    if(!s.off){
      s.off = Date.now(); await sesPut(db, s).run();
      for(const [x, e] of Object.entries(s.inv)){ if(e.st === 'no') continue; const p = await api.getP(x); if(p) await api.push(x, p, { k: 'playoff', xid: s.id, d: s.d, x: (b.nl ? 'zegt de afspraak af van ' : 'calls off the game of ') + playDay(s.d, b.nl) }); }
    }
    return { ok: true, ses: sesOut(s, pid) };
  }
  return no('op');
}
/* once a day, from the server's clock: days that have passed and old invitations go */
export async function agendaSweep(db){
  await agendaTables(db); const old = dayAt(-KEEP);
  await db.batch([db.prepare('DELETE FROM ag_slot WHERE d < ?').bind(dayAt(-2)), db.prepare('DELETE FROM ag_ses WHERE d < ?').bind(old), db.prepare('DELETE FROM ag_in WHERE d < ?').bind(old)]);
}
/* an account goes: its days, its own invitations, and its name in those of others */
export async function agendaForget(db, pid){
  await agendaTables(db);
  const mine = (await db.prepare('SELECT id FROM ag_ses WHERE own = ?').bind(pid).all()).results || [], l = [db.prepare('DELETE FROM ag_slot WHERE pid = ?').bind(pid)];
  for(const x of mine) l.push(db.prepare('DELETE FROM ag_in WHERE id = ?').bind(x.id), db.prepare('DELETE FROM ag_ses WHERE id = ?').bind(x.id));
  for(const x of (await db.prepare('SELECT id FROM ag_in WHERE pid = ?').bind(pid).all()).results || []){
    const s = await sesGet(db, x.id); if(!s || s.by === pid || !s.inv[pid]) continue;
    delete s.inv[pid]; if(s.host === pid) s.host = ''; l.push(sesPut(db, s));
  }
  l.push(db.prepare('DELETE FROM ag_in WHERE pid = ?').bind(pid));
  await db.batch(l);
}
/* a profile from before the account moves into it */
export async function agendaMove(db, from, to){
  await agendaTables(db);
  const l = [db.prepare('UPDATE OR IGNORE ag_slot SET pid = ? WHERE pid = ?').bind(to, from)];
  for(const x of (await db.prepare('SELECT id FROM ag_in WHERE pid = ?').bind(from).all()).results || []){
    const s = await sesGet(db, x.id); if(!s) continue;
    if(s.by === from) s.by = to; if(s.host === from) s.host = to;
    if(s.inv[from]){ if(!s.inv[to] && s.by !== to) s.inv[to] = s.inv[from]; delete s.inv[from]; }
    l.push(sesPut(db, s), db.prepare('UPDATE ag_ses SET own = ? WHERE id = ? AND own = ?').bind(to, s.id, from));
  }
  l.push(db.prepare('UPDATE OR IGNORE ag_in SET pid = ? WHERE pid = ?').bind(to, from));
  await db.batch(l);
}
