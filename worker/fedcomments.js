/* Deckhand 4.116: comments on decks between friends on the two Deckhand
   servers (comments-v1: github.com/rjjong/deckhand-federation,
   docs/comments-v1.md). The server of the deck's owner keeps everything:

     POST /federation/v1/players/comments       { actor, handle, requestId, deckId } -> { comments }
     POST /federation/v1/players/comment        { op: post | edit | delete | like | unlike, ... } -> { comments }
     POST /federation/v1/players/comment-notice { ..., noticeId, kind, name, deckId, deckName, commentId } -> { noticeId }

   A far friend's comment lies in the same list as those of our own players
   (ps:<pid>:<deck>, by = the address there). A comment on one card travels as
   "@Card text". What our players write on a deck there is not kept here; only
   the notice that someone answered, without the text. When a friendship ends,
   that person's comments and likes on the decks of the other are erased. */
import { kvStore } from './store.js';
import { pushFlush } from './push.js';   // 4.132
import { tradesAfter } from './fedtrades.js';
import { farHandle, player, tell, byId, active, post, slow, ask3, fedKeys, fedTables, peerCaps, busy, okName, only, CARD_ID, DECK_ID, UUID4, MAX_REPLY, STOP } from './fedfriends.js';

const CID = /^[A-Za-z0-9._:-]{1,64}$/, MAX_CM = 200, PAGE = 100, NOTE_DAYS = 7;
export const CM_PATHS = ['/players/comments', '/players/comment', '/players/comment-notice'];
const spot = (pid, deck)=>'ps:' + pid + ':' + deck;
const newId = ()=>{ const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = new Uint8Array(8); crypto.getRandomValues(b); return Array.from(b).map(x=>A[x % A.length]).join(''); };
const plain = (v, n)=>String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n).trim();
const nameOk = (v)=>{ const n = plain(v, 80); return n && !/^\S+@\S+\.\S+$/.test(n) ? n : 'Deckhand'; };
const okText = (v, max = 1000)=>typeof v === 'string' && v.length > 0 && v.length <= max && v === v.trim() && !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(v);
const snip = (x)=>x.length > 90 ? x.slice(0, 88) + '\u2026' : x;

let ready = null;
async function cmTables(db){
  if(!ready) ready = fedTables(db).then(()=>db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS fed_cm (pid TEXT NOT NULL, other TEXT NOT NULL, deck TEXT NOT NULL, PRIMARY KEY (pid, other, deck))'),   // where a far friend wrote or liked
    db.prepare('CREATE TABLE IF NOT EXISTS fed_note (id TEXT PRIMARY KEY, rid TEXT NOT NULL, pid TEXT NOT NULL, other TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, deck TEXT NOT NULL, dn TEXT NOT NULL, cid TEXT NOT NULL, t INTEGER NOT NULL, next INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE TABLE IF NOT EXISTS fed_rate (k TEXT PRIMARY KEY, m INTEGER NOT NULL, n INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS fed_heard (id TEXT PRIMARY KEY, t INTEGER NOT NULL)')
  ])).catch(e=>{ ready = null; throw e; });
  return ready;
}

/* 20 new comments and 40 other actions a minute for each person, as agreed; and a daily limit of our own */
async function roomFor(db, who, isPost, underLimit){
  await cmTables(db); const m = Math.floor(Date.now() / 60000);
  const r = await db.prepare('INSERT INTO fed_rate (k, m, n) VALUES (?, ?, 1) ON CONFLICT (k) DO UPDATE SET n = CASE WHEN m = excluded.m THEN n + 1 ELSE 1 END, m = excluded.m RETURNING n').bind((isPost ? 'p|' : 'a|') + who, m).first();
  return (!r || r.n <= (isPost ? 20 : 40)) && await underLimit(db, (isPost ? 'pc|' : 'pl|') + who, isPost ? 150 : 300);
}

/* ---------- a far friend at a deck of one of our players ---------- */
/* the newest hundred, as one reader sees them; who the others are stays here */
async function pageFor(db, so, pid, reader){
  const st = kvStore(db, 'prof'), all = (so.cm || []).filter(c=>c && CID.test(c.id || '') && String(c.x || '').trim()), by = new Map(all.map(c=>[c.id, c])), who = new Map();
  const list = all.slice(-PAGE).reverse();
  for(const c of list) if(!farHandle(c.by) && !who.has(c.by) && who.size < 25) who.set(c.by, (await st.get('p:' + c.by, { type: 'json' })) || {});
  return { comments: list.map(c=>{
    const p = who.get(c.by) || {}, up = by.get(c.to || c.re || ''), av = farHandle(c.by) ? c.av : p.av, x = String(c.x).trim();
    const card = c.card && !(up && up.card === c.card) && !x.toLowerCase().startsWith('@' + c.card.toLowerCase()) ? '@' + c.card + ' ' : '';   // an answer under a card's comment needs no name again
    return { id: c.id, name: nameOk(c.name || p.name), avatarId: CARD_ID.test(av || '') ? av : null, byOwner: c.by === pid, mine: c.by === reader, message: (card + x).slice(0, 1200),
      createdAt: Math.max(0, Math.floor(+c.t || 0)), editedAt: c.ed > 0 ? Math.floor(c.ed) : null, replyTo: up && up !== c ? up.id : null, likes: (c.lk || []).length, liked: (c.lk || []).includes(reader) };
  }) };
}
const okRef = (v)=>typeof v === 'string' && CID.test(v);
/* 4.118: a full list drops the oldest public comments first, so that visitors never push out what friends wrote */
export function keepCm(a, max){ const l = a.slice(); while(l.length > max){ const i = l.findIndex((c, n)=>c.pub && n < l.length - 1); l.splice(i < 0 ? 0 : i, 1); } return l; }
/* the friends of the maker, and who shares a playgroup */
const reads = (p, to, q)=>(p.friends || []).includes(to) || (p.groups || []).some(g=>((q && q.groups) || []).includes(g));
/* The caller checked the friendship or current public listing. */
export async function onFarComment(env, sub, d, pid, x, link, decks, underLimit, publicId = null){
  const db = env.DB, head = ['actor', 'handle', 'requestId'], no = (s, error)=>({ s, o: { error } });
  if(sub === '/players/comment-notice'){
    if(!only(d, head.concat('noticeId', 'kind', 'name', 'deckId', 'deckName', 'commentId')) || typeof d.noticeId !== 'string' || !UUID4.test(d.noticeId) || (d.kind !== 'reply' && d.kind !== 'like') || !okName(d.name)
      || typeof d.deckId !== 'string' || !DECK_ID.test(d.deckId) || !(d.deckName === null || (typeof d.deckName === 'string' && d.deckName.length > 0 && d.deckName.length <= 250)) || !okRef(d.commentId)) return no(400, 'fields');
    await cmTables(db);
    if(Math.random() < 0.05) await db.prepare('DELETE FROM fed_heard WHERE t < ?').bind(Date.now() - 2 * NOTE_DAYS * 86400000).run();
    const first = await db.prepare('INSERT INTO fed_heard (id, t) VALUES (?, ?) ON CONFLICT (id) DO NOTHING RETURNING id').bind(d.noticeId, Date.now()).first();
    if(first && await underLimit(db, 'fn|' + pid, 200)) await tell(db, pid, x.p, { k: d.kind === 'reply' ? 're' : 'clk', from: d.actor, owner: d.actor, name: d.name, deck: d.deckId, dn: plain(d.deckName, 120), cid: d.commentId, x: '' }, d.kind === 'reply' ? 'cmt' : 'like');
    return { o: { noticeId: d.noticeId } };
  }
  const write = sub === '/players/comment', op = write ? d.op : '';
  const keys = head.concat('deckId', !write ? [] : op === 'post' ? ['op', 'postId', 'name', 'avatarId', 'message', 'replyTo'] : op === 'edit' ? ['op', 'commentId', 'message'] : ['delete', 'like', 'unlike'].includes(op) ? ['op', 'commentId'] : ['?']);
  if(!only(d, keys) || typeof d.deckId !== 'string' || !DECK_ID.test(d.deckId)) return no(400, 'fields');
  if(op === 'post' ? typeof d.postId !== 'string' || !UUID4.test(d.postId) || !okName(d.name) || !(d.avatarId === null || (typeof d.avatarId === 'string' && CARD_ID.test(d.avatarId))) || !okText(d.message) || !(d.replyTo === null || okRef(d.replyTo))
    : write && (!okRef(d.commentId) || (op === 'edit' && !okText(d.message)))) return no(400, 'fields');
  const entry = decks.find(q=>q.id === d.deckId); if(!entry) return no(404, 'not_found');
  const st = kvStore(db, 'prof'), k = spot(pid, d.deckId), so = (await st.get(k, { type: 'json' })) || { likes: [], cm: [] }; so.cm = so.cm || [];
  // The same social record backs both views. Old friend conversations are
  // never published by changing a deck's visibility or relisting a deck.
  const visible = ()=>publicId && link.st !== 'accepted' ? { cm: so.cm.filter(c=>c.pub === publicId) } : so;
  if(!write) return { o: await pageFor(db, visible(), pid, d.actor) };
  if(op === 'post' && so.cm.some(c=>c.pi === d.postId && c.by === d.actor)) return { o: await pageFor(db, visible(), pid, d.actor) };   // sent again: it is here already
  const c = visible().cm.find(o=>o.id === d.commentId), par = op === 'post' && d.replyTo !== null ? visible().cm.find(o=>o.id === d.replyTo) : null;
  if(op === 'post' && d.replyTo !== null && !par) return no(400, 'reply');
  if(op === 'delete' && !c) return { o: await pageFor(db, visible(), pid, d.actor) };
  if(op !== 'post' && (!c || ((op === 'edit' || op === 'delete') && c.by !== d.actor))) return no(404, 'not_found');
  if((op === 'like' || op === 'unlike') && c.by === d.actor) return no(400, 'self');
  if(!(await roomFor(db, d.actor, op === 'post', underLimit))) return no(429, 'limit');
  const mark = ()=>db.prepare('INSERT INTO fed_cm (pid, other, deck) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').bind(pid, d.actor, d.deckId).run();
  const say = async (to, about, ev, pref)=>{   // 4.118: someone who is no friend of the maker hears only of a public comment, by its public address
    const p = to === pid ? x.p : await st.get('p:' + to, { type: 'json' }), far = to !== pid && !reads(x.p, to, p); if(!p || (far && !about.pub)) return;
    await tell(db, to, p, { from: far ? '' : d.actor, owner: pid, deck: far ? about.pub : d.deckId, dn: entry.n, ...ev }, pref); };
  if(op === 'post'){
    const n = { id: newId(), by: d.actor, name: d.name, x: d.message, t: Date.now(), pi: d.postId }; if(d.avatarId) n.av = d.avatarId;
    if(publicId && (!par || par.pub === publicId)) n.pub = publicId;
    if(par){ n.re = par.re || par.id; n.to = par.id; }
    so.cm = keepCm(so.cm.concat([n]), MAX_CM);
    await mark(); await st.setJSON(k, so);
    await say(pid, n, { k: 'cmt', name: d.name, cid: n.id, x: snip(d.message) }, 'cmt');
    for(const o of [...new Set(so.cm.map(q=>q.by))].filter(o=>o !== pid && !farHandle(o)).slice(0, 20)) await say(o, n, { k: 're', name: d.name, cid: n.id, x: snip(d.message) }, 'cmt');
    if(par && par.by !== d.actor) await fedNote(db, pid, par.by, 'reply', d.name, d.deckId, entry.n, n.id);
  } else if(op === 'edit'){ c.x = d.message; c.ed = Date.now(); await st.setJSON(k, so); }
  else if(op === 'delete'){ so.cm = so.cm.filter(o=>o !== c); await st.setJSON(k, so); }
  else {
    const on = op === 'like'; c.lk = (c.lk || []).filter(o=>o !== d.actor); if(on) c.lk.push(d.actor);
    const first = on && !(c.lt || []).includes(d.actor); if(first) c.lt = (c.lt || []).concat([d.actor]);
    await mark(); await st.setJSON(k, so);
    if(first && farHandle(c.by)) await fedNote(db, pid, c.by, 'like', link.name, d.deckId, entry.n, c.id);
    else if(first) await say(c.by, c, { k: 'clk', name: link.name, cid: c.id, x: snip(c.x) }, 'like');
  }
  return { o: await pageFor(db, visible(), pid, d.actor) };
}
/* the friendship is over: nothing of that person stays at these decks */
export async function forgetFar(db, pid, other){
  if(await active(db, pid, other)) return;   // an old number closed; they are still friends
  await cmTables(db);
  const st = kvStore(db, 'prof');
  for(const { deck } of (await db.prepare('SELECT deck FROM fed_cm WHERE pid = ? AND other = ?').bind(pid, other).all()).results || []){
    const so = await st.get(spot(pid, deck), { type: 'json' }); if(!so || !so.cm) continue;
    so.cm = so.cm.filter(c=>c.by !== other); for(const c of so.cm) for(const f of ['lk', 'lt']) if(c[f]) c[f] = c[f].filter(o=>o !== other);
    await st.setJSON(spot(pid, deck), so);
  }
  await db.batch([db.prepare('DELETE FROM fed_cm WHERE pid = ? AND other = ?').bind(pid, other), db.prepare('DELETE FROM fed_note WHERE pid = ? AND other = ?').bind(pid, other)]);
}
export async function forgetNotes(db, pid){ await cmTables(db); await db.batch([db.prepare('DELETE FROM fed_cm WHERE pid = ?').bind(pid), db.prepare('DELETE FROM fed_note WHERE pid = ?').bind(pid)]); }

/* ---------- telling a far friend that someone answered or liked ---------- */
let due = false;
export async function fedNote(db, pid, to, kind, name, deck, dn, cid){
  if(!farHandle(to)) return;
  await cmTables(db);
  const e = await active(db, pid, to); if(!e || e.st !== 'accepted') return;
  await db.prepare('INSERT INTO fed_note (id, rid, pid, other, kind, name, deck, dn, cid, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(crypto.randomUUID(), e.id, pid, to, kind, nameOk(name), deck, plain(dn, 250), cid, Date.now()).run();
  due = true;
}
export async function flushNotes(env){
  if(!(await fedKeys(env)).ok) return;
  const db = env.DB; await cmTables(db); due = false;
  for(let i = 0; i < 6; i++){
    const now = Date.now(), e = await db.prepare('UPDATE fed_note SET next = ?, tries = tries + 1 WHERE id = (SELECT id FROM fed_note WHERE next <= ? ORDER BY t LIMIT 1) AND next <= ? RETURNING *').bind(now + 30000, now, now).first();
    if(!e) return;
    const l = await byId(db, e.rid), drop = ()=>db.prepare('DELETE FROM fed_note WHERE id = ?').bind(e.id).run(), later = (ms)=>db.prepare('UPDATE fed_note SET next = ? WHERE id = ?').bind(now + ms, e.id).run();
    if(!l || l.st !== 'accepted' || now - e.t > NOTE_DAYS * 86400000){ await drop(); continue; }
    const caps = await peerCaps(); if(!caps || !caps.includes('comments-v1')){ await later(caps ? 3600000 : 600000); return; }   // it cannot yet, or it is out
    const r = await post(env, '/players/comment-notice', { ...ask3(l), noticeId: e.id, kind: e.kind, name: e.name, deckId: e.deck, deckName: e.dn || null, commentId: e.cid });
    if(r.s === 200 && r.j && r.j.noticeId === e.id) await drop();
    else if([400, 403, 404].includes(r.s)){ console.log('federation: notice refused', r.s); await drop(); }
    else { await later(Math.max(r.ra * 1000, Math.min(6 * 3600000, 30000 * 2 ** Math.min(e.tries, 12)))); if(r.s === 0) return; }
  }
}
/* right after the answer to the one who wrote it */
export function fedAfter(env, ctx){
  tradesAfter(env, ctx);   // 4.129
  if(!due || !ctx || !ctx.waitUntil) return; due = false;
  ctx.waitUntil(flushNotes(env).then(()=>pushFlush(env)).catch(e=>console.log('federation notes', String(e && e.name || e))));
}

/* ---------- our players at a deck there (called by profiles.js) ---------- */
function readPage(j){
  if(!only(j, ['comments']) || !Array.isArray(j.comments) || j.comments.length > PAGE) return null;
  const time = (v)=>Number.isInteger(v) && v >= 0 && v <= STOP, a = [];
  for(const c of j.comments){
    if(!only(c, ['id', 'name', 'avatarId', 'byOwner', 'mine', 'message', 'createdAt', 'editedAt', 'replyTo', 'likes', 'liked']) || !okRef(c.id) || !okName(c.name) || !(c.avatarId === null || (typeof c.avatarId === 'string' && CARD_ID.test(c.avatarId)))) return null;
    if(![c.byOwner, c.mine, c.liked].every(v=>typeof v === 'boolean') || typeof c.message !== 'string' || !c.message || c.message.length > 2400 || !time(c.createdAt) || !(c.editedAt === null || time(c.editedAt)) || !(c.replyTo === null || okRef(c.replyTo)) || !(Number.isInteger(c.likes) && c.likes >= 0)) return null;
    a.push({ id: c.id, name: c.name, by: '', av: c.avatarId || '', to: c.replyTo || '', re: c.replyTo || '', own: c.byOwner, x: c.message, t: c.createdAt, card: '', mine: c.mine, del: c.mine, ed: c.editedAt || 0, l: c.likes, me: c.liked });
  }
  return a.reverse();   // here the oldest comes first
}
async function ask(env, pid, other, id, sub, more){
  if(!farHandle(other) || !DECK_ID.test(id)) return { error: 'id' };
  if(!(await fedKeys(env)).ok) return { error: 'peer' };
  const db = env.DB; await fedTables(db);
  const e = await active(db, pid, other); if(!e || e.st !== 'accepted') return { error: 'friend' };
  const caps = await peerCaps(); if(!caps || busy()) return { error: 'down' };
  if(!['friends-v1', 'decks-v1', 'comments-v1'].every(c=>caps.includes(c))) return { error: 'off' };
  const r = await post(env, sub, { ...ask3(e), deckId: id, ...more }, MAX_REPLY);
  if(r.s === 429){ if(!more) slow(r); return { error: more ? 'limit' : 'down' }; }
  if(r.s !== 200) return { error: { 400: 'bad', 403: 'friend', 404: 'gone' }[r.s] || 'down' };
  const comments = readPage(r.j); if(!comments) return { error: 'down' };
  const again = await byId(db, e.id); if(!again || again.st !== 'accepted') return { error: 'friend' };
  return { comments };
}
export async function farSocial(env, pid, other, id){ const r = await ask(env, pid, other, id, '/players/comments'); return r.error ? r : { ...r, likes: 0, liked: false, likers: [], sg: [], owner: false, far: 1 }; }
/* the same words as for a deck here: comment, cedit, clike, uncomment */
export async function farComment(env, pid, body, underLimit){
  const a = body.action, make = a === 'comment', cid = String(body.cid || ''), go = (more)=>ask(env, pid, String(body.pid || ''), String(body.id || ''), '/players/comment', more);
  if(!make && !okRef(cid)) return { error: 'id' };
  let x = String(body.x || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  if(make || a === 'cedit'){ const card = make && !body.re ? plain(body.card, 120) : ''; if(!x) return { error: 'empty' }; if(card && !x.toLowerCase().startsWith('@' + card.toLowerCase())) x = '@' + card + ' ' + x; if(x.length > 1000) return { error: 'long' }; }
  if(!(await roomFor(env.DB, pid, make, underLimit))) return { error: 'limit' };
  if(!make) return go(a === 'cedit' ? { op: 'edit', commentId: cid, message: x } : { op: a === 'uncomment' ? 'delete' : body.on ? 'like' : 'unlike', commentId: cid });
  const me = await player(env.DB, pid); if(!me) return { error: 'account' };
  return go({ op: 'post', postId: UUID4.test(String(body.pi || '')) ? body.pi : crypto.randomUUID(), name: me.name, avatarId: CARD_ID.test(me.p.av || '') ? me.p.av : null, message: x, replyTo: okRef(body.re) ? body.re : null });
}
