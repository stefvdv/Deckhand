/* Deckhand 4.104: messages between two friends.
   Between our own players a conversation is kept once; with a friend on the
   other Deckhand each server keeps its own copy (chat-v1, see fedfriends.js).
   Only accepted friends; the newest 500 messages stay. Ending a friendship
   or an account wipes the conversation here.
     chat_msg  one message: n counts up, ch = when it last changed,
               st 0 = there, 1 = still on its way, 2 = could not be delivered,
               9 = taken back by its writer
     chat_box  per player and friend: how far read (seen) and how many unread
   In worker/profiles.js:
     chat     { pid, after?, since?, before?, seen? } -> { msgs, read, more, off }
     chatsend { pid, mid, x } -> { m }
     chatdel  { pid, mid } */
import { ensureTables, kvStore } from './store.js';
import { fedChatOut, fedChatOn } from './fedfriends.js';

const KEEP = 500, PAGE = 50, MAX_TEXT = 1000;
const MID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const far = (o)=>o.includes('@');
export const chatKey = (pid, other)=>far(other) ? pid + '|' + other : [pid, other].sort().join('|');
let ready = null;
export function chatTables(db){
  if(!ready) ready = ensureTables(db).then(()=>db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS chat_msg (n INTEGER PRIMARY KEY AUTOINCREMENT, c TEXT NOT NULL, mid TEXT NOT NULL, who TEXT NOT NULL, x TEXT NOT NULL, t INTEGER NOT NULL, st INTEGER NOT NULL DEFAULT 0, ch INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0, UNIQUE (c, mid))"),
    db.prepare('CREATE INDEX IF NOT EXISTS chat_msg_c ON chat_msg (c, n)'),
    db.prepare('CREATE INDEX IF NOT EXISTS chat_msg_ch ON chat_msg (c, ch)'),
    db.prepare('CREATE INDEX IF NOT EXISTS chat_msg_wait ON chat_msg (next) WHERE st = 1'),
    db.prepare('CREATE TABLE IF NOT EXISTS chat_box (pid TEXT NOT NULL, other TEXT NOT NULL, c TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0, un INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (pid, other))'),
    db.prepare('CREATE INDEX IF NOT EXISTS chat_box_c ON chat_box (c)')
  ])).catch(e=>{ ready = null; throw e; });
  return ready;
}
export function chatText(v){
  if(typeof v !== 'string') return '';
  const x = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  return x.length <= MAX_TEXT ? x : '';
}
/* a message comes in for a player of ours: unread, and a notice when it is the first one */
async function arrive(db, pid, other, c, name, x){
  const b = await db.prepare('INSERT INTO chat_box (pid, other, c, un) VALUES (?, ?, ?, 1) ON CONFLICT (pid, other) DO UPDATE SET un = un + 1 RETURNING un').bind(pid, other, c).first();
  if(!b || b.un !== 1) return;
  const st = kvStore(db, 'prof'), p = await st.get('p:' + pid, { type: 'json' });
  if(p && p.prefs && p.prefs.msg === false) return;
  const box = (await st.get('pn:' + pid, { type: 'json' })) || { seq: 0, ev: [] };
  box.seq = (box.seq || 0) + 1;
  box.ev = (box.ev || []).filter(e=>!(e.k === 'msg' && e.from === other)).concat([{ n: box.seq, t: Date.now(), k: 'msg', from: other, name: name || '', x: x.length > 120 ? x.slice(0, 118) + '\u2026' : x }]).slice(-60);
  await st.setJSON('pn:' + pid, box);
}
async function put(db, c, mid, who, x, t, st){
  const m = await db.prepare('INSERT INTO chat_msg (c, mid, who, x, t, st, ch) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (c, mid) DO NOTHING RETURNING *').bind(c, mid, who, x, t, st, Date.now()).first();
  if(m && m.n % 20 === 0) await db.prepare('DELETE FROM chat_msg WHERE c = ? AND n <= (SELECT n FROM chat_msg WHERE c = ? ORDER BY n DESC LIMIT 1 OFFSET ?)').bind(c, c, KEEP).run();
  return m;
}
const shape = (m, pid)=>({ n: m.n, mid: m.mid, me: m.who === pid ? 1 : 0, x: m.st === 9 ? '' : m.x, t: m.t, st: m.st });

/* `ok` = the two are friends right now; asked by the caller */
export async function chatRead(env, pid, other, q, quiet){
  const db = env.DB, c = chatKey(pid, other); await chatTables(db);
  const seen = Math.max(0, Math.floor(+q.seen) || 0), after = Math.max(0, Math.floor(+q.after) || 0), before = Math.max(0, Math.floor(+q.before) || 0), since = Math.max(0, Math.floor(+q.since) || 0);
  if(seen){
    const b = await db.prepare('UPDATE chat_box SET seen = MAX(seen, ?), un = (SELECT COUNT(*) FROM chat_msg WHERE c = ? AND who <> ? AND n > ? AND st <> 9) WHERE pid = ? AND other = ? AND (un > 0 OR seen < ?) RETURNING un').bind(seen, c, pid, seen, pid, other, seen).first();
    if(b && !b.un){   // read here: the phone need not tell about it any more
      const st = kvStore(db, 'prof'), box = await st.get('pn:' + pid, { type: 'json' });
      if(box && (box.ev || []).some(e=>e.k === 'msg' && e.from === other)){ box.ev = box.ev.filter(e=>!(e.k === 'msg' && e.from === other)); await st.setJSON('pn:' + pid, box); }
    }
  }
  const now = Date.now();
  const rows = before ? await db.prepare('SELECT * FROM chat_msg WHERE c = ? AND n < ? ORDER BY n DESC LIMIT ?').bind(c, before, PAGE).all()
    : after ? await db.prepare('SELECT * FROM (SELECT * FROM chat_msg WHERE c = ? AND n > ? ORDER BY n LIMIT 200) UNION SELECT * FROM (SELECT * FROM chat_msg WHERE c = ? AND ch >= ? ORDER BY ch LIMIT 200) ORDER BY n DESC').bind(c, after, c, since ? since - 3000 : now).all()   // two short looks instead of the whole conversation, every few seconds
      : await db.prepare('SELECT * FROM chat_msg WHERE c = ? ORDER BY n DESC LIMIT ?').bind(c, PAGE).all();
  const l = rows.results || [], o = { msgs: l.map(m=>shape(m, pid)).reverse(), now, more: !after && l.length === PAGE ? 1 : 0 };
  o.read = 0;
  if(far(other)) o.off = (await fedChatOn(env)) ? 0 : 1;
  else if(!quiet){ const b = await db.prepare('SELECT seen FROM chat_box WHERE pid = ? AND other = ?').bind(other, pid).first(); o.read = (b && b.seen) || 0; }
  return o;
}
export async function chatSend(env, pid, other, name, q){
  const db = env.DB, x = chatText(q.x), mid = String(q.mid || ''); await chatTables(db);
  if(!x || !MID.test(mid)) return { error: 'text' };
  const c = chatKey(pid, other), away = far(other);
  if(away && !(await fedChatOn(env))) return { error: 'off' };
  let m = await put(db, c, mid, pid, x, Date.now(), away ? 1 : 0);
  if(m && !away) await arrive(db, other, pid, c, name, x);
  if(!m) await db.prepare('UPDATE chat_msg SET st = 1, next = 0, tries = 0, ch = ? WHERE c = ? AND mid = ? AND who = ? AND st = 2').bind(Date.now(), c, mid, pid).run();   // sent before: the same one, once more
  if(away) await chatFlush(env, c);
  m = await db.prepare('SELECT * FROM chat_msg WHERE c = ? AND mid = ?').bind(c, mid).first();
  return m && m.who === pid ? { m: shape(m, pid) } : { error: 'text' };
}
export async function chatDel(env, pid, other, mid){   // only between our own players: the other server keeps its own copy
  const db = env.DB; await chatTables(db);
  if(far(other) || !MID.test(mid)) return { error: 'text' };
  const c = chatKey(pid, other), m = await db.prepare("UPDATE chat_msg SET x = '', st = 9, ch = ? WHERE c = ? AND mid = ? AND who = ? AND st <> 9 RETURNING n").bind(Date.now(), c, mid, pid).first();
  if(m) await db.prepare('UPDATE chat_box SET un = (SELECT COUNT(*) FROM chat_msg WHERE c = ? AND who <> ? AND n > chat_box.seen AND st <> 9) WHERE pid = ? AND other = ?').bind(c, other, other, pid).run();
  return m ? {} : { error: 'gone' };
}
export async function chatUnread(db, pid){
  await chatTables(db); const o = {};
  for(const b of (await db.prepare('SELECT other, un FROM chat_box WHERE pid = ? AND un > 0 LIMIT 200').bind(pid).all()).results || []) o[b.other] = b.un;
  return o;
}
/* from the other server: { s: http status }. The same message twice counts once. */
export async function chatIn(db, pid, other, name, mid, x, at){
  await chatTables(db); const now = Date.now(), c = chatKey(pid, other);
  const m = await put(db, c, mid, other, x, at > now - 7 * 86400000 && at <= now ? at : now, 0);
  if(m) await arrive(db, pid, other, c, name, x);
  else { const was = await db.prepare('SELECT who FROM chat_msg WHERE c = ? AND mid = ?').bind(c, mid).first(); if(was && was.who !== other) return false; }
  return true;
}
/* what is still on its way to the other server: in order, per conversation */
export async function chatFlush(env, c){
  const db = env.DB; await chatTables(db);
  for(let i = 0; i < 6; i++){
    const now = Date.now();
    const m = await db.prepare(`UPDATE chat_msg SET next = ?, tries = tries + 1 WHERE n = (SELECT n FROM chat_msg WHERE st = 1 AND next <= ?${c ? ' AND c = ?' : ''} AND n IN (SELECT MIN(n) FROM chat_msg WHERE st = 1 GROUP BY c) ORDER BY n LIMIT 1) AND next <= ? RETURNING *`).bind(...[now + 30000, now].concat(c ? [c] : [], [now])).first();
    if(!m) return;
    const r = await fedChatOut(env, m.who, m.c.slice(m.c.indexOf('|') + 1), m);   // 'ok', 'no' or the seconds to wait
    if(r === 'ok' || r === 'no' || now - m.t > 3 * 86400000) await db.prepare('UPDATE chat_msg SET st = ?, ch = ? WHERE n = ? AND st = 1').bind(r === 'ok' ? 0 : 2, Date.now(), m.n).run();
    else { await db.prepare('UPDATE chat_msg SET next = ? WHERE n = ?').bind(now + Math.max((+r || 0) * 1000, Math.min(3600000, 5000 * 2 ** Math.min(m.tries, 10))), m.n).run(); return; }
  }
}
/* the friendship ended, or the account goes */
export const chatDrop = (db, c)=>[db.prepare('DELETE FROM chat_msg WHERE c = ?').bind(c), db.prepare('DELETE FROM chat_box WHERE c = ?').bind(c)];
export async function chatWipe(db, pid){
  await chatTables(db);
  await db.batch([db.prepare('DELETE FROM chat_msg WHERE c IN (SELECT c FROM chat_box WHERE pid = ?) OR who = ?').bind(pid, pid), db.prepare('DELETE FROM chat_box WHERE pid = ? OR other = ?').bind(pid, pid)]);
}
