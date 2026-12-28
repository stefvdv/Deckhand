/* Deckhand 4.117: two more signed questions between the two Deckhand servers
   (github.com/rjjong/deckhand-federation, docs/binders-v1.md and
   docs/connections-v1.md):

     POST /federation/v1/players/binders     { actor, handle, requestId } -> { binders }
     POST /federation/v1/players/binder      { ..., binderId }            -> one binder
     POST /federation/v1/players/connections { actor, handle, requestId } -> { connections }

   Binders: only those the owner set to Friends; name, printing, foil and
   amount, never what was paid, notes or the Wants list. Lists stay in this
   Worker's memory for five minutes at most, a binder itself is never kept.
   Connections: the friends of a friend, name and address only, so you can
   ask them too. Never kept. */
import { kvStore, ensureTables } from './store.js';
import { unpack } from './pack.js';
import { farHandle, byId, active, post, slow, busy, ask3, fedKeys, fedTables, peerCaps, okName, only, stOf, CARD_ID, DECK_ID, MAX_REPLY, STOP } from './fedfriends.js';

export const LIST_PATHS = ['/players/binders', '/players/binder', '/players/connections'];
const MAX_LIST = 80, MAX_ROWS = 2000, LIST_MS = 60000, KEEP_MS = 300000, OWN = /^([0-9a-f]{16})@deckhand$/;
const word = (v, n)=>String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n).trim();
const artIn = (u)=>{ const m = /^https:\/\/cards\.scryfall\.io\/[^?#]*\/([0-9a-f-]{36})\./.exec(String(u || '')); return m && CARD_ID.test(m[1]) ? m[1] : null; };
/* the name as another server may show it: never an address of any kind */
const nameFor = (v, id)=>{ const n = word(v, 80); return n && !n.includes('@') ? n : id; };

/* ---------- what we answer (the friendship was checked) ---------- */
const FIELDS = ['actor', 'handle', 'requestId'];
const shared = (p)=>(p.binders || []).filter(b=>b && b.id !== '__wants__' && !b.wid && DECK_ID.test(b.id || ''));
const binderName = (b)=>word(b.n, 80) || 'Binder';
export async function onFarList(env, sub, d, pid, x){
  const one = sub === '/players/binder', no = (s, error)=>({ s, o: { error } });
  if(!only(d, FIELDS.concat(one ? 'binderId' : [])) || (one && !(typeof d.binderId === 'string' && DECK_ID.test(d.binderId)))) return no(400, 'fields');
  if(sub === '/players/connections'){
    const o = { connections: await connsOf(env.DB, pid, x.p) };
    return JSON.stringify(o).length * 3 > MAX_REPLY && new TextEncoder().encode(JSON.stringify(o)).length > MAX_REPLY ? no(503, 'size') : { o };   // never a list that is cut off
  }
  if(!one) return { o: { binders: shared(x.p).map(b=>({ id: b.id, name: binderName(b), quantity: Math.max(0, Math.floor(+b.c || 0)), artworkId: artIn(b.img), updatedAt: b.t > 0 ? Math.floor(b.t) : null }))
    .sort((a, b)=>(b.updatedAt ?? -1) - (a.updatedAt ?? -1)).slice(0, MAX_LIST) } };
  const b = shared(x.p).find(q=>q.id === d.binderId), rows = b ? await kvStore(env.DB, 'prof').get('pb:' + pid + ':' + b.id, { type: 'json' }) : null;
  if(!b || !Array.isArray(rows)) return no(404, 'not_found');   // missing, private or someone else's: the same answer
  const m = new Map();
  for(const c of rows){
    const name = word(c && c.n, 250); if(!name) continue;
    const set = String(c.s || '').toLowerCase(), cn = word(c.cn, 16), r = { name, set: /^[a-z0-9]{2,8}$/.test(set) ? set : null, collectorNumber: cn || null, scryfallId: artIn(c.img), foil: !!c.f, quantity: Math.max(1, Math.floor(+c.q || 1)) };
    const k = JSON.stringify([r.name, r.set, r.collectorNumber, r.scryfallId, r.foil]), was = m.get(k); if(was) was.quantity += r.quantity; else m.set(k, r);
  }
  const all = [...m.values()].sort((p, q)=>p.name < q.name ? -1 : p.name > q.name ? 1 : 0), cards = all.slice(0, MAX_ROWS), n = cards.reduce((a, c)=>a + c.quantity, 0);
  return { o: { id: b.id, name: binderName(b), complete: cards.length === all.length && !(b.c > n), cards } };
}

/* ---------- friends of one player ---------- */
/* a few profiles at once: pid -> { p, acct } */
async function many(db, pids){
  const o = new Map(), l = [...new Set(pids)]; await ensureTables(db);
  for(let i = 0; i < l.length; i += 50){
    const part = l.slice(i, i + 50), q = part.map(()=>'?').join(', ');
    const acct = new Set(((await db.prepare(`SELECT pid FROM acct WHERE pid IN (${q})`).bind(...part).all()).results || []).map(r=>r.pid));
    for(const r of (await db.prepare(`SELECT k, v FROM kv WHERE ns = 'prof' AND k IN (${q})`).bind(...part.map(p=>'p:' + p)).all()).results || []) try{ o.set(r.k.slice(2), { p: JSON.parse(unpack(r.v)), acct: acct.has(r.k.slice(2)) }); }catch(e){}
  }
  return o;
}
const farLinks = async (db, pid)=>((await db.prepare("SELECT other, name FROM fed_link WHERE pid = ? AND st = 'accepted' LIMIT 200").bind(pid).all()).results || []);
/* accepted friends here and there; players without an account cannot be asked, so they stay out */
async function connsOf(db, pid, p){
  const fr = [...new Set(p.friends || [])].filter(f=>f !== pid), m = await many(db, fr), o = [];
  for(const f of fr){ const x = m.get(f); if(x && x.acct && (x.p.friends || []).includes(pid)) o.push({ handle: f + '@deckhand', name: nameFor(x.p.name, f) }); }
  for(const e of await farLinks(db, pid)) o.push({ handle: e.other, name: nameFor(e.name, e.other.split('@')[0]) });
  return o;
}
/* the far friends of a player here, as the app lists them; pid is the one who looks */
export async function farOf(env, pid, fp){
  if(!(await fedKeys(env)).ok) return [];
  await fedTables(env.DB); const st = await farStates(env.DB, pid);
  return (await farLinks(env.DB, fp)).map(e=>({ pid: e.other, handle: e.other, name: nameFor(e.name, e.other.split('@')[0]), far: 'mtgdeckhand.com', st: st.get(e.other) || '' }));
}
const farStates = async (db, pid)=>new Map(((await db.prepare("SELECT other, st, dir FROM fed_link WHERE pid = ? AND st <> 'removed'").bind(pid).all()).results || []).map(e=>[e.other, stOf(e)]));

/* ---------- what we ask ---------- */
async function ready(env, pid, other, cap){
  if(!farHandle(other)) return { error: 'id' };
  if(!(await fedKeys(env)).ok) return { error: 'peer' };
  await fedTables(env.DB);
  const e = await active(env.DB, pid, other); if(!e || e.st !== 'accepted') return { error: 'friend' };
  const caps = await peerCaps(); if(!caps || busy()) return { error: 'down' };
  return caps.includes('friends-v1') && caps.includes(cap) ? { e } : { error: 'off' };
}
const still = async (db, e)=>{ const a = await byId(db, e.id); return !!a && a.st === 'accepted'; };
/* the friends of a far friend, with what each of them is to you */
export async function farConns(env, pid, me, other){
  const db = env.DB, q = await ready(env, pid, other, 'connections-v1'); if(q.error) return q;
  const r = await post(env, '/players/connections', ask3(q.e), MAX_REPLY); slow(r);
  if(r.s !== 200) return { error: r.s === 403 ? 'friend' : 'down' };
  const l = r.j && only(r.j, ['connections']) && Array.isArray(r.j.connections) ? r.j.connections : null, seen = new Set();
  if(!l || l.length > 5000) return { error: 'down' };
  for(const c of l){
    if(!only(c, ['handle', 'name']) || typeof c.handle !== 'string' || !(OWN.test(c.handle) || farHandle(c.handle)) || c.handle === other || seen.has(c.handle) || !okName(c.name) || c.name.includes('@')) return { error: 'down' };
    seen.add(c.handle);
  }
  if(!(await still(db, q.e))) return { error: 'friend' };
  // players of our own: their name of today, and only if they really are friends with this one
  const own = l.map(c=>OWN.exec(c.handle)).filter(Boolean).map(m=>m[1]), known = await many(db, own), link = new Set(own.length ? ((await db.prepare("SELECT pid FROM fed_link WHERE other = ? AND st = 'accepted'").bind(other).all()).results || []).map(e=>e.pid) : []);
  const reqs = (await db.prepare('SELECT sender, recipient, st FROM friend_req WHERE sender = ? OR recipient = ?').bind(pid, pid).all()).results || [], st = await farStates(db, pid), people = [];
  for(const c of l){
    const m = OWN.exec(c.handle);
    if(!m){ people.push({ pid: c.handle, handle: c.handle, name: c.name, far: 'mtgdeckhand.com', st: st.get(c.handle) || '' }); continue; }
    const f = m[1], x = known.get(f); if(!link.has(f) || (f !== pid && !(x && x.acct))) continue;
    people.push({ pid: f, handle: c.handle, name: nameFor(((f === pid ? me : x && x.p) || {}).name, f), st: f === pid ? 'me' : (me && (me.friends || []).includes(f) && (x.p.friends || []).includes(pid)) ? 'friend'
      : reqs.some(o=>o.sender === pid && o.recipient === f) ? 'out' : reqs.some(o=>o.recipient === pid && o.sender === f && o.st === 'open') ? 'in' : '' });
  }
  return { people: people.sort((a, b)=>a.name.localeCompare(b.name)) };
}
const lists = new Map();
const time = (v)=>v === null || (Number.isInteger(v) && v >= 0 && v <= STOP), art = (v)=>v === null || (typeof v === 'string' && CARD_ID.test(v));
function readList(j){
  if(!only(j, ['binders']) || !Array.isArray(j.binders) || j.binders.length > MAX_LIST) return null;
  const a = [];
  for(const b of j.binders){
    if(!only(b, ['id', 'name', 'quantity', 'artworkId', 'updatedAt']) || typeof b.id !== 'string' || !DECK_ID.test(b.id) || !okName(b.name) || !Number.isInteger(b.quantity) || b.quantity < 0 || !art(b.artworkId) || !time(b.updatedAt)) return null;
    a.push({ id: b.id, n: b.name, c: b.quantity, art: b.artworkId || '', t: b.updatedAt || 0 });
  }
  return a;
}
const kept = (e)=>{ const m = lists.get(e.id); return m && Date.now() - m.t < KEEP_MS ? { binders: m.binders, age: Date.now() - m.t } : null; };
async function askList(env, e){
  const m = lists.get(e.id), old = kept(e);
  if(m && Date.now() - m.t < LIST_MS) return old;
  if(busy()) return old || { error: 'down' };
  const r = await post(env, '/players/binders', ask3(e), MAX_REPLY); slow(r);
  if(r.s === 403){ lists.delete(e.id); return { error: 'friend' }; }
  const a = r.s === 200 ? readList(r.j) : null;
  if(!a) return old || { error: 'down' };
  if(lists.size > 300) lists.clear();
  lists.set(e.id, { t: Date.now(), binders: a });
  return { binders: a, age: 0 };
}
/* one far friend, or all of them, a dozen at a time */
export async function farBinders(env, pid, other){
  if(!(await fedKeys(env)).ok) return { error: 'peer' };
  const db = env.DB; await fedTables(db);
  const mine = async ()=>((await db.prepare("SELECT * FROM fed_link WHERE pid = ? AND st = 'accepted' LIMIT 100").bind(pid).all()).results || []).filter(e=>!other || e.other === other);
  const all = await mine(), o = { lists: {}, more: 0 }; if(!all.length) return o;
  const c = await peerCaps(), stop = !c ? 'down' : c.includes('friends-v1') && c.includes('binders-v1') ? '' : 'off';
  if(stop){ for(const e of all) o.lists[e.other] = (stop === 'down' && kept(e)) || { error: stop }; return o; }
  const fresh = (e)=>{ const m = lists.get(e.id); return !!m && Date.now() - m.t < LIST_MS; }, todo = all.filter(e=>!fresh(e)), now = all.filter(fresh).concat(todo.slice(0, 12)); o.more = todo.length > 12 ? 1 : 0;
  const got = await Promise.all(now.map(e=>askList(env, e).catch(()=>({ error: 'down' })))), left = new Set((await mine()).map(e=>e.id));
  now.forEach((e, i)=>{ if(left.has(e.id)) o.lists[e.other] = got[i]; else lists.delete(e.id); });
  return o;
}
export async function farBinder(env, pid, other, id){
  if(!DECK_ID.test(id)) return { error: 'id' };
  const q = await ready(env, pid, other, 'binders-v1'); if(q.error) return q;
  const r = await post(env, '/players/binder', { ...ask3(q.e), binderId: id }, MAX_REPLY); slow(r);
  if(r.s === 403){ lists.delete(q.e.id); return { error: 'friend' }; }
  if(r.s === 404){ const m = lists.get(q.e.id); if(m) m.binders = m.binders.filter(x=>x.id !== id); return { error: 'gone' }; }
  const j = r.j, txt = (v, n)=>typeof v === 'string' && v.length > 0 && v.length <= n;
  if(r.s !== 200 || !only(j, ['id', 'name', 'complete', 'cards']) || j.id !== id || !okName(j.name) || typeof j.complete !== 'boolean' || !Array.isArray(j.cards) || j.cards.length > MAX_ROWS) return { error: 'down' };
  const cards = [];
  for(const c of j.cards){
    if(!only(c, ['name', 'set', 'collectorNumber', 'scryfallId', 'foil', 'quantity']) || !txt(c.name, 250) || !(c.set === null || (typeof c.set === 'string' && /^[a-z0-9]{2,8}$/.test(c.set))) || !(c.collectorNumber === null || txt(c.collectorNumber, 16)) || !art(c.scryfallId) || typeof c.foil !== 'boolean' || !Number.isInteger(c.quantity) || c.quantity < 1) return { error: 'down' };
    cards.push({ n: c.name, q: c.quantity, s: c.set || '', cn: c.collectorNumber || '', id: c.scryfallId || '', ...(c.foil ? { f: 1 } : {}) });
  }
  if(!(await still(env.DB, q.e))) return { error: 'friend' };
  return { cards, n: j.name, full: j.complete ? 1 : 0 };
}
