/* Deckhand 4.80: friends on the other Deckhand server (friends-v1 and
   profiles-v1, draft 0.2: github.com/rjjong/deckhand-federation,
   docs/playgroup.md). Each server keeps its own accounts; only these cross:

     POST /federation/v1/players/lookup   { handle }  -> { player: { handle, name } | null }
     POST /federation/v1/friendships      { op, requestId, actor, handle, name? } -> { requestId, state }
     POST /federation/v1/players/profile  { actor, handle, requestId } -> { player: { handle, name, joined, avatarId } }
     4.89, profiles-v2: with version: 2 in the question, player also holds
     { bannerId, seen, activity } -- null for what is not shared.
     4.103, decks-v1 (docs/decks-v1.md), only between accepted friends:
     POST /federation/v1/players/decks    { actor, handle, requestId } -> { decks: [...] }
     POST /federation/v1/players/deck     { ..., deckId } -> the deck, as behind a deck link
     Only decks set to Friends or Public; the friendship and that setting are
     looked at again for every question. No games, notes or tags go along.

   Every one is signed (RFC 9421, Ed25519) and works once. No collection,
   Wants or friends cross; the app hides what a far friend cannot do. When someone
   was here and what they do only goes to an accepted friend, never when they
   switched that off, and what we hear stays in memory, not in the database.

   It is on when the Worker has two secrets (Cloudflare -> deckhand ->
   Settings -> Variables and Secrets, both of the type Secret):
     FED_PRIVATE_KEY      our own key (deckhand-1.private.pem)
     FED_PEER_PUBLIC_KEY  the other server's public key (mtgdeckhand-1.public.pem)
   Without them /info does not mention friends and nothing is ever sent.
   Taking one away switches it off again; the friends stay stored.
   Bodies, searches and signatures never go into the logs. */
import { kvStore } from './store.js';
import { wake, pushFlush } from './push.js';   // 4.132
import { acctTables } from './accounts.js';
import { publicRow, PUB_RE } from './public.js';
import { toSnapshot, cleanSnapshot } from './federation.js';
import { CM_PATHS, onFarComment, forgetFar, forgetNotes, flushNotes } from './fedcomments.js';   // 4.116
import { TRADE_PATHS, BIG_PATHS, BIG_BODY, onFarTrade, endTrades, forgetTrades, flushTrades } from './fedtrades.js';   // 4.129
import { LIST_PATHS, onFarList } from './fedlists.js';   // 4.117: binders, and the friends of a friend

const PEER = { alias: 'mtgdeckhand', host: 'mtgdeckhand.com', keyid: 'mtgdeckhand-1' };
/* 4.90: straight to the friends page of the other Deckhand, with the ID of one of our players */
export const farFriendUrl = (pid)=>'https://' + PEER.host + '/share?go=playgroup&invite=' + pid + '@deckhand';
export const farDeckUrl = (list)=>'https://' + PEER.host + '/?share_text=' + encodeURIComponent(list);
const KEYID = 'deckhand-1', BASE = '/federation/v1';
const OURS = /^([0-9a-f]{16})@deckhand$/, THEIRS = /^mage-[0-9a-f]{12}@mtgdeckhand$/;
export const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const CARD_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const MAX_BODY = 4096, WAIT = 2000, MAX_LINKS = 100, MAX_OPEN = 50; export const STOP = 8640000000000000;
const isPath = (p)=>PATHS.includes(p) || CM_PATHS.includes(p) || LIST_PATHS.includes(p) || TRADE_PATHS.includes(p), PATHS = ['/public/comments', '/public/comment', '/players/lookup', '/friendships', '/players/profile', '/players/decks', '/players/deck'];
export const DECK_ID = /^[A-Za-z0-9._:-]{1,160}$/, MAX_REPLY = 1048576; const MAX_LIST = 80, MAX_CARDS = 5000;   // 4.103
const FIELDS = '("@method" "@target-uri" "content-type" "content-digest")';
export const farHandle = (v)=>THEIRS.test(String(v || ''));
export const okName = (n)=>typeof n === 'string' && n.length > 0 && n.length <= 80 && !/[\u0000-\u001f\u007f]/.test(n);
export const only = (o, keys)=>!!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every(k=>Object.prototype.hasOwnProperty.call(o, k));
const out = (o, status = 200, more)=>new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...more } });
const b64 = (buf)=>btoa(String.fromCharCode(...new Uint8Array(buf)));
const un64 = (s)=>Uint8Array.from(atob(s), c=>c.charCodeAt(0));
const hex = (buf)=>Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2, '0')).join('');
const site = (env)=>String(env.URL || '').replace(/\/$/, '');
const digest = async (bytes)=>'sha-256=:' + b64(await crypto.subtle.digest('SHA-256', bytes)) + ':';

/* ---------- keys ---------- */
const der = (pem)=>un64(String(pem).replace(/-----[^-]+-----/g, '').replace(/\\n/g, '').replace(/\s+/g, ''));   // also when the lines were lost in pasting
let mem = { a: null, b: null, k: null };
export async function fedKeys(env){
  const a = env.FED_PRIVATE_KEY || '', b = env.FED_PEER_PUBLIC_KEY || '';
  if(mem.k && mem.a === a && mem.b === b) return mem.k;
  const k = { set: [!!a, !!b], ok: false };
  try{
    if(a){ k.priv = await crypto.subtle.importKey('pkcs8', der(a), { name: 'Ed25519' }, true, ['sign']);
      const x = un64((await crypto.subtle.exportKey('jwk', k.priv)).x.replace(/-/g, '+').replace(/_/g, '/')), spki = new Uint8Array(44);
      spki.set(un64('MCowBQYDK2VwAyEA')); spki.set(x, 12); k.own = hex(await crypto.subtle.digest('SHA-256', spki)); }
  }catch(e){ k.priv = null; }
  try{
    if(b){ const d = der(b); k.pub = await crypto.subtle.importKey('spki', d, { name: 'Ed25519' }, false, ['verify']); k.peer = hex(await crypto.subtle.digest('SHA-256', d)); }
  }catch(e){ k.pub = null; }
  k.ok = !!(k.priv && k.pub && env.DB && /^https:\/\//.test(env.URL || '') && k.own !== k.peer);
  mem = { a, b, k };
  return k;
}
export async function fedCaps(env){ return (await fedKeys(env)).ok ? ['friends-v1', 'profiles-v1', 'profiles-v2', 'decks-v1', 'comments-v1', 'public-comments-v1', 'binders-v1', 'connections-v1', 'trades-v1', 'wants-v1'] : []; }

/* ---------- tables ---------- */
let ready = null;
export const fedTables = (db)=>tables(db);
function tables(db){
  if(!ready) ready = acctTables(db).then(()=>db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS fed_link (id TEXT PRIMARY KEY, pid TEXT NOT NULL, other TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', dir TEXT NOT NULL, st TEXT NOT NULL, t INTEGER NOT NULL, joined INTEGER NOT NULL DEFAULT 0, av TEXT NOT NULL DEFAULT '', pt INTEGER NOT NULL DEFAULT 0)"),
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS fed_link_pair ON fed_link (pid, other) WHERE st <> 'removed'"),
    db.prepare('CREATE INDEX IF NOT EXISTS fed_link_pid ON fed_link (pid, st)'),
    db.prepare("CREATE TABLE IF NOT EXISTS fed_out (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, op TEXT NOT NULL, pid TEXT NOT NULL, other TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', next INTEGER NOT NULL DEFAULT 0, tries INTEGER NOT NULL DEFAULT 0, err INTEGER NOT NULL DEFAULT 0, UNIQUE (id, op))"),
    db.prepare('CREATE TABLE IF NOT EXISTS fed_nonce (k TEXT PRIMARY KEY, exp INTEGER NOT NULL)')
  ])).then(async ()=>{ try{ await db.prepare('SELECT ban FROM fed_link LIMIT 1').first(); }catch(e){ try{ await db.prepare("ALTER TABLE fed_link ADD COLUMN ban TEXT NOT NULL DEFAULT ''").run(); }catch(e2){ if(!/duplicate/i.test(String(e2 && e2.message))) throw e2; } } })   // 4.89
    .catch(e=>{ ready = null; throw e; });
  return ready;
}
export const byId = (db, id)=>db.prepare('SELECT * FROM fed_link WHERE id = ?').bind(id).first();
export const active = (db, pid, other)=>db.prepare("SELECT * FROM fed_link WHERE pid = ? AND other = ? AND st <> 'removed'").bind(pid, other).first();
/* closed for good; what had not been sent yet stays home */
const closing = (db, id)=>[
  db.prepare("UPDATE fed_link SET st = 'removed', name = '', av = '', ban = '', joined = 0, pt = 0, t = ? WHERE id = ? AND st <> 'removed'").bind(Date.now(), id),
  db.prepare("DELETE FROM fed_out WHERE id = ? AND op <> 'remove'").bind(id)
];
const tomb = (db, id, pid, other, dir)=>db.prepare("INSERT INTO fed_link (id, pid, other, dir, st, t) VALUES (?, ?, ?, ?, 'removed', ?) ON CONFLICT (id) DO NOTHING").bind(id, pid, other, dir, Date.now());
/* a player of ours, as others may see them: only with an account */
export async function player(db, pid){
  const a = await db.prepare('SELECT t FROM acct WHERE pid = ?').bind(pid).first(); if(!a) return null;
  const p = (await kvStore(db, 'prof').get('p:' + pid, { type: 'json' })) || {};
  const n = String(p.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80).trim();
  return { p, t: a.t, name: n && !/^\S+@\S+\.\S+$/.test(n) ? n : pid };
}
/* 4.89: when a player of ours was here and roughly what they do, in the words both servers know */
const HERE = 120000;
const SAY = { home: 'news', spoil: 'news', decks: 'decks', read: 'decks', deck: 'edit', col: 'collection', search: 'search', insp: 'inspiration', life: 'life', trade: 'trade', scan: 'scan', judge: 'browse', friends: 'group' };
const HEAR = { news: 'news', decks: 'decks', edit: 'deck', collection: 'col', search: 'search', inspiration: 'insp', life: 'life', trade: 'trade', scan: 'scan', browse: 'browse', group: 'friends' };
async function presence(db, pid, p){
  const none = { seen: null, activity: null };
  if(p.prefs && p.prefs.seen === false) return none;
  let x = null; try{ x = await db.prepare('SELECT t, act FROM prof_seen WHERE pid = ?').bind(pid).first(); }catch(e){}   // no such table yet: nobody was ever here
  if(!x || !(x.t > 0)) return none;
  return { seen: Math.floor(x.t), activity: Date.now() - x.t < HERE ? SAY[x.act] || null : null };
}
/* a message for one of our own players (as pushEvent in profiles.js) */
export async function tell(db, pid, p, ev, pref = 'new'){
  if(p && p.prefs && p.prefs[pref] === false) return;
  const st = kvStore(db, 'prof'), box = (await st.get('pn:' + pid, { type: 'json' })) || { seq: 0, ev: [] };
  box.seq = (box.seq || 0) + 1;
  box.ev = (box.ev || []).concat([{ n: box.seq, t: Date.now(), ...ev }]).slice(-60);
  await st.setJSON('pn:' + pid, box); wake(pid);
}

/* ---------- what the other server sends us ---------- */
async function readBody(req, max = MAX_BODY){
  if(+req.headers.get('content-length') > max || !req.body) return null;
  const rd = req.body.getReader(), parts = []; let n = 0;
  for(;;){ const { done, value } = await rd.read(); if(done) break; n += value.length; if(n > max){ await rd.cancel(); return null; } parts.push(value); }
  const all = new Uint8Array(n); let at = 0; for(const p of parts){ all.set(p, at); at += p.length; }
  return all;
}
async function genuine(req, env, path, bytes, k){
  const h = (n)=>req.headers.get(n) || '';
  if(new URL(req.url).search || h('content-type') !== 'application/json' || h('content-encoding') || h('content-digest') !== await digest(bytes)) return false;
  const si = h('signature-input').match(/^sig1=(\("@method" "@target-uri" "content-type" "content-digest"\)((?:;[a-z]+=(?:\d{1,12}|"[^"\\,]{1,80}"))+))$/), sg = h('signature').match(/^sig1=:([A-Za-z0-9+\/]{86}==):$/);
  if(!si || !sg) return false;
  const p = {}; let twice = false;
  for(const [, n, v] of si[2].matchAll(/;([a-z]+)=("[^"]*"|\d+)/g)){ if(n in p) twice = true; p[n] = v; }
  const text = (n)=>/^"/.test(p[n] || '') ? p[n].slice(1, -1) : '', num = (n)=>/^\d+$/.test(p[n] || '') ? +p[n] : NaN;
  const now = Date.now() / 1000, made = num('created'), till = num('expires'), nonce = text('nonce');
  if(twice || !only(p, ['created', 'expires', 'nonce', 'keyid', 'alg']) || text('keyid') !== PEER.keyid || text('alg') !== 'ed25519' || !UUID4.test(nonce)) return false;
  if(!(made <= now + 5 && now < till && till > made && till <= made + 60)) return false;
  if(!(await crypto.subtle.verify({ name: 'Ed25519' }, k.pub, un64(sg[1]), new TextEncoder().encode(sigBase(site(env) + path, h('content-digest'), si[1]))))) return false;
  await tables(env.DB);
  if(Math.random() < 0.05) await env.DB.prepare('DELETE FROM fed_nonce WHERE exp < ?').bind(Math.floor(now) - 60).run();
  // one atomic step: the same message a second time finds its number taken
  return !!(await env.DB.prepare('INSERT INTO fed_nonce (k, exp) VALUES (?, ?) ON CONFLICT (k) DO NOTHING RETURNING k').bind(PEER.keyid + '|' + nonce, till).first());
}
const sigBase = (uri, dig, params)=>`"@method": POST\n"@target-uri": ${uri}\n"content-type": application/json\n"content-digest": ${dig}\n"@signature-params": ${params}`;

export async function onFedPost(req, env, path, underLimit){
  const sub = path.slice(BASE.length), k = await fedKeys(env);
  if(!isPath(sub) || !k.ok) return out({ error: 'not_found' }, 404);
  try{
    const bytes = await readBody(req, BIG_PATHS.includes(sub) ? BIG_BODY : MAX_BODY);
    if(!bytes) return out({ error: 'size' }, 400);
    if(!(await genuine(req, env, path, bytes, k))) return out({ error: 'signature' }, 403);
    if(!(await underLimit(env.DB, 'fedin', 30000))) return out({ error: 'limit' }, 429, { 'retry-after': '3600' });
    let d; try{ d = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }catch(e){ return out({ error: 'json' }, 400); }
    if(sub === '/public/comments' || sub === '/public/comment'){
      if(!d || typeof d.actor !== 'string' || !THEIRS.test(d.actor)) return out({ error: 'actor' }, 403);
      if(typeof d.publicId !== 'string' || !PUB_RE.test(d.publicId) || ['handle', 'requestId', 'deckId'].some(key=>key in d))
        return out({ error: 'fields' }, 400);
      // Resolve the publication locally on each signed read and write.
      const { publicId, ...action } = d, row = await publicRow(env.DB, publicId);
      const x = row && await player(env.DB, row.pid);
      const entry = x && (x.p.decks || []).find(q=>q && q.id === row.deck && q.v === 'public' && DECK_ID.test(q.id));
      const rec = entry && await kvStore(env.DB, 'prof').get('pd:' + row.pid + ':' + row.deck, { type: 'json' });
      if(!rec || !rec.d) return out({ error: 'not_found' }, 404);
      const edge = await active(env.DB, row.pid, d.actor);
      const link = edge && edge.st === 'accepted' ? edge : { name: '' };   // 4.118: a visitor who likes sends no name
      const input = { ...action, handle: row.pid + '@deckhand', requestId: null, deckId: row.deck };
      const r = await onFarComment(env, sub === '/public/comment' ? '/players/comment' : '/players/comments',
        input, row.pid, x, link, [entry], underLimit, publicId);
      return out(r.o, r.s || 200, r.s === 429 ? { 'retry-after': '60' } : null);
    }
    const mine = d && OURS.exec(String(d.handle || ''));
    if(!mine || typeof d.handle !== 'string') return out({ error: 'handle' }, 400);
    if(sub === '/players/lookup'){
      if(!only(d, ['handle'])) return out({ error: 'fields' }, 400);
      const x = await player(env.DB, mine[1]);
      return out({ player: x ? { handle: d.handle, name: x.name } : null });
    }
    if(typeof d.actor !== 'string' || typeof d.requestId !== 'string' || !UUID4.test(d.requestId)) return out({ error: 'fields' }, 400);
    if(!THEIRS.test(d.actor)) return out({ error: 'actor' }, 403);
    if(sub === '/players/profile'){
      const v2 = Object.prototype.hasOwnProperty.call(d, 'version');
      if(v2 ? d.version !== 2 || !only(d, ['actor', 'handle', 'requestId', 'version']) : !only(d, ['actor', 'handle', 'requestId'])) return out({ error: 'fields' }, 400);
      const e = await byId(env.DB, d.requestId), x = e && e.st === 'accepted' && e.pid === mine[1] && e.other === d.actor ? await player(env.DB, mine[1]) : null;
      if(!x) return out({ error: 'friendship' }, 403);
      return out({ player: { handle: d.handle, name: x.name, joined: Math.max(1, Math.floor(x.t / 86400000) * 86400000), avatarId: CARD_ID.test(x.p.av || '') ? x.p.av : null, ...(v2 ? { bannerId: CARD_ID.test(x.p.ban || '') ? x.p.ban : null, ...await presence(env.DB, mine[1], x.p) } : {}) } });
    }
    if(sub === '/players/decks' || sub === '/players/deck'){
      const one = sub === '/players/deck';
      if(!only(d, ['actor', 'handle', 'requestId'].concat(one ? 'deckId' : [])) || (one && !(typeof d.deckId === 'string' && DECK_ID.test(d.deckId)))) return out({ error: 'fields' }, 400);
      const e = await byId(env.DB, d.requestId), x = e && e.st === 'accepted' && e.pid === mine[1] && e.other === d.actor ? await player(env.DB, mine[1]) : null;
      if(!x) return out({ error: 'friendship' }, 403);
      const mayS = (x.p.decks || []).filter(q=>q && (q.v === 'friends' || q.v === 'public') && DECK_ID.test(q.id || ''));
      // Preserve the strict decks-v1 response unless the authenticated peer opts in.
      const prefer = req.headers.get('prefer');
      if(!one){
        const decks = mayS.map(q=>{
          const row = deckLine(q);
          if(prefer === 'include="shareType"') row.shareType = q.v;
          return row;
        });
        return out({ decks: decks.sort((a, b)=>(b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, MAX_LIST) });
      }
      const entry = mayS.find(q=>q.id === d.deckId);
      const rec = entry ? await kvStore(env.DB, 'prof').get('pd:' + mine[1] + ':' + d.deckId, { type: 'json' }) : null;
      const s = rec && rec.d ? toSnapshot({ ...rec.d, t: rec.t }, '', true) : null;
      if(s && entry && prefer === 'include="bracket"') s.bracket = deckLine(entry).bracket;
      return s && s.cards.reduce((a, c)=>a + c.quantity, 0) <= MAX_CARDS ? out({ ...s, description: s.description || '' }) : out({ error: 'not_found' }, 404);   // missing, private or someone else's: the same answer
    }
    if(LIST_PATHS.includes(sub)){   // 4.117
      const e = await byId(env.DB, d.requestId), x = e && e.st === 'accepted' && e.pid === mine[1] && e.other === d.actor ? await player(env.DB, mine[1]) : null;
      if(!x) return out({ error: 'friendship' }, 403);
      const r = await onFarList(env, sub, d, mine[1], x);
      return out(r.o, r.s || 200);
    }
    if(TRADE_PATHS.includes(sub)){   // 4.129
      const e = await byId(env.DB, d.requestId), x = e && e.st === 'accepted' && e.pid === mine[1] && e.other === d.actor ? await player(env.DB, mine[1]) : null;
      if(!x) return out({ error: 'friendship' }, 403);
      const r = await onFarTrade(env, sub, d, mine[1], x, underLimit);
      return out(r.o, r.s || 200, r.s === 429 ? { 'retry-after': '3600' } : null);
    }
    if(CM_PATHS.includes(sub)){   // 4.116
      const e = await byId(env.DB, d.requestId), x = e && e.st === 'accepted' && e.pid === mine[1] && e.other === d.actor ? await player(env.DB, mine[1]) : null;
      if(!x) return out({ error: 'friendship' }, 403);
      const r = await onFarComment(env, sub, d, mine[1], x, e, (x.p.decks || []).filter(q=>q && (q.v === 'friends' || q.v === 'public') && DECK_ID.test(q.id || '')), underLimit);
      return out(r.o, r.s || 200, r.s === 429 ? { 'retry-after': '60' } : null);
    }
    const keys = ['op', 'requestId', 'actor', 'handle'];
    if(!(d.op === 'request' ? only(d, keys.concat('name')) && okName(d.name) : (d.op === 'accept' || d.op === 'remove') && only(d, keys))) return out({ error: 'fields' }, 400);
    for(let i = 0; i < 3; i++){ try{ const r = await receive(env.DB, d, mine[1]); return out(r.o, r.s || 200, r.s === 429 ? { 'retry-after': '3600' } : null); }catch(e){ if(i === 2 || !/UNIQUE/i.test(String(e && e.message))) throw e; } }   // two at the same moment: look again
  }catch(e){ console.log('federation', sub, String(e && e.name || e)); return out({ error: 'unavailable' }, 503); }
}
/* one deck in the list; null = not known */
function deckLine(q){
  const t = (v, n)=>String(v || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n), lead = [q.cmdr, q.c2].map(v=>t(v, 250)).filter(Boolean);
  const ci = 'WUBRG'.split('').filter(c=>String(q.ci || '').includes(c)).join(''), art = (String(q.img || '').match(/^https:\/\/cards\.scryfall\.io\/.*\/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\./) || [])[1];
  return { id: q.id, name: t(q.n, 250) || null, format: t(q.fmt, 64).toLowerCase() || null, commanders: lead, colors: ci || (lead.length ? '' : null), bracket: [1, 2, 3, 4, 5].includes(q.b) ? q.b : null, artworkId: art || null, updatedAt: q.t > 0 ? Math.floor(q.t) : null };
}
/* 4.129: open trades end with the friendship, unless they are friends under another number */
const gone = async (db, pid, other)=>{ if(!(await active(db, pid, other))) await endTrades(db, pid, other); };
async function receive(db, d, pid){
  const say = (state)=>({ o: { requestId: d.requestId, state } });
  const e = await byId(db, d.requestId);
  if(e && (e.pid !== pid || e.other !== d.actor)) return { s: 409, o: { error: 'participants' } };
  if(d.op === 'remove'){ await db.batch(e ? closing(db, e.id) : [tomb(db, d.requestId, pid, d.actor, 'in')]); if(e){ await forgetFar(db, pid, d.actor); await gone(db, pid, d.actor); } return say('removed'); }
  if(e && e.st === 'removed') return say('removed');
  if(d.op === 'accept'){
    if(!e) return { s: 409, o: { error: 'unknown' } };
    if(e.dir !== 'out') return { s: 403, o: { error: 'recipient' } };   // only who was asked can say yes
    const now = await db.prepare("UPDATE fed_link SET st = 'accepted', t = ? WHERE id = ? AND st = 'pending' RETURNING name").bind(Date.now(), e.id).first();
    if(now) await tell(db, pid, (await player(db, pid) || {}).p, { k: 'friend', from: e.other, name: e.name });
    return say(((await byId(db, e.id)) || {}).st || 'removed');
  }
  if(e) return e.dir === 'in' ? say(e.st) : { s: 409, o: { error: 'participants' } };
  const x = await player(db, pid);
  if(!x) return { s: 404, o: { error: 'player' } };
  const cur = await active(db, pid, d.actor);
  // one link per pair: what is there wins; of two that crossed the smaller number
  if(cur && (cur.st === 'accepted' || cur.dir === 'in' || cur.id < d.requestId)){ await tomb(db, d.requestId, pid, d.actor, 'in').run(); return say('removed'); }
  if(!cur && (await db.prepare("SELECT COUNT(*) AS n FROM fed_link WHERE pid = ? AND st = 'pending' AND dir = 'in'").bind(pid).first()).n >= MAX_OPEN) return { s: 429, o: { error: 'limit' } };
  const quiet = await db.prepare("SELECT 1 AS n FROM fed_link WHERE pid = ? AND other = ? AND st = 'removed' AND dir = 'in' AND t > ? LIMIT 1").bind(pid, d.actor, Date.now() - 7 * 86400000).first();
  await db.batch((cur ? closing(db, cur.id) : []).concat([db.prepare("INSERT INTO fed_link (id, pid, other, name, dir, st, t) VALUES (?, ?, ?, ?, 'in', 'pending', ?)").bind(d.requestId, pid, d.actor, d.name, Date.now())]));
  if(!quiet) await tell(db, pid, x.p, { k: 'freq', from: d.actor, name: d.name, x: 'Vriendschapsverzoek \u00b7 Friend request' });   // declined less than a week ago: no second ring
  return say('pending');
}

/* ---------- what we send ---------- */
async function answer(r, max){
  try{
    if((r.status !== 200 && r.status !== 409) || !/^application\/json\b/i.test(r.headers.get('content-type') || '')){ try{ await r.body?.cancel(); }catch(e){} return null; }
    const bytes = await readBody({ headers: r.headers, body: r.body }, max);
    return bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
  }catch(e){ return null; }
}
async function signed(env, sub, data){
  const k = await fedKeys(env), body = new TextEncoder().encode(JSON.stringify(data)), url = 'https://' + PEER.host + BASE + sub, dig = await digest(body);
  const t = Math.floor(Date.now() / 1000) - 3, params = `${FIELDS};created=${t};expires=${t + 60};nonce="${crypto.randomUUID()}";keyid="${KEYID}";alg="ed25519"`;
  const sig = b64(await crypto.subtle.sign({ name: 'Ed25519' }, k.priv, new TextEncoder().encode(sigBase(url, dig, params))));
  return { url, init: { method: 'POST', redirect: 'manual', body, headers: { 'content-type': 'application/json', accept: 'application/json', 'content-digest': dig, 'signature-input': 'sig1=' + params, signature: 'sig1=:' + sig + ':' } } };
}
const go = async (q, max)=>{ try{ const r = await fetch(q.url, { ...q.init, signal: AbortSignal.timeout(WAIT) }); return { s: r.status, ra: +r.headers.get('retry-after') || 0, j: await answer(r, max) }; }catch(e){ return { s: 0, ra: 0, j: null }; } };
export const post = async (env, sub, data, max)=>go(await signed(env, sub, data), max);
let info = { t: 0, caps: null, why: '' };
export async function peerCaps(wait){
  if(Date.now() - info.t < 60000) return info.caps;
  let caps = null, why = '';
  try{ const r = await fetch('https://' + PEER.host + BASE + '/info', { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(wait || WAIT) }), s = r.status, j = await answer(r);
    if(j && j.server === PEER.host && j.version === 1 && Array.isArray(j.capabilities)) caps = j.capabilities; else why = s === 200 ? 'form' : String(s); }catch(e){ why = e && e.name === 'TimeoutError' ? 'slow' : 'net'; }
  info = { t: Date.now(), caps, why };   // why: only for the maker's check
  return caps;
}
const usable = async (env, cap)=>(await fedKeys(env)).ok && ((await peerCaps()) || []).includes(cap);

/* undefined = could not ask, null = nobody */
async function lookup(env, handle){
  if(!(await usable(env, 'friends-v1'))) return undefined;
  const r = await post(env, '/players/lookup', { handle });
  if(r.s !== 200 || !r.j || !only(r.j, ['player'])) return undefined;
  if(r.j.player === null) return null;
  return only(r.j.player, ['handle', 'name']) && r.j.player.handle === handle && okName(r.j.player.name) ? r.j.player : undefined;
}
/* send what is waiting: in order per pair, each at most once at a time */
export async function fedFlush(env, pid, other){
  if(!(await fedKeys(env)).ok) return;
  const db = env.DB; await tables(db);
  for(let i = 0; i < 6; i++){
    const now = Date.now(), one = pid ? ' AND pid = ? AND other = ?' : '';
    const e = await db.prepare(`UPDATE fed_out SET next = ?, tries = tries + 1 WHERE seq = (SELECT seq FROM fed_out WHERE next <= ?${one} AND seq IN (SELECT MIN(seq) FROM fed_out GROUP BY pid, other) ORDER BY seq LIMIT 1) AND next <= ? RETURNING *`).bind(now + 30000, now, ...(pid ? [pid, other] : []), now).first();
    if(!e) return;
    const ev = { op: e.op, requestId: e.id, actor: e.pid + '@deckhand', handle: e.other }; if(e.op === 'request') ev.name = e.name;
    const r = (await usable(env, 'friends-v1')) ? await post(env, '/friendships', ev) : { s: 0, ra: 0, j: null };
    const st = r.s === 200 && r.j && only(r.j, ['requestId', 'state']) && r.j.requestId === e.id ? r.j.state : '';
    const good = st === 'removed' || (st === 'accepted' && e.op !== 'remove') || (st === 'pending' && e.op === 'request');
    const done = db.prepare('DELETE FROM fed_out WHERE seq = ?').bind(e.seq);
    if(good) await db.batch([done].concat(st === 'removed' ? closing(db, e.id) : []));   // a receipt can close, never make a friendship
    else if(r.s === 404 || r.s === 409) await db.batch([done].concat(closing(db, e.id)));
    else if(r.s === 400 || r.s === 403){ await db.prepare('UPDATE fed_out SET next = ?, err = ? WHERE seq = ?').bind(STOP, r.s, e.seq).run(); console.log('federation: refused', r.s, e.op); }   // stops until the maker's check is green again
    else { await db.prepare('UPDATE fed_out SET next = ? WHERE seq = ?').bind(now + Math.max(r.ra * 1000, Math.min(6 * 3600000, 30000 * 2 ** Math.min(e.tries, 12))) + Math.floor(Math.random() * 10000), e.seq).run(); if(pid || r.s === 0) return; }
    if((good && st === 'removed') || (!good && (r.s === 404 || r.s === 409))){ await forgetFar(db, e.pid, e.other); await gone(db, e.pid, e.other); }   // 4.116
  }
}
/* now and then, after someone's request was answered: try what still waits */
let kicked = 0;
export function fedKick(env, ctx){
  if(!env.FED_PRIVATE_KEY || !ctx || !ctx.waitUntil || Date.now() - kicked < 30000) return;
  kicked = Date.now();
  ctx.waitUntil(fedFlush(env).then(()=>flushNotes(env)).then(()=>flushTrades(env)).then(()=>pushFlush(env)).catch(e=>console.log('federation flush', String(e && e.name || e))));
}

/* ---------- for our own players (called by profiles.js) ---------- */
/* q as typed -> the far address to ask about, or '' (names never leave) */
export function farQuery(q){ const m = String(q || '').trim().replace(/^@/, '').match(/^(mage-[0-9a-f]{12})(?:@(mtgdeckhand(?:\.com)?))?$/i); return m ? { handle: m[1].toLowerCase() + '@' + PEER.alias, only: !!m[2] } : null; }
export const stOf = (e)=>!e ? '' : e.st === 'accepted' ? 'friend' : e.dir;
export async function fedFind(env, pid, handle){
  if(!(await fedKeys(env)).ok) return { off: 1 };
  const p = await lookup(env, handle);
  if(p === undefined) return { down: PEER.host };
  if(!p) return { people: [] };
  await tables(env.DB);
  return { people: [{ pid: handle, handle, name: p.name, far: PEER.host, st: stOf(await active(env.DB, pid, handle)) }] };
}
export async function fedAct(env, pid, op, other, myName, underLimit){
  const db = env.DB; if(!THEIRS.test(other)) return { error: 'id' };
  if(!(await fedKeys(env)).ok) return { error: 'peer' };
  await tables(db);
  let cur = await active(db, pid, other);
  if(op === 'request' && cur && cur.st === 'pending' && cur.dir === 'in') op = 'accept';
  if(op === 'request'){
    if(cur) return { st: stOf(cur) };
    if((await db.prepare("SELECT COUNT(*) AS n FROM fed_link WHERE pid = ? AND st <> 'removed'").bind(pid).first()).n >= MAX_LINKS) return { error: 'full' };
    if(!(await underLimit(db, 'pr|' + pid, 50))) return { error: 'limit' };
    const p = await lookup(env, other), me = await player(db, pid);
    if(p === undefined) return { error: 'peer' };
    if(!p || !me) return { error: 'gone' };
    const id = crypto.randomUUID();
    try{ await db.batch([
      db.prepare("INSERT INTO fed_link (id, pid, other, name, dir, st, t) VALUES (?, ?, ?, ?, 'out', 'pending', ?)").bind(id, pid, other, p.name, Date.now()),
      db.prepare("INSERT INTO fed_out (id, op, pid, other, name) VALUES (?, 'request', ?, ?, ?)").bind(id, pid, other, me.name)
    ]); }catch(e){ if(!/UNIQUE/i.test(String(e && e.message))) throw e; }   // two taps: the first one stands
  } else if(op === 'accept'){
    if(cur && cur.st === 'accepted') return { st: 'friend', name: cur.name };
    if(!cur || cur.dir !== 'in') return { error: 'gone' };
    await db.batch([
      db.prepare("UPDATE fed_link SET st = 'accepted', t = ? WHERE id = ? AND st = 'pending' AND dir = 'in'").bind(Date.now(), cur.id),
      db.prepare("INSERT INTO fed_out (id, op, pid, other) SELECT id, 'accept', pid, other FROM fed_link WHERE id = ? AND st = 'accepted' AND dir = 'in' ON CONFLICT DO NOTHING").bind(cur.id)
    ]);
  } else {
    if(!cur) return { st: '' };
    await db.batch(closing(db, cur.id).concat([db.prepare("INSERT INTO fed_out (id, op, pid, other) VALUES (?, 'remove', ?, ?) ON CONFLICT DO NOTHING").bind(cur.id, pid, other)]));
    await forgetFar(db, pid, other); await gone(db, pid, other);   // 4.116
  }
  await fedFlush(env, pid, other);
  cur = await active(db, pid, other);
  return op === 'remove' ? { st: '' } : cur ? { st: stOf(cur), name: cur.name } : { error: 'gone' };
}
export async function fedList(env, pid){
  const o = { on: 0, host: PEER.host, friends: [], inc: [], out: [] };
  if(!env.DB || !(env.FED_PRIVATE_KEY && (await fedKeys(env)).ok)) return o;
  o.on = 1; await tables(env.DB);
  for(const e of (await env.DB.prepare("SELECT l.*, (SELECT COUNT(*) FROM fed_out o WHERE o.id = l.id) AS wait FROM fed_link l WHERE pid = ? AND st <> 'removed' ORDER BY t DESC LIMIT 200").bind(pid).all()).results || [])
    o[e.st === 'accepted' ? 'friends' : e.dir === 'in' ? 'inc' : 'out'].push(Object.assign({ pid: e.other, name: e.name, t: e.t, far: PEER.host }, e.wait ? { wait: 1 } : {}, e.joined ? { joined: e.joined } : {}, e.av ? { av: e.av } : {}, e.ban ? { ban: e.ban } : {}));
  return o;
}
/* The profile of a far friend. Name, picture and banner are kept; when they
   were here and what they do only stays in this Worker's memory, per
   friendship (a new one starts empty), and is asked again after 25 seconds. */
const NOW_MS = 25000, near = new Map(); let hold = 0; export const busy = ()=>Date.now() < hold;
async function askProfile(env, e, v2){
  const r = await post(env, '/players/profile', { actor: e.pid + '@deckhand', handle: e.other, requestId: e.id, ...(v2 ? { version: 2 } : {}) }), p = r.j && only(r.j, ['player']) && r.j.player, was = near.get(e.id) || {};
  if(r.s === 429) hold = Date.now() + Math.max(30000, Math.min(3600000, r.ra * 1000));
  if(near.size > 2000) near.clear();
  near.set(e.id, { t: Date.now(), seen: was.seen || 0, act: was.act || '' });   // no answer: the last one stands, it ages by itself
  const two = v2 && only(p, ['handle', 'name', 'joined', 'avatarId', 'bannerId', 'seen', 'activity']), pic = (x)=>x === null || CARD_ID.test(x);
  if(r.s !== 200 || !p || !(two || only(p, ['handle', 'name', 'joined', 'avatarId'])) || p.handle !== e.other || !okName(p.name) || !(Number.isInteger(p.joined) && p.joined > 0) || !pic(p.avatarId)) return null;
  if(two && (!pic(p.bannerId) || !(p.seen === null || (Number.isInteger(p.seen) && p.seen > 0)))) return null;
  const n = { name: p.name, joined: p.joined, av: p.avatarId || '', ban: two ? p.bannerId || '' : e.ban || '' };
  near.set(e.id, { t: Date.now(), seen: two && p.seen ? Math.min(p.seen, Date.now()) : 0, act: two && Object.prototype.hasOwnProperty.call(HEAR, String(p.activity)) ? HEAR[p.activity] : '' });
  if(Date.now() - e.pt >= 3600000 || ['name', 'joined', 'av', 'ban'].some(k=>n[k] !== e[k])) await env.DB.prepare("UPDATE fed_link SET name = ?, joined = ?, av = ?, ban = ?, pt = ? WHERE id = ? AND st = 'accepted'").bind(n.name, n.joined, n.av, n.ban, Date.now(), e.id).run();
  return n;
}
export async function fedProfile(env, pid, other){
  if(!THEIRS.test(other) || !(await fedKeys(env)).ok) return { error: 'peer' };
  const db = env.DB; await tables(db);
  const e = await active(db, pid, other); if(!e || e.st !== 'accepted') return { error: 'friend' };
  const show = (x)=>{ const m = near.get(e.id); return { name: x.name, joined: x.joined, av: x.av, ban: x.ban || '', ...(m ? { seen: m.seen, act: m.act } : {}) }; };
  const v2 = await usable(env, 'profiles-v2'), m = near.get(e.id);
  if((v2 ? Date.now() - ((m && m.t) || 0) < NOW_MS : Date.now() - e.pt < 3600000 || !(await usable(env, 'profiles-v1'))) || Date.now() < hold) return show(e);
  const n = await askProfile(env, e, v2);
  return n ? show(n) : { ...show(e), old: 1 };
}
/* who of the far friends is here: a dozen at a time, the ones asked longest ago first */
export async function fedSeen(env, pid){
  const o = { on: {}, act: {} };
  if(!env.DB || !env.FED_PRIVATE_KEY || !(await fedKeys(env)).ok) return o;
  await tables(env.DB);
  const all = (await env.DB.prepare("SELECT * FROM fed_link WHERE pid = ? AND st = 'accepted' LIMIT 100").bind(pid).all()).results || [], age = (e)=>(near.get(e.id) || { t: 0 }).t;
  if(!all.length || !(await usable(env, 'profiles-v2'))) return o;
  if(Date.now() >= hold) await Promise.all(all.filter(e=>Date.now() - age(e) >= NOW_MS).sort((a, b)=>age(a) - age(b)).slice(0, 12).map(e=>askProfile(env, e, true).catch(()=>null)));
  for(const e of all){ const m = near.get(e.id); if(m){ o.on[e.other] = m.seen; o.act[e.other] = m.act; } }
  return o;
}
/* 4.128, invites-v1 (offered to the other side): tell a friend there about a
   draft here. Only who asks and the link of its page go along. Nothing is sent
   until that server says it takes them. '' = try again later, 'no' = never. */
export async function fedInvite(env, pid, other, inviteId, url, kind = 'draft'){   // 4.139: or 'playgroup'
  if(!THEIRS.test(other) || Date.now() < hold || !(await usable(env, 'friends-v1')) || !((await peerCaps()) || []).includes('invites-v1')) return '';
  await tables(env.DB);
  const e = await active(env.DB, pid, other); if(!e || e.st !== 'accepted') return 'no';
  const r = await post(env, '/players/invite', { ...ask3(e), inviteId, kind, url }); slow(r);
  if(r.s === 200 && r.j && only(r.j, ['inviteId']) && r.j.inviteId === inviteId) return 'sent';
  return [400, 403, 404].includes(r.s) ? 'no' : '';
}
/* ---------- 4.103: the decks a far friend shares ----------
   Lists stay in this Worker's memory, per friendship, five minutes at most;
   a deck itself is asked for every time it opens. Nothing goes to the
   database. An outage is told as one, never as "no decks". */
const lists = new Map(), LIST_MS = 60000, KEEP_MS = 300000;
export const ask3 = (e)=>({ actor: e.pid + '@deckhand', handle: e.other, requestId: e.id });
export const slow = (r)=>{ if(r.s === 429) hold = Date.now() + Math.max(30000, Math.min(3600000, r.ra * 1000)); };
function readList(j){
  if(!only(j, ['decks']) || !Array.isArray(j.decks) || j.decks.length > MAX_LIST) return null;
  const txt = (v, n)=>v === null || (typeof v === 'string' && v.length > 0 && v.length <= n), a = [];
  for(const d of j.decks){
    if(!only(d, ['id', 'name', 'format', 'commanders', 'colors', 'bracket', 'artworkId', 'updatedAt']) || !DECK_ID.test(typeof d.id === 'string' ? d.id : '') || !txt(d.name, 250) || !txt(d.format, 64)) return null;
    if(!(d.commanders === null || (Array.isArray(d.commanders) && d.commanders.length <= 2 && d.commanders.every(n=>n !== null && txt(n, 250)))) || !(d.colors === null || (typeof d.colors === 'string' && /^W?U?B?R?G?$/.test(d.colors)))) return null;
    if(!(d.bracket === null || [1, 2, 3, 4, 5].includes(d.bracket)) || !(d.artworkId === null || (typeof d.artworkId === 'string' && CARD_ID.test(d.artworkId.toLowerCase()))) || !(d.updatedAt === null || (Number.isInteger(d.updatedAt) && d.updatedAt >= 0 && d.updatedAt <= STOP))) return null;
    a.push({ id: d.id, n: d.name || '', fmt: d.format || '', cmdr: (d.commanders || []).join(' / '), lead: (d.commanders || [])[0] || '', ci: d.colors || '', b: d.bracket || 0, art: (d.artworkId || '').toLowerCase(), t: d.updatedAt || 0 });
  }
  return a;
}
const kept = (e)=>{ const m = lists.get(e.id); return m && Date.now() - m.t < KEEP_MS ? { decks: m.decks, age: Date.now() - m.t } : null; };
async function askList(env, e){
  const m = lists.get(e.id), old = kept(e);
  if(m && Date.now() - m.t < LIST_MS) return { decks: m.decks, age: Date.now() - m.t };
  if(Date.now() < hold) return old || { error: 'down' };
  const r = await post(env, '/players/decks', ask3(e), MAX_REPLY); slow(r);
  if(r.s === 403){ lists.delete(e.id); return { error: 'friend' }; }
  const a = r.s === 200 ? readList(r.j) : null;
  if(!a) return old || { error: 'down' };
  if(lists.size > 300) lists.clear();
  lists.set(e.id, { t: Date.now(), decks: a });
  return { decks: a, age: 0 };
}
/* what stands in the way before anything is asked (kept: with its age, so the app keeps to the same five minutes) */
async function deckStop(env){ const c = await peerCaps(); return !c ? 'down' : c.includes('friends-v1') && c.includes('decks-v1') ? '' : 'off'; }
/* one far friend, or all of them (a dozen at a time; more: ask again) */
export async function fedDecks(env, pid, other){
  if(!(await fedKeys(env)).ok) return { error: 'peer' };
  const db = env.DB; await tables(db);
  const mine = async ()=>((await db.prepare("SELECT * FROM fed_link WHERE pid = ? AND st = 'accepted' LIMIT 100").bind(pid).all()).results || []).filter(e=>!other || e.other === other);
  const all = await mine(), o = { lists: {}, more: 0 }; if(!all.length) return o;
  const stop = await deckStop(env), fresh = (e)=>{ const m = lists.get(e.id); return !!m && Date.now() - m.t < LIST_MS; };
  if(stop){ for(const e of all) o.lists[e.other] = (stop === 'down' && kept(e)) || { error: stop }; return o; }
  const todo = all.filter(e=>!fresh(e)), now = all.filter(fresh).concat(todo.slice(0, 12)); o.more = todo.length > 12 ? 1 : 0;
  const got = await Promise.all(now.map(e=>askList(env, e).catch(()=>({ error: 'down' }))));
  const still = new Set((await mine()).map(e=>e.id));   // ended in the meantime: nothing is shown
  now.forEach((e, i)=>{ if(still.has(e.id)) o.lists[e.other] = got[i]; else lists.delete(e.id); });
  return o;
}
export async function fedDeck(env, pid, other, id){
  if(!THEIRS.test(other) || !DECK_ID.test(id)) return { error: 'id' };
  if(!(await fedKeys(env)).ok) return { error: 'peer' };
  const db = env.DB; await tables(db);
  const e = await active(db, pid, other); if(!e || e.st !== 'accepted') return { error: 'friend' };
  const stop = await deckStop(env); if(stop || Date.now() < hold) return { error: stop || 'down' };
  const r = await post(env, '/players/deck', { ...ask3(e), deckId: id }, MAX_REPLY); slow(r);
  if(r.s === 403){ lists.delete(e.id); return { error: 'friend' }; }
  if(r.s === 404){ const m = lists.get(e.id); if(m) m.decks = m.decks.filter(x=>x.id !== id); return { error: 'gone' }; }
  const s = r.s === 200 && r.j && typeof r.j.description === 'string' ? cleanSnapshot(r.j) : null;
  if(!s || r.j.cards.reduce((a, c)=>a + (+(c && c.quantity) || 0), 0) > MAX_CARDS) return { error: 'down' };
  const again = await byId(db, e.id); if(!again || again.st !== 'accepted') return { error: 'friend' };
  return { deck: s, server: PEER.host, cm: ((await peerCaps()) || []).includes('comments-v1') ? 1 : 0 };   // cm: it takes comments (4.116)
}
/* the account goes: every link closes, and the other side hears it later even though the account is gone */
export async function fedForget(db, pid){
  await tables(db); await forgetNotes(db, pid); await forgetTrades(db, pid);
  await db.batch([
    db.prepare("DELETE FROM fed_out WHERE pid = ? AND op <> 'remove'").bind(pid),
    db.prepare("INSERT INTO fed_out (id, op, pid, other) SELECT id, 'remove', pid, other FROM fed_link WHERE pid = ? AND st <> 'removed' ON CONFLICT DO NOTHING").bind(pid),
    db.prepare("UPDATE fed_link SET st = 'removed', name = '', av = '', ban = '', joined = 0, pt = 0, t = ? WHERE pid = ? AND st <> 'removed'").bind(Date.now(), pid)
  ]);
}
/* the maker's check: keys, their fingerprints, a signed question about nobody, and the same one again */
export async function fedCheck(env){
  const k = await fedKeys(env), r = { set: k.set, ok: false, own: k.priv ? k.own : '', peer: k.pub ? k.peer : '', host: PEER.host };
  if(!k.ok){ r.step = !k.set[0] || !k.set[1] ? 'missing' : k.own && k.own === k.peer ? 'same' : 'bad'; return r; }
  info.t = 0; const caps = await peerCaps(6000); r.caps = caps;
  if(!caps){ r.step = 'down'; r.why = info.why; return r; }
  if(!caps.includes('friends-v1')){ r.step = 'caps'; return r; }
  const q = await signed(env, '/players/lookup', { handle: 'mage-000000000000@' + PEER.alias }), a = await go(q), b = a.s === 200 ? await go(q) : { s: 0 };
  r.first = a.s; r.again = b.s; r.ok = a.s === 200 && b.s === 403; r.step = r.ok ? 'ok' : a.s === 200 ? 'replay' : 'refused';
  await tables(env.DB);
  if(r.ok){ await env.DB.prepare('UPDATE fed_out SET next = 0, tries = 0, err = 0').run(); await fedFlush(env); }
  r.wait = (await env.DB.prepare('SELECT COUNT(*) AS n FROM fed_out').first()).n;
  return r;
}
