/* Deckhand 3.38: profiles shared between friends -- without accounts.
   Every user has a secret profile key (it travels with their sync code to
   their own devices). The profile id is a hash of that key, so only the key
   holder can change the profile. A user marks decks "public"; the app sends
   those decks here. Sharing works by invitation: an invite code, opened by a
   friend, makes the two profiles friends both ways. A friend can then read
   the other's public decks (list, stats, deck log) -- nobody else can.

   POST /api/profile { key, action, ... }
     me                         -> { pid, name, friends:[{pid,name,n,t}] }
     publish { name, decks:[{ id, n, cmdr, img, fmt, ci, h, snap? }] }
     invite                     -> { code }          (14 days, many uses)
     accept { code }            -> { friend:{pid,name} }
     friends                    -> { friends:[{ pid, name, t, decks:[...] }] }
     deck { pid, id }           -> { deck }          (only for friends)
     unfriend { pid }           -> {}
   3.39 (part 2): likes, comments and notifications
     social { pid, id }         -> { likes, liked, likers, comments }   (friends and owner)
     like { pid, id, on }       -> { likes, liked }
     comment { pid, id, x }     -> { comment }
     uncomment { pid, id, cid } -> {}          (its writer or the deck's owner)
     inbox { since }            -> { events:[{ n, k, from, name, deck, dn, x, t }], last, prefs }
     prefs { prefs:{ new, upd, like, cmt, trd } }
   Events: new (a friend's new public deck), upd (a friend changed a deck --
   at most once a day per deck, and only when its cards changed), like, cmt
   (a comment on your deck), re (a comment after yours), friend (someone
   accepted your invite). Each person picks which kinds they want.
   3.40: playgroups -- a group of people who all see each other's public
   decks, joined through one invite link (/d/G<code>).
     gcreate { name }           -> { group }
     ginvite { gid }            -> { code }          (60 days, many uses)
     gpeek { code }             -> { name, owner, n, member }
     gjoin { code }             -> { group }
     gleave { gid }             -> {}
     grename { gid, name }      -> {}                (the one who made it)
     groups                     -> { groups:[{ gid, name, mine, members:[{ pid, name, n, t, me }] }] }
   "friends" also lists the people you only know through a group (via:'g').
   3.41: games played together. The phone that ran the life counter posts
   the game once; every player linked to a profile sees it.
     gpost { game:{ id, t, fmt, dur, rounds, players:[{ pid, name, cmdr, art, place, win, first }], kind?, gw?, name?, f? }, quiet? }
     4.127: f is the whole game (turns, damage, times) as text; everyone in it
     fetches it with gfull { since } -> { items:[...], to, more }, so all of
     them have the same standings. The one who posts need not have played.
                                -> { key }           (you must be one of the players)
     gdel { id }                -> {}                (the one who posted it)
     games { pid? | gid? }      -> { games:[...] }   (yours, yours with one friend, or a group's)
   Event: game (someone logged a game you played in).
   3.42: a friend's decks show in their own folders. publish also takes
     folders:[{ id, n, icon, p }]   (p = parent: a folder id, a format folder
                                     id "__fmt__:<fmt>", or "" for the top)
     fmts:{ <fmt>:{ n, icon } }      (own names and icons of format folders)
   and each deck its folder f; "friends" hands them on.
   4.0: things between two people -- a loan, a trade proposal, a change
   proposed for someone's deck (co-builder) and a deck challenge.
     xnew { k: lend|trade|sug|chal, to, data } -> { item }
     xnew { ..., re: xid }     (4.120: a counter-offer: takes the place of the request it answers)
     xcut { xid, side: want|give, i, n } -> { item }          (4.119: one card out of a trade)
     xdone { xids } -> { items }                              (4.119: my side of these trades is done)
     xans { xid, st }           -> { item }   (ok/no by the receiver; back/done by the lender; gone by the maker)
     4.129: xnew, xans, xcut, xdone and xlist do the same for a trade with a
     friend on mtgdeckhand.com (fedtrades.js); fwants { pid } -> { cards }
     xlist                      -> { items:[...] }  (mine, newest first)
   comment also takes card: a comment on one card of the deck.
   4.78: sharing works as in Remo's Deckhand (github.com/rjjong/Deckhand,
   GPL v3), so the two can be joined later (the federation). Players with an
   account find each other and ask; a deck is Private, for Friends or Public.
     psearch { q }              -> { people:[{ pid, name, handle, st }] }
     freq { pid }               -> { st }     (ask; or accept, if they asked you)
     faccept | fdecline | fcancel { pid } -> {}
     nick { pid, name }         -> {}         (your own name for a friend)
     conn { pid }               -> { people } (a friend's friends)
     psoc { id } / plike { id, on } -> { likes, liked, mine }  (a public deck)
     cedit { pid, id, cid, x }  -> {}         (your own comment)
     clike { pid, id, cid, on } -> { likes, liked }
   "friends" also gives me:{ handle, address }, inc and out (requests), and per
   friend handle and seen. inbox with fg:1 means: the app is open right now.
   4.80: a pid may be a full address on the other server (mage-…@mtgdeckhand)
   in freq, faccept, fdecline, fcancel, unfriend and fprof { pid } -> { name,
   joined, av }; "friends" lists those people apart, under fed. publish takes
   av and ban (the cards on your profile), a deck its bracket b; inbox takes
   do (what you are busy with, roughly). A comment may answer any comment (to).
   Players from before accounts keep their invite codes; nothing of theirs
   changes: what they shared stays for friends only.
   4.103: fdecks { pid? } -> { lists: { pid: { decks } | { error } }, more } and
   fdeck { pid, id } -> { deck, server }: what those friends share. A deck may
   hold c2, its second commander.
   4.115: a binder is private or for friends, like a deck but never public.
   4.116: social, comment { ..., pi }, cedit, clike and uncomment also take the
   address of a friend on the other server as pid (4.117: conn as well, and
   fbinders / fbinder read their binders); those answer with the whole
   list again, { comments }, or { error: off } while that server takes none.
   A challenge counts the games the two play together (gpost): the first to
   win the majority of "best of" wins it. */
import { kvStore, ensureTables } from './store.js';
import { whoIs } from './accounts.js';   // 4.75: a key can belong to a signed-in device
import { publicRow, norm } from './public.js';
import { BIND_OPS, bindGone } from './binders.js';   // 4.115: sharing for a while is gone again
import { onChatGone } from './chat.js';   // 4.107: the old chat is wiped
import { farHandle, farQuery, fedFind, fedAct, fedList, fedProfile, fedSeen, fedDecks, fedDeck, fedInvite, active, CARD_ID } from './fedfriends.js';   // 4.80
import { farSocial, farComment, fedNote, keepCm } from './fedcomments.js';   // 4.116
import { draftOp } from './draft.js';   // 4.127
import { agendaOp, agendaSweep, agendaWeb } from './agenda.js';   // 4.141: the play calendar
import { farIn, farDrop, farDropAll, newKey } from './fedgroups.js';   // 4.139
import { wake, wakeClock, pushForget, pushFlush } from './push.js';   // 4.132: a nudge to the phone
import { webClock } from './webpush.js';   // 4.138
import { liveVersion } from './release.js';
import { farPropose, farChange, farTrades, farWants } from './fedtrades.js';   // 4.129
import { farBinders, farBinder, farConns, farOf } from './fedlists.js';   // 4.117
import { sealText, openText } from './secure.js';   // 4.175

const MAX_SNAP = 400_000, MAX_DECKS = 80, MAX_FRIENDS = 100, INVITE_DAYS = 14;
const MAX_GROUPS = 20, MAX_MEMBERS = 40, GROUP_INVITE_DAYS = 60;
const MAX_EVENTS = 60, MAX_COMMENTS = 200, UPD_GAP = 20 * 3600 * 1000;
const PREF_KEYS = ['new', 'upd', 'like', 'cmt', 'trd', 'seen', 'play'];   // 4.141: play = the play calendar   // 4.78: seen = friends see when you are here; 4.18: trd = trade offers and cards for your Wants
const MAX_GAMES = 400, MAX_GROUP_GAMES = 600, GAMES_OUT = 150;
const X_KINDS = ['lend', 'trade', 'sug', 'chal'], MAX_X = 120;
const MAX_SG = 150;   // 4.1: suggested cuts and adds per deck
const wants = (p, k, kk)=>!(p && p.prefs && p.prefs[/^play/.test(k) ? 'play' : k === 're' || k === 'sgn' ? 'cmt' : k === 'clk' ? 'like' : (k === 'trade' || k === 'want' || (k === 'xans' && kk === 'trade')) ? 'trd' : (k === 'friend' || k === 'freq' || k === 'gjoin' || k === 'ginv' || k === 'game' || X_KINDS.includes(k) || k === 'xans') ? 'new' : k] === false);
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const sha = async (s)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(b=>b.toString(16).padStart(2, '0')).join('');
export const pidOf = async (key)=>(await sha('prof|' + key)).slice(0, 16);
const newCode = ()=>{ const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = new Uint8Array(8); crypto.getRandomValues(b); return Array.from(b).map(x=>A[x % A.length]).join(''); };
const str = (v, n)=>String(v == null ? '' : v).slice(0, n);
/* 4.135: a name that is an e-mail address goes out without the address */
const noMail = (n)=>{ const m = /^\s*([^\s@]+)@[^\s@]+\.[^\s@]+\s*$/.exec(n || ''); return m ? m[1] : n; };
const FOLDER_RE = /^[A-Za-z0-9_:-]{1,60}$/;
const cleanIcon = (v)=>{ v = String(v || ''); return v.length <= 40000 && /^(img:(data:image\/(png|jpeg|webp);base64,|https:\/\/)|g:|[a-z0-9_-]{0,30}$)/i.test(v) ? v : ''; };
const cleanFolders = (a)=>(Array.isArray(a) ? a : []).slice(0, 80).filter(x=>x && FOLDER_RE.test(String(x.id || ''))).map(x=>({ id: str(x.id, 60), n: str(x.n, 60), icon: cleanIcon(x.icon), p: FOLDER_RE.test(String(x.p || '')) ? str(x.p, 60) : '' }));
const cleanFmts = (o)=>{ const out = {}; if(o && typeof o === 'object') Object.keys(o).slice(0, 20).forEach(k=>{ if(/^[a-z0-9]{1,20}$/.test(k) && o[k]) out[k] = { n: str(o[k].n, 60), icon: cleanIcon(o[k].icon) }; }); return out; };
const cleanEntry = (d)=>({ f: FOLDER_RE.test(String(d.f || '')) ? str(d.f, 60) : '', id: str(d.id, 40), n: str(d.n, 120), cmdr: str(d.cmdr, 160), ...(typeof d.c2 === 'string' && d.c2 ? { c2: str(d.c2, 160) } : {}), img: /^https:\/\//.test(d.img || '') ? str(d.img, 400) : '', fmt: str(d.fmt, 40), ci: str(d.ci, 5).replace(/[^WUBRGC]/g, ''), b: [1, 2, 3, 4, 5].includes(+d.b) ? +d.b : 0, h: str(d.h, 40), t: +d.t || Date.now(), v: d.v === 'public' ? 'public' : 'friends', ...(+d.pg > 0 ? { pg: Math.min(99999, Math.round(+d.pg)), pw: Math.max(0, Math.min(Math.round(+d.pg), Math.round(+d.pw) || 0)) } : {}), ...(d.lc === 0 ? { lc: 0 } : {}) });   // 4.170: pg, pw: games and wins of this deck, as its owner counts them

/* 4.78: requests, decks everyone may find, and when someone was last here */
let socReady = null;
/* 4.143: once a day (03:07 UTC, from the server's clock): the play calendar tidies up,
   and a chat that closes tells its members -- a notice in their box, as from a friend */
export async function agendaDaily(env, force){
  if(!env.DB) return; const d = new Date(); if(!force && !(d.getUTCHours() === 3 && d.getUTCMinutes() === 7)) return;
  const st = kvStore(env.DB, 'prof');
  await agendaSweep(env.DB, async (to, ev)=>{
    const p = await st.get('p:' + to, { type: 'json' }); if(!p || !wants(p, ev.k)) return;
    const box = (await st.get('pn:' + to, { type: 'json' })) || { seq: 0, ev: [] };
    box.seq = (box.seq || 0) + 1; box.ev = (box.ev || []).concat([Object.assign({ n: box.seq, t: Date.now() }, ev)]).slice(-MAX_EVENTS);
    await st.setJSON('pn:' + to, box); wake(to, false);
  }, { seal: (x)=>sealText(env, x), open: (x)=>openText(env, x) });   // 4.175: and older links get sealed
  await pushFlush(env).catch(()=>{});   // the phones hear it now, not at someone's next visit
}
/* 4.147: what the page for who has no Deckhand asks (/g/play-<key>, playweb.js).
   No account: the key of a player's link, and after a name the secret that the
   guest's browser keeps. A guest's answer reaches the player as a notice. */
export async function onPlayApi(req, env, json, underLimit, ipKey){
  if(!env.DB) return json({ ok: false, error: 'store' }, 503);
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const t = await req.text(); if(t.length > 3000) return json({ ok: false, error: 'size' }, 413);
  let b; try{ b = JSON.parse(t); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  if(!b || typeof b !== 'object') return json({ ok: false, error: 'json' }, 400);
  if(!(await underLimit(env.DB, 'agw|' + ipKey, 900))) return json({ ok: false, error: 'limit' }, 429);
  if(b.op === 'hello' && !(await underLimit(env.DB, 'agwn|' + ipKey, 30))) return json({ ok: false, error: 'limit' }, 429);   // new guests from one address
  await ensureTables(env.DB);
  const st = kvStore(env.DB, 'prof');
  return json(await agendaWeb(env.DB, b, {
    seal: (x)=>sealText(env, x), open: (x)=>openText(env, x),   // 4.175
    getP: async (id)=>{ const p = (await st.get('p:' + id, { type: 'json' })) || null; if(p && p.name) p.name = noMail(p.name); return p; },
    limit: (k, n)=>underLimit(env.DB, k, n),
    tell: async (to, p, ev)=>{
      if(!wants(p, ev.k)) return;
      const box = (await st.get('pn:' + to, { type: 'json' })) || { seq: 0, ev: [] };
      box.seq = (box.seq || 0) + 1; box.ev = (box.ev || []).concat([Object.assign({ n: box.seq, t: Date.now() }, ev)]).slice(-MAX_EVENTS);
      await st.setJSON('pn:' + to, box); wake(to, false);
    }
  }));
}
export function socTables(db){
  if(!socReady) socReady = ensureTables(db).then(()=>db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS friend_req (id TEXT PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL, st TEXT NOT NULL DEFAULT 'open', t INTEGER NOT NULL, UNIQUE (sender, recipient))"),
    db.prepare('CREATE INDEX IF NOT EXISTS friend_req_to ON friend_req (recipient)'),
    db.prepare('CREATE TABLE IF NOT EXISTS pub_deck (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, pid TEXT NOT NULL, deck TEXT NOT NULL, n TEXT, cmdr TEXT, img TEXT, fmt TEXT, ci TEXT, maker TEXT, q TEXT, b INTEGER, likes INTEGER NOT NULL DEFAULT 0, UNIQUE (pid, deck))'),
    db.prepare('CREATE TABLE IF NOT EXISTS prof_find (pid TEXT PRIMARY KEY, q TEXT, handle TEXT)'),
    db.prepare('CREATE INDEX IF NOT EXISTS prof_find_q ON prof_find (q)'),
    db.prepare('CREATE TABLE IF NOT EXISTS prof_seen (pid TEXT PRIMARY KEY, t INTEGER NOT NULL)')
  ])).then(async ()=>{ try{ await db.prepare('SELECT act FROM prof_seen LIMIT 1').first(); }catch(e){ try{ await db.prepare("ALTER TABLE prof_seen ADD COLUMN act TEXT").run(); }catch(e2){ if(!/duplicate/i.test(String(e2 && e2.message))) throw e2; } } })   // 4.80
    .then(async ()=>{
      // NULL marks a pre-upgrade publication. Zero means no bracket.
      const columns = await db.prepare('PRAGMA table_info(pub_deck)').all();
      if(!columns.results.some(c=>c.name === 'b')){
        try{ await db.prepare('ALTER TABLE pub_deck ADD COLUMN b INTEGER').run(); }
        catch(e){ if(!/duplicate column/i.test(String(e && e.message))) throw e; }
      }
    })
    .catch(e=>{ socReady = null; throw e; });
  return socReady;
}
export async function wipeSocial(db, pid){
  await socTables(db);
  await pushForget(db, pid);   // 4.132
  const p = await kvStore(db, 'prof').get('p:' + pid, { type: 'json' });
  if(p && p.handle) await kvStore(db, 'prof').delete('ph:' + p.handle);
  await db.batch([
    db.prepare('DELETE FROM friend_req WHERE sender = ? OR recipient = ?').bind(pid, pid),
    db.prepare('DELETE FROM pub_deck WHERE pid = ?').bind(pid),
    db.prepare('DELETE FROM prof_find WHERE pid = ?').bind(pid),
    db.prepare('DELETE FROM prof_seen WHERE pid = ?').bind(pid)
  ]);
}
/* 4.79: when these players were last here */
const ACTS = ['home', 'decks', 'deck', 'read', 'col', 'search', 'insp', 'spoil', 'life', 'trade', 'judge', 'friends', 'scan'];   // 4.80: roughly what someone is busy with
const looks = (p)=>({ av: CARD_ID.test(p.av || '') ? p.av : '', ban: CARD_ID.test(p.ban || '') ? p.ban : '' });
// 4.141: a few words about yourself and the formats you play -- only for friends and playgroup mates, not with a request
const about = (p)=>({ ...(p.bio ? { bio: str(p.bio, 160) } : {}), ...(Array.isArray(p.pf) && p.pf.length ? { pf: p.pf.slice(0, 12) } : {}) });
async function joinedOf(db, pids){
  const m = {};
  for(let i = 0; i < pids.length; i += 90){ const p = pids.slice(i, i + 90); for(const x of (await db.prepare(`SELECT pid, t FROM acct WHERE pid IN (${p.map(()=>'?').join(',')})`).bind(...p).all()).results || []) m[x.pid] = x.t; }
  return m;
}
async function seenOf(db, pids, act){
  const m = {};
  for(let i = 0; i < pids.length; i += 90){ const p = pids.slice(i, i + 90); for(const x of (await db.prepare(`SELECT pid, t, act FROM prof_seen WHERE pid IN (${p.map(()=>'?').join(',')})`).bind(...p).all()).results || []) { m[x.pid] = x.t; if(act && x.act) act[x.pid] = x.act; } }
  return m;
}
const hexId = (n)=>{ const b = new Uint8Array(n); crypto.getRandomValues(b); return Array.from(b).map(x=>x.toString(16).padStart(2, '0')).join(''); };
/* the name and handle a player with an account can be found by */
async function syncFind(db, pid, me){
  await socTables(db);
  await db.prepare('INSERT INTO prof_find (pid, q, handle) VALUES (?, ?, ?) ON CONFLICT (pid) DO UPDATE SET q = excluded.q, handle = excluded.handle WHERE prof_find.q <> excluded.q OR prof_find.handle <> excluded.handle').bind(pid, norm(me.name || '').trim(), me.handle || '').run();
}
/* the public decks of one player, exactly as the profile now says */
async function syncPublic(db, pid, me, st){
  await socTables(db);
  const old = new Map(((await db.prepare('SELECT * FROM pub_deck WHERE pid = ?').bind(pid).all()).results || []).map(x=>[x.deck, x])), todo = [], keep = new Set();
  for(const e of me.decks || []){
    if(e.v !== 'public') continue;
    keep.add(e.id);
    const b = e.b || 0;
    const maker = me.name || '', q = norm([e.n, e.cmdr, maker].join('\n')), was = old.get(e.id), row = [e.n, e.cmdr, /^https:\/\/cards\.scryfall\.io\/[\w\/.?=-]+$/.test(e.img) ? e.img : '', /^[a-z0-9]{1,20}$/.test(e.fmt) ? e.fmt : 'commander', e.ci, maker, q, b];
    if(was){ if(was.b !== b || ['n', 'cmdr', 'img', 'fmt', 'ci', 'maker', 'q'].some((k, i)=>(was[k] || '') !== (row[i] || ''))) todo.push(db.prepare('UPDATE pub_deck SET n = ?, cmdr = ?, img = ?, fmt = ?, ci = ?, maker = ?, q = ?, b = ? WHERE id = ?').bind(...row, was.id)); }
    else { const so = await st.get('ps:' + pid + ':' + e.id, { type: 'json' }); todo.push(db.prepare('INSERT INTO pub_deck (id, pid, deck, n, cmdr, img, fmt, ci, maker, q, b, likes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(hexId(16), pid, e.id, ...row, ((so && so.likes) || []).length)); }
  }
  for(const x of old.values()) if(!keep.has(x.deck)) todo.push(db.prepare('DELETE FROM pub_deck WHERE id = ?').bind(x.id));
  if(todo.length) await db.batch(todo);
}

export async function onProfileApi(req, env, json, underLimit){
  const db = env.DB;
  if(!db) return json({ ok: false, error: 'store' }, 503);
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const text = await req.text();
  if(!text || text.length > MAX_SNAP * 3) return json({ ok: false, error: 'size' }, 413);
  let body; try{ body = JSON.parse(text); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  if(body.action === 'chat' || body.action === 'chatsend' || body.action === 'chatdel') return onChatGone(db, json);
  const key = String(body.key || '');
  if(!/^[0-9a-f]{32}$/.test(key)) return json({ ok: false, error: 'key' }, 400);
  const st = kvStore(db, 'prof');
  const who = await whoIs(db, key);   // 4.75
  if(who.dead) return json({ ok: false, error: 'signin' }, 401);
  const pid = who.pid;
  const getP = async (id)=>{ const p = (await st.get('p:' + id, { type: 'json' })) || null; if(p && p.name) p.name = noMail(p.name); return p; };
  const putP = (id, p)=>st.setJSON('p:' + id, p);
  let me = await getP(pid);
  if(!me && !who.acct) return json({ ok: false, error: 'signin' }, 401);   // 4.151: a profile starts with an account (any made-up key could make one and fill the storage)
  const fresh = ()=>({ name: '', t: Date.now(), decks: [], friends: [] });
  const ip = req.headers.get('cf-connecting-ip') || '';
  const a = String(body.action || '');
  // 3.39: one person's notifications
  const pushEvent = async (to, toP, ev)=>{
    if(!to || to === pid || !wants(toP, ev.k, ev.kk)) return;
    const box = (await st.get('pn:' + to, { type: 'json' })) || { seq: 0, ev: [] };
    box.seq = (box.seq || 0) + 1;
    box.ev = (box.ev || []).concat([Object.assign({ n: box.seq, from: pid, name: (me && me.name) || '', t: Date.now() }, ev)]).slice(-MAX_EVENTS);
    await st.setJSON('pn:' + to, box); wake(to, ev.k === 'draft');
  };
  const getG = async (gid)=>/^[A-Z0-9]{10}$/.test(gid || '') ? (await st.get('g:' + gid, { type: 'json' })) : null;
  const shareGroup = (p)=>!!(p && me && (p.groups || []).some(g=>(me.groups || []).includes(g)));
  const canSee = (fp, p)=>fp === pid || !!(p && ((p.friends || []).includes(pid) || shareGroup(p)));
  // everyone who sees my public decks: friends both ways, and my groups' members
  const mutualFriends = async ()=>{
    const out = [], seen = new Set([pid]);
    for(const f of (me && me.friends) || []){ if(seen.has(f)) continue; const p = await getP(f); if(p && (p.friends || []).includes(pid)){ seen.add(f); out.push([f, p]); } }
    for(const gid of (me && me.groups) || []){
      const g = await getG(gid); if(!g) continue;
      for(const m of g.members || []){ if(seen.has(m)) continue; seen.add(m); const p = await getP(m); if(p && (p.groups || []).includes(gid)) out.push([m, p]); }
    }
    return out;
  };
  const deckAccess = async (fp, id)=>{
    if(!/^[0-9a-f]{16}$/.test(fp) || !ID_RE.test(id)) return { err: json({ ok: false, error: 'id' }, 400) };
    const p = fp === pid ? me : await getP(fp);
    if(!p || !canSee(fp, p)) return { err: json({ ok: false, error: 'friend' }, 403) };
    const entry = (p.decks || []).find(d=>d.id === id);
    if(!entry) return { err: json({ ok: false, error: 'gone' }, 404) };
    return { p, entry };
  };
  /* 4.118: comments also go by the address of a public deck (body.pub), for
     every signed-in player. Whoever is no friend of the maker sees and answers
     only what was written there (c.pub); the rest stays with the friends. */
  const cmAccess = async (write)=>{
    if(body.pub == null){ const fp = String(body.pid || ''), id = String(body.id || ''), acc = await deckAccess(fp, id); return acc.err ? acc : Object.assign(acc, { fp, id, pub: '', near: true }); }
    if(write && !who.acct) return { err: json({ ok: false, error: 'account' }, 403) };
    const r = await publicRow(db, String(body.pub)), p = r && (r.pid === pid ? me : await getP(r.pid)), entry = p && (p.decks || []).find(d=>d.id === r.deck && d.v === 'public');
    return entry ? { fp: r.pid, id: r.deck, p, entry, pub: r.id, near: canSee(r.pid, p) } : { err: json({ ok: false, error: 'gone' }, 404) };
  };
  const cmSeen = (acc, so)=>(so.cm || []).filter(c=>acc.near || c.pub === acc.pub);
  // who hears of a comment: friends of the maker as before, others only of a public one, with the public address
  const cmTell = async (to, acc, c, ev)=>{
    if(to === acc.fp) return pushEvent(to, acc.p, ev);
    const p = await getP(to); if(!p) return;
    if((acc.p.friends || []).includes(to) || (acc.p.groups || []).some(g=>(p.groups || []).includes(g))) return pushEvent(to, p, ev);
    if(c.pub) return pushEvent(to, p, Object.assign({}, ev, { from: '', deck: c.pub }));
  };
  const setLikes = async (fp, id, n)=>{ await socTables(db); await db.prepare('UPDATE pub_deck SET likes = ? WHERE pid = ? AND deck = ?').bind(n, fp, id).run(); };
  const befriend = async (op, other)=>{   // both ways, and no request left between the two
    me = me || fresh(); me.friends = me.friends || []; other.friends = other.friends || [];
    if(!me.friends.includes(op)) me.friends.push(op);
    if(!other.friends.includes(pid)) other.friends.push(pid);
    await putP(pid, me); await putP(op, other);
    await socTables(db);
    await db.prepare('DELETE FROM friend_req WHERE (sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?)').bind(pid, op, op, pid).run();
  };
  const isFriend = (fp, p)=>!!(p && me && (p.friends || []).includes(pid) && (me.friends || []).includes(fp));
  if(BIND_OPS.includes(a)) return json({ ok: false, error: 'over' }, 410);   // 4.115
  const socialOf = async (fp, id)=>(await st.get('ps:' + fp + ':' + id, { type: 'json' })) || { likes: [], cm: [] };

  if(a === 'me'){
    me = me || fresh();
    const friends = [];
    for(const f of me.friends || []){ const p = await getP(f); if(p) friends.push({ pid: f, name: p.name || '', n: (p.decks || []).length, t: p.t || 0 }); }
    return json({ ok: true, pid, name: me.name || '', friends });
  }
  if(a === 'publish'){
    if(!(await underLimit(db, 'pf|' + pid, 400))) return json({ ok: false, error: 'limit' }, 429);
    me = me || fresh();
    if(typeof body.name === 'string') me.name = noMail(str(body.name.trim(), 40));
    // 4.19: a picture of your own for your tile at your friends' (a small JPEG, or '' to remove it)
    if(typeof body.cpic === 'string') me.cpic = body.cpic.length <= 60000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(body.cpic) ? body.cpic : '';
    for(const k of ['av', 'ban']) if(typeof body[k] === 'string') me[k] = CARD_ID.test(body[k]) ? body[k] : '';   // 4.80: the cards on your profile
    if(typeof body.bio === 'string') me.bio = str(body.bio.replace(/\s+/g, ' ').trim(), 160);   // 4.141
    if(Array.isArray(body.pf)) me.pf = [...new Set(body.pf.map(String).filter(x=>/^[a-z0-9]{1,20}$/.test(x)))].slice(0, 12);
    const list = Array.isArray(body.decks) ? body.decks.slice(0, MAX_DECKS) : null;
    if(list){
      const keep = new Set();
      const old = new Map((me.decks || []).map(d=>[d.id, d]));
      const index = [], told = [];
      me.nt = me.nt || {};
      for(const d of list){
        if(!d || !ID_RE.test(String(d.id || ''))) continue;
        const e = cleanEntry(d);
        if(d.snap && typeof d.snap === 'object'){
          const s = JSON.stringify(d.snap);
          if(s.length > MAX_SNAP) continue;
          await st.set('pd:' + pid + ':' + e.id, JSON.stringify({ d: d.snap, t: Date.now() }));
          e.t = Date.now();
          // 3.39: tell friends -- a new deck at once, a change in its cards once a day at most
          e.ch = str(d.ch, 40);
          const was = old.get(e.id);
          if(!was) told.push(['new', e]);
          else if(e.ch && was.ch !== e.ch && Date.now() - (me.nt[e.id] || 0) > UPD_GAP) told.push(['upd', e]);
        } else if(old.has(e.id)){ e.t = old.get(e.id).t || e.t; e.ch = old.get(e.id).ch || ''; }
        else continue;                                   // never seen and no content: skip
        keep.add(e.id); index.push(e);
      }
      for(const d of me.decks || []) if(!keep.has(d.id)){ await st.delete('pd:' + pid + ':' + d.id); await st.delete('ps:' + pid + ':' + d.id); delete me.nt[d.id]; }
      me.decks = index;
      if(Array.isArray(body.folders)){                    // 3.42
        me.folders = cleanFolders(body.folders);
        if(JSON.stringify(me.folders).length > 150000) me.folders = me.folders.map(x=>Object.assign({}, x, { icon: /^img:/.test(x.icon) ? '' : x.icon }));
      }
      if(body.fmts) me.fmts = cleanFmts(body.fmts);
      if(told.length){
        if(typeof body.name === 'string') me.name = me.name || '';
        const fr = await mutualFriends();
        for(const [k, e] of told.slice(0, 10)){
          me.nt[e.id] = Date.now();
          for(const [f, p] of fr) await pushEvent(f, p, { k, deck: e.id, dn: e.n, x: e.cmdr || '' });
        }
      }
    }
    // 4.9: public binders and the Wants list -- the cards of a binder in a row of their own
    if(Array.isArray(body.binders)){
      const old = new Map((me.binders || []).map(b=>[b.id, b])), idx = [], keep = new Set(), told = [];
      for(const b of body.binders.slice(0, 40)){
        const id = str(b && b.id, 60); if(!FOLDER_RE.test(id) || keep.has(id)) continue;
        const e = { id, n: str(b.n, 80), c: Math.max(0, Math.min(1e6, Math.round(+b.c || 0))), eur: +b.eur >= 0 && +b.eur < 1e7 ? Math.round(+b.eur * 100) / 100 : 0, img: /^https:\/\/[^\s"'<>]+$/.test(String(b.img || '')) ? str(b.img, 300) : '' };
        if(id === '__wants__'){ if(!/^W[A-Z0-9]{8}$/.test(String(b.wid || ''))) continue; e.wid = String(b.wid); }
        else if(Array.isArray(b.snap)){
          const cards = b.snap.slice(0, 2000).map(c=>({ n: str(c && c.n, 140), q: Math.max(1, Math.min(999, Math.round(+(c && c.q) || 1))), img: /^https:\/\/[^\s"'<>]+$/.test(String((c && c.img) || '')) ? str(c.img, 300) : '', eur: c && typeof c.eur === 'number' && isFinite(c.eur) ? Math.round(c.eur * 100) / 100 : null, s: str(c && c.s, 12), cn: str(c && c.cn, 12), ...(c && c.f ? { f: 1 } : {}) })).filter(c=>c.n);   // 4.115: the exact printing
          const sj = JSON.stringify(cards); if(sj.length > MAX_SNAP) continue;
          await st.set('pb:' + pid + ':' + id, sj); e.h = str(b.h, 40); e.t = Date.now();
          if(!old.has(id) && cards.length) told.push(e);
        }
        else if(old.has(id)){ e.h = old.get(id).h || ''; e.t = old.get(id).t || 0; }
        else continue;
        keep.add(id); idx.push(e);
      }
      for(const b of me.binders || []) if(!keep.has(b.id)) await st.delete('pb:' + pid + ':' + b.id);
      me.binders = idx;
      // 4.115: friends hear of a binder once it is theirs to see, at most once a day
      const nb = me.nb = Object.fromEntries(Object.entries(me.nb || {}).filter(([, t])=>Date.now() - t < UPD_GAP)), now = told.filter(e=>!nb[e.id]).slice(0, 5);
      if(now.length){ const fr = await mutualFriends(); for(const e of now){ nb[e.id] = Date.now(); for(const [f, p] of fr) await pushEvent(f, p, { k: 'bnew', dn: e.n, x: 'Deelt een map: ' + e.n + ' \u00b7 Shares a binder' }); } }   // the Android app shows x for a kind it does not know
    }
    me.t = Date.now();
    await putP(pid, me);
    if(who.acct) await syncFind(db, pid, me);
    if(list && (who.acct || me.pub)){   // 4.78: public asks for an account; without one a deck stays with friends
      const has = !!(who.acct && me.decks.some(d=>d.v === 'public'));
      if(has || me.pub){ await syncPublic(db, pid, who.acct ? me : Object.assign({}, me, { decks: [] }), st); if(!!me.pub !== has){ me.pub = has ? 1 : 0; await putP(pid, me); } }
    }
    return json({ ok: true, pid, decks: me.decks.map(d=>({ id: d.id, h: d.h })), binders: (me.binders || []).map(b=>({ id: b.id, h: b.h || '' })) });
  }
  if(a === 'invite'){
    if(!(await underLimit(db, 'pi|' + pid, 40))) return json({ ok: false, error: 'limit' }, 429);
    if(!me){ me = fresh(); await putP(pid, me); }
    let code = '';
    for(let i = 0; i < 5; i++){ code = newCode(); if(!(await st.get('pi:' + code))) break; }
    await st.setJSON('pi:' + code, { pid, t: Date.now() });
    return json({ ok: true, code });
  }
  if(a === 'accept'){
    if(!(await underLimit(db, 'pa|' + await sha(ip), 60))) return json({ ok: false, error: 'limit' }, 429);
    const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const inv = code.length === 8 ? await st.get('pi:' + code, { type: 'json' }) : null;
    if(!inv || Date.now() - (inv.t || 0) > INVITE_DAYS * 86400000) return json({ ok: false, error: 'code' }, 404);
    if(inv.pid === pid) return json({ ok: false, error: 'self' }, 400);
    const other = await getP(inv.pid);
    if(!other) return json({ ok: false, error: 'code' }, 404);
    me = me || fresh();
    if(typeof body.name === 'string' && !me.name) me.name = noMail(str(body.name.trim(), 40));
    me.friends = me.friends || []; other.friends = other.friends || [];
    if(me.friends.length >= MAX_FRIENDS || other.friends.length >= MAX_FRIENDS) return json({ ok: false, error: 'full' }, 400);
    const already = me.friends.includes(inv.pid) && other.friends.includes(pid);
    await befriend(inv.pid, other);
    if(!already) await pushEvent(inv.pid, other, { k: 'friend' });   // 3.39 (3.43: once, not on every repeat of the link)
    return json({ ok: true, friend: { pid: inv.pid, name: other.name || '' } });
  }
  if(a === 'friends'){
    me = me || fresh();
    await socTables(db);
    if(who.acct && !me.handle){   // the name others can always find you by, also after you change your own
      for(let i = 0; i < 5 && !me.handle; i++){ const h = 'mage-' + hexId(6); if(!(await st.get('ph:' + h))){ me.handle = h; await st.set('ph:' + h, pid); await putP(pid, me); } }
    }
    if(who.acct) await syncFind(db, pid, me);
    const act = {}, seen = await seenOf(db, me.friends || [], act), joined = await joinedOf(db, me.friends || []);
    const extra = (f, p)=>({ handle: f + '@deckhand', joined: joined[f] || 0, act: p.prefs && p.prefs.seen === false ? '' : act[f] || '', seen: p.prefs && p.prefs.seen === false ? 0 : seen[f] || 0, nick: (me.nick || {})[f] || '' });
    const out = [];
    for(const f of me.friends || []){
      const p = await getP(f);
      if(!p || !(p.friends || []).includes(pid)) continue;      // only both ways
      out.push({ pid: f, name: p.name || '', t: p.t || 0, decks: p.decks || [], folders: p.folders || [], fmts: p.fmts || {}, binders: p.binders || [], cpic: p.cpic || '', ...looks(p), ...about(p), n: (p.friends || []).length, ...extra(f, p) });
    }
    // 3.40: the members of my groups get a folder of their own as well
    const have = new Set(out.map(x=>x.pid).concat([pid]));
    for(const gid of me.groups || []){
      const g = await getG(gid); if(!g) continue;
      for(const m of g.members || []){
        if(have.has(m)){ const o = out.find(x=>x.pid === m); if(o){ o.groups = (o.groups || []).concat([gid]); } continue; }
        const p = await getP(m); if(!p || !(p.groups || []).includes(gid)) continue;
        have.add(m); out.push({ pid: m, name: p.name || '', t: p.t || 0, decks: p.decks || [], folders: p.folders || [], fmts: p.fmts || {}, binders: p.binders || [], cpic: p.cpic || '', ...looks(p), ...about(p), via: 'g', groups: [gid] });
      }
    }
    const inc = [], sent = [];
    for(const x of (await db.prepare("SELECT sender, recipient, st, t FROM friend_req WHERE (recipient = ? AND st = 'open') OR sender = ? ORDER BY t DESC LIMIT 100").bind(pid, pid).all()).results || []){
      const o = x.sender === pid ? x.recipient : x.sender, p = await getP(o);
      if(p) (x.sender === pid ? sent : inc).push({ pid: o, name: p.name || '', handle: o + '@deckhand', cpic: p.cpic || '', ...looks(p), t: x.t });
    }
    return json({ ok: true, pid, now: Date.now(), friends: out, inc, out: sent, fed: who.acct ? await fedList(env, pid) : undefined, me: { name: me.name || '', handle: me.handle || '', address: who.acct ? pid + '@deckhand' : '', ...looks(me), ...about(me), joined: (await joinedOf(db, [pid]))[pid] || 0, off: me.prefs && me.prefs.seen === false ? 1 : undefined } });   // 4.190: off = friends see me as offline (the seen switch)
  }
  if(a === 'deck'){
    const fp = String(body.pid || ''), id = String(body.id || '');
    if(!/^[0-9a-f]{16}$/.test(fp) || !ID_RE.test(id)) return json({ ok: false, error: 'id' }, 400);
    const p = fp === pid ? me : await getP(fp);
    if(!p || !canSee(fp, p)) return json({ ok: false, error: 'friend' }, 403);
    const rec = await st.get('pd:' + fp + ':' + id, { type: 'json' });
    if(!rec || !rec.d) return json({ ok: false, error: 'gone' }, 404);
    return json({ ok: true, deck: rec.d, t: rec.t || 0 });
  }
  if(a === 'binder'){   // 4.9: the cards of a friend's public binder
    const fp = String(body.pid || ''), id = String(body.id || '');
    if(!/^[0-9a-f]{16}$/.test(fp) || !FOLDER_RE.test(id)) return json({ ok: false, error: 'id' }, 400);
    const p = fp === pid ? me : await getP(fp);
    if(!p || !canSee(fp, p)) return json({ ok: false, error: 'friend' }, 403);
    if(!(p.binders || []).some(b=>b.id === id)) return json({ ok: false, error: 'gone' }, 404);
    return json({ ok: true, cards: (await st.get('pb:' + fp + ':' + id, { type: 'json' })) || [] });
  }
  if(['freq', 'faccept', 'fdecline', 'fcancel', 'unfriend'].includes(a) && farHandle(body.pid)){   // 4.80: someone on the other server
    if(!who.acct) return json({ ok: false, error: 'account' }, 403);
    const r = await fedAct(env, pid, a === 'freq' ? 'request' : a === 'faccept' ? 'accept' : 'remove', String(body.pid), '', underLimit);
    return json(Object.assign({ ok: !r.error }, r), r.error === 'limit' ? 429 : 200);
  }
  if(a === 'unfriend'){
    const fp = String(body.pid || '');
    if(!/^[0-9a-f]{16}$/.test(fp)) return json({ ok: false, error: 'id' }, 400);
    if(me){ me.friends = (me.friends || []).filter(x=>x !== fp); await putP(pid, me); }
    const p = await getP(fp);
    if(p){ p.friends = (p.friends || []).filter(x=>x !== pid); await putP(fp, p); }
    await socTables(db);
    await db.prepare('DELETE FROM friend_req WHERE (sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?)').bind(pid, fp, fp, pid).run();
    return json({ ok: true });
  }
  if(a === 'fseen'){   // 4.89: who is here on the other server; also only in the open app
    if(!who.acct) return json({ ok: false, error: 'account' }, 403);
    return json({ ok: true, now: Date.now(), ...await fedSeen(env, pid) });
  }
  if(a === 'fdecks' || a === 'fdeck'){   // 4.103: what friends on the other server share
    if(!who.acct) return json({ ok: false, error: 'account' }, 403);
    if(!(await underLimit(db, 'fd|' + pid, 1500))) return json({ ok: false, error: 'limit' }, 429);
    const other = body.pid == null ? '' : String(body.pid); if(other ? !farHandle(other) : a === 'fdeck') return json({ ok: false, error: 'id' }, 400);
    const r = a === 'fdeck' ? await fedDeck(env, pid, other, String(body.id || '')) : await fedDecks(env, pid, other);
    return json(Object.assign({ ok: !r.error }, r));
  }
  if(a === 'fbinders' || a === 'fbinder' || (a === 'conn' && farHandle(body.pid))){   // 4.117: binders of friends on the other server, and their friends
    if(!who.acct) return json({ ok: false, error: 'account' }, 403);
    if(!(await underLimit(db, a === 'conn' ? 'pn|' + pid : 'fd|' + pid, a === 'conn' ? 200 : 1500))) return json({ ok: false, error: 'limit' }, 429);
    const other = body.pid == null ? '' : String(body.pid); if(other ? !farHandle(other) : a !== 'fbinders') return json({ ok: false, error: 'id' }, 400);
    if(a === 'conn') await socTables(db);
    const r = a === 'conn' ? await farConns(env, pid, me, other) : a === 'fbinder' ? await farBinder(env, pid, other, String(body.id || '')) : await farBinders(env, pid, other);
    return json(Object.assign({ ok: !r.error }, r));
  }
  if(['social', 'comment', 'cedit', 'clike', 'uncomment'].includes(a) && farHandle(body.pid)){   // 4.116: a deck of a friend on the other server
    if(!who.acct) return json({ ok: false, error: 'account' }, 403);
    if(!(await underLimit(db, 'fc|' + pid, 1500))) return json({ ok: false, error: 'limit' }, 429);
    const r = a === 'social' ? await farSocial(env, pid, body.pid, String(body.id || '')) : await farComment(env, pid, body, underLimit);
    return json(Object.assign({ ok: !r.error }, r));
  }
  if(a === 'fprof'){   // 4.80
    if(!who.acct) return json({ ok: false, error: 'account' }, 403);
    if(!(await underLimit(db, 'pn|' + pid, 200))) return json({ ok: false, error: 'limit' }, 429);
    const r = await fedProfile(env, pid, String(body.pid || ''));
    return json(Object.assign({ ok: !r.error }, r));
  }
  /* ---------- 4.78: find players, ask them, public decks ---------- */
  if(a === 'psearch' || a === 'freq'){
    if(!who.acct) return json({ ok: false, error: 'account' }, 403);
    await socTables(db);
  }
  if(a === 'psearch'){
    if(!(await underLimit(db, 'pq|' + pid, 300))) return json({ ok: false, error: 'limit' }, 429);
    let q = str(String(body.q || '').normalize('NFC').trim(), 120);
    const fq = farQuery(q), fr = fq ? await fedFind(env, pid, fq.handle) : null;   // 4.80: only a whole address of the other server goes there
    if(fq && fq.only) return fr.off ? json({ ok: false, error: 'peer', host: 'mtgdeckhand.com' }, 400) : json({ ok: true, people: fr.people || [], down: fr.down || '' });
    const at = q.match(/^@?([^@\s]+)@([a-z0-9.-]+)$/i), host = new URL(env.URL || req.url).host;
    if(at){ if(at[2].toLowerCase() !== host && at[2].toLowerCase() !== 'deckhand') return json({ ok: false, error: 'peer', host: at[2].toLowerCase() }, 400); q = at[1]; }
    if(q.length < 2 || q.length > 50) return json({ ok: false, error: 'query' }, 400);
    // only players with an account, only on the whole name or the handle: no list to browse through
    const rows = (await db.prepare('SELECT f.pid FROM prof_find f JOIN acct a ON a.pid = f.pid WHERE f.pid <> ? AND (f.handle = ? OR f.q = ? OR f.pid = ?) LIMIT 10').bind(pid, q.toLowerCase(), norm(q), q.toLowerCase()).all()).results || [];
    const reqs = (await db.prepare('SELECT sender, recipient, st FROM friend_req WHERE sender = ? OR recipient = ?').bind(pid, pid).all()).results || [];
    const people = [];
    for(const x of rows){ const p = await getP(x.pid); if(!p) continue; people.push({ pid: x.pid, name: p.name || '', handle: x.pid + '@deckhand', st: isFriend(x.pid, p) ? 'friend' : reqs.some(o=>o.sender === pid && o.recipient === x.pid) ? 'out' : reqs.some(o=>o.recipient === pid && o.sender === x.pid && o.st === 'open') ? 'in' : '' }); }
    return json({ ok: true, people: people.concat((fr && fr.people) || []), down: (fr && fr.down) || '' });
  }
  if(['freq', 'faccept', 'fdecline', 'fcancel'].includes(a)){
    const fp = String(body.pid || '');
    if(!/^[0-9a-f]{16}$/.test(fp) || fp === pid) return json({ ok: false, error: 'id' }, 400);
    await socTables(db);
    const row = (s, r)=>db.prepare('SELECT * FROM friend_req WHERE sender = ? AND recipient = ?').bind(s, r).first();
    if(a === 'fcancel' || a === 'fdecline'){
      // a declined request stays for a week: asking again at once does not ring twice
      if(a === 'fcancel') await db.prepare("DELETE FROM friend_req WHERE sender = ? AND recipient = ? AND st = 'open'").bind(pid, fp).run();
      else await db.prepare("UPDATE friend_req SET st = 'no', t = ? WHERE sender = ? AND recipient = ?").bind(Date.now(), fp, pid).run();
      return json({ ok: true });
    }
    const other = await getP(fp);
    if(!other) return json({ ok: false, error: 'gone' }, 404);
    me = me || fresh();
    if(isFriend(fp, other)) return json({ ok: true, st: 'friend' });
    const theirs = await row(fp, pid);
    if(a === 'faccept' && (!theirs || theirs.st !== 'open')) return json({ ok: false, error: 'gone' }, 404);   // withdrawn in the meantime
    if((me.friends || []).length >= MAX_FRIENDS || (other.friends || []).length >= MAX_FRIENDS) return json({ ok: false, error: 'full' }, 400);
    if(theirs){ await befriend(fp, other); await pushEvent(fp, other, { k: 'friend' }); return json({ ok: true, st: 'friend', friend: { pid: fp, name: other.name || '' } }); }
    if(!(await db.prepare('SELECT 1 AS n FROM acct WHERE pid = ?').bind(fp).first())) return json({ ok: false, error: 'gone' }, 404);
    if(!(await underLimit(db, 'pr|' + pid, 50))) return json({ ok: false, error: 'limit' }, 429);
    const mine = await row(pid, fp);
    if(mine && (mine.st === 'open' || Date.now() - mine.t < 7 * 86400000)) return json({ ok: true, st: 'out' });
    await db.prepare("INSERT INTO friend_req (id, sender, recipient, st, t) VALUES (?, ?, ?, 'open', ?) ON CONFLICT (sender, recipient) DO UPDATE SET id = excluded.id, st = 'open', t = excluded.t").bind(hexId(16), pid, fp, Date.now()).run();
    await pushEvent(fp, other, { k: 'freq', x: 'Vriendschapsverzoek \u00b7 Friend request' });   // the Android app shows x for a kind it does not know
    return json({ ok: true, st: 'out' });
  }
  if(a === 'nick' || a === 'conn'){
    const fp = String(body.pid || ''), p = /^[0-9a-f]{16}$/.test(fp) ? await getP(fp) : null;
    if(!isFriend(fp, p)) return json({ ok: false, error: 'friend' }, 403);
    if(a === 'nick'){
      const n = str(String(body.name || '').replace(/\s+/g, ' ').trim(), 40);
      me.nick = me.nick || {}; if(n) me.nick[fp] = n; else delete me.nick[fp];
      await putP(pid, me);
      return json({ ok: true, nick: n });
    }
    if(!(await underLimit(db, 'pn|' + pid, 200))) return json({ ok: false, error: 'limit' }, 429);
    await socTables(db);
    const reqs = (await db.prepare('SELECT sender, recipient, st FROM friend_req WHERE sender = ? OR recipient = ?').bind(pid, pid).all()).results || [], people = [];
    for(const f of p.friends || []){
      if(f === pid) continue;
      const o = await getP(f); if(!o || !(o.friends || []).includes(fp)) continue;
      const acct = await db.prepare('SELECT 1 AS n FROM acct WHERE pid = ?').bind(f).first();
      people.push({ pid: f, name: o.name || '', handle: o.handle || '', st: isFriend(f, o) ? 'friend' : reqs.some(x=>x.sender === pid && x.recipient === f) ? 'out' : reqs.some(x=>x.recipient === pid && x.sender === f && x.st === 'open') ? 'in' : acct ? '' : 'none' });
    }
    if(who.acct) people.push(...await farOf(env, pid, fp));   // 4.117: those on the other server too
    return json({ ok: true, people: people.sort((x, y)=>String(x.name).localeCompare(String(y.name))) });
  }
  if(a === 'psoc' || a === 'plike'){
    const r = await publicRow(db, String(body.id || ''));
    if(!r) return json({ ok: false, error: 'gone' }, 404);
    const so = await socialOf(r.pid, r.deck); so.likes = so.likes || [];
    if(a === 'plike'){
      if(!who.acct) return json({ ok: false, error: 'account' }, 403);
      if(r.pid === pid) return json({ ok: false, error: 'self' }, 400);
      if(!(await underLimit(db, 'pl|' + pid, 300))) return json({ ok: false, error: 'limit' }, 429);
      const had = so.likes.includes(pid), on = !!body.on;
      if(on !== had){
        so.likes = on ? so.likes.concat([pid]) : so.likes.filter(x=>x !== pid);
        const tell = on && !(so.told = so.told || []).includes(pid); if(tell) so.told.push(pid);
        await st.setJSON('ps:' + r.pid + ':' + r.deck, so); await setLikes(r.pid, r.deck, so.likes.length);
        if(tell){ const op = await getP(r.pid); if(op) await pushEvent(r.pid, op, { k: 'like', deck: r.deck, dn: r.n }); }
      }
    }
    const op = r.pid === pid ? me : await getP(r.pid);   // 4.118: and how many comments you can read there
    return json({ ok: true, likes: so.likes.length, liked: so.likes.includes(pid), mine: r.pid === pid, c: cmSeen({ pub: r.id, near: canSee(r.pid, op) }, so).length });
  }
  if(a === 'cedit' || a === 'clike'){
    const acc = await cmAccess(true); if(acc.err) return acc.err;
    const { fp, id } = acc, so = await socialOf(fp, id), c = cmSeen(acc, so).find(o=>o.id === String(body.cid || ''));
    if(!c) return json({ ok: false, error: 'gone' }, 404);
    if(!(await underLimit(db, 'pl|' + pid, 300))) return json({ ok: false, error: 'limit' }, 429);
    if(a === 'cedit'){
      const x = str(String(body.x || '').trim(), 1000);
      if(c.by !== pid) return json({ ok: false, error: 'mine' }, 403);
      if(!x) return json({ ok: false, error: 'empty' }, 400);
      c.x = x; c.ed = Date.now();
      await st.setJSON('ps:' + fp + ':' + id, so);
      return json({ ok: true, x, ed: c.ed });
    }
    if(c.by === pid) return json({ ok: false, error: 'self' }, 400);
    const had = (c.lk || []).includes(pid), on = !!body.on;
    c.lk = (c.lk || []).filter(x=>x !== pid); if(on) c.lk.push(pid);
    const tell = on && !had && !(c.lt || []).includes(pid); if(tell) c.lt = (c.lt || []).concat([pid]);
    await st.setJSON('ps:' + fp + ':' + id, so);
    if(tell && farHandle(c.by)) await fedNote(db, fp, c.by, 'like', (me && me.name) || '', id, acc.entry.n, c.id);   // 4.116
    else if(tell) await cmTell(c.by, acc, c, { k: 'clk', cid: c.id, owner: fp, deck: id, dn: acc.entry.n, x: c.x.length > 90 ? c.x.slice(0, 88) + '\u2026' : c.x });
    return json({ ok: true, likes: c.lk.length, liked: on });
  }
  /* ---------- 3.39: likes, comments, notifications ---------- */
  // 3.43: how many likes and comments each public deck of a person has
  if(a === 'counts'){
    const fp = String(body.pid || pid);
    if(!/^[0-9a-f]{16}$/.test(fp)) return json({ ok: false, error: 'id' }, 400);
    const p = fp === pid ? me : await getP(fp);
    if(!p || !canSee(fp, p)) return json({ ok: false, error: 'friend' }, 403);
    const counts = {};
    for(const d of (p.decks || []).slice(0, 120)){
      const so = await st.get('ps:' + fp + ':' + d.id, { type: 'json' });
      const l = so ? (so.likes || []).length : 0, c = so ? (so.cm || []).length : 0, sg = so ? (so.sg || []).length : 0;
      if(l || c || sg) counts[d.id] = [l, c, so && (so.likes || []).includes(pid) ? 1 : 0, sg];
    }
    return json({ ok: true, pid, counts });
  }
  if(a === 'social'){
    const acc = await cmAccess(false); if(acc.err) return acc.err;
    const { fp, id } = acc;
    const so = await socialOf(fp, id);
    const names = {}, avs = {}, near = {};   // 4.80: the card on their profile; who they are only to someone who knows them
    const nameOf = async (x)=>{ if(names[x] == null && farHandle(x)){ names[x] = avs[x] = ''; near[x] = fp === pid; }   // 4.116: name and picture stand in the comment; who it is only for the owner
      if(names[x] == null){ const p = x === pid ? me : await getP(x); names[x] = (p && p.name) || ''; avs[x] = (p && looks(p).av) || ''; near[x] = !!p && (x === pid || isFriend(x, p) || shareGroup(p)); } return names[x]; };
    const likers = []; if(acc.near) for(const x of so.likes || []) likers.push(await nameOf(x));
    const comments = [];
    for(const c of cmSeen(acc, so)){ const nm = await nameOf(c.by); comments.push({ id: c.id, publicReply: !!c.pub, name: c.name || nm, by: near[c.by] ? c.by : '', av: avs[c.by] || c.av || '', to: c.to || c.re || '', own: c.by === fp, x: c.x, t: c.t, card: c.card || '', re: c.re || '', mine: c.by === pid, del: c.by === pid || fp === pid, ed: c.ed || 0, l: (c.lk || []).length, me: (c.lk || []).includes(pid) }); }   // 4.45: re = the comment it answers
    const sg = [];   // 4.1: the shared list of suggested cuts and adds
    if(acc.near) for(const x of so.sg || []) sg.push({ id: x.id, k: x.k, card: x.card, n: x.n || 1, x: x.x || '', name: x.name || await nameOf(x.by), t: x.t, upd: x.upd || 0, ename: x.ename || '', mine: x.by === pid, edit: x.by === pid || fp === pid });
    return json({ ok: true, likes: (so.likes || []).length, liked: (so.likes || []).includes(pid), likers, comments, sg, owner: fp === pid });
  }
  if(a === 'like'){
    const fp = String(body.pid || ''), id = String(body.id || '');
    if(fp === pid) return json({ ok: false, error: 'self' }, 400);
    const acc = await deckAccess(fp, id); if(acc.err) return acc.err;
    if(!(await underLimit(db, 'pl|' + pid, 300))) return json({ ok: false, error: 'limit' }, 429);
    const so = await socialOf(fp, id);
    so.likes = so.likes || [];
    const had = so.likes.includes(pid), on = !!body.on;
    if(on && !had) so.likes.push(pid);
    if(!on && had) so.likes = so.likes.filter(x=>x !== pid);
    await st.setJSON('ps:' + fp + ':' + id, so);
    if(on !== had) await setLikes(fp, id, so.likes.length);   // 4.78
    if(on && !had){
      so.told = so.told || [];
      if(!so.told.includes(pid)){ so.told.push(pid); await st.setJSON('ps:' + fp + ':' + id, so); await pushEvent(fp, acc.p, { k: 'like', deck: id, dn: acc.entry.n }); }
    }
    return json({ ok: true, likes: so.likes.length, liked: on });
  }
  if(a === 'comment'){
    const acc = await cmAccess(true); if(acc.err) return acc.err;
    const { fp, id } = acc;
    const x = str(String(body.x || '').trim(), 1000);
    if(!x) return json({ ok: false, error: 'empty' }, 400);
    if(!(await underLimit(db, 'pc|' + pid, 150))) return json({ ok: false, error: 'limit' }, 429);
    const so = await socialOf(fp, id);
    so.cm = so.cm || [];
    const card = str(String(body.card || '').trim(), 120);
    const c = { id: newCode(), by: pid, name: (me && me.name) || '', x, t: Date.now() };
    if(card) c.card = card;
    const re = str(String(body.re || '').trim(), 40);   // 4.45: a reply names the comment it answers (one level)
    if(acc.pub && !re) c.pub = acc.pub;   // 4.118: written at the public deck; an answer to friends stays with them
    if(re){ const par = cmSeen(acc, so).find(o=>o.id === re); if(acc.pub && !par) return json({ ok: false, error: 'gone' }, 404); if(par){ if((body.publicReply === true || acc.pub) && par.pub) c.pub = par.pub; c.re = par.re || par.id; c.to = par.id; if(!card && par.card) c.card = par.card; } }   // 4.80: an answer to any comment; re stays the first one, for older apps
    so.cm = keepCm(so.cm.concat([c]), MAX_COMMENTS);
    await st.setJSON('ps:' + fp + ':' + id, so);
    const snip0 = x.length > 90 ? x.slice(0, 88) + '\u2026' : x, snip = card ? card + ': ' + snip0 : snip0;
    if(fp !== pid) await pushEvent(fp, acc.p, { k: 'cmt', cid: c.id, owner: fp, deck: id, dn: acc.entry.n, x: snip });
    const others = [...new Set(so.cm.map(o=>o.by))].filter(o=>o !== pid && o !== fp && !farHandle(o)).slice(0, 20);
    { const up = c.to && so.cm.find(o=>o.id === c.to); if(up && farHandle(up.by)) await fedNote(db, fp, up.by, 'reply', c.name, id, acc.entry.n, c.id); }   // 4.116
    for(const o of others) await cmTell(o, acc, c, { k: 're', cid: c.id, owner: fp, deck: id, dn: acc.entry.n, x: snip });
    return json({ ok: true, comment: { id: c.id, publicReply: !!c.pub, name: c.name, by: pid, av: (me && looks(me).av) || '', to: c.to || '', own: fp === pid, x: c.x, t: c.t, card: c.card || '', re: c.re || '', mine: true, del: true } });
  }
  if(a === 'uncomment'){
    const acc = await cmAccess(true); if(acc.err) return acc.err;
    const { fp, id } = acc, cid = String(body.cid || '');
    const so = await socialOf(fp, id);
    const c = cmSeen(acc, so).find(o=>o.id === cid);
    if(!c) return json({ ok: true });
    if(c.by !== pid && fp !== pid) return json({ ok: false, error: 'mine' }, 403);
    so.cm = so.cm.filter(o=>o.id !== cid);
    await st.setJSON('ps:' + fp + ':' + id, so);
    return json({ ok: true });
  }
  /* ---------- 4.1: suggested cuts and adds on a deck -- one list per deck,
     seen by the owner and everyone who sees the deck; the writer and the
     owner may change or remove an entry ---------- */
  if(a === 'sgadd' || a === 'sgedit' || a === 'sgdel'){
    const fp = String(body.pid || ''), id = String(body.id || '');
    const acc = await deckAccess(fp, id); if(acc.err) return acc.err;
    if(!(await underLimit(db, 'sg|' + pid, 200))) return json({ ok: false, error: 'limit' }, 429);
    const so = await socialOf(fp, id);
    so.sg = so.sg || [];
    const k = body.k === 'cut' ? 'cut' : 'add';
    const card = str(String(body.card || '').trim(), 120), x = str(String(body.x || '').trim(), 400);
    const n = Math.max(1, Math.min(99, +body.n || 1));
    const out = (e)=>({ id: e.id, k: e.k, card: e.card, n: e.n || 1, x: e.x || '', name: e.name || '', t: e.t, upd: e.upd || 0, ename: e.ename || '', mine: e.by === pid, edit: true });
    if(a === 'sgadd'){
      if(!card) return json({ ok: false, error: 'empty' }, 400);
      const e = { id: newCode(), by: pid, name: (me && me.name) || '', k, card, n, x, t: Date.now() };
      so.sg = so.sg.concat([e]).slice(-MAX_SG);
      await st.setJSON('ps:' + fp + ':' + id, so);
      const snip = (k === 'cut' ? '\u2212 ' : '+ ') + card;
      if(fp !== pid) await pushEvent(fp, acc.p, { k: 'sgn', owner: fp, deck: id, dn: acc.entry.n, x: snip });
      return json({ ok: true, item: out(e) });
    }
    const e = so.sg.find(o=>o.id === String(body.sid || ''));
    if(!e) return json({ ok: false, error: 'gone' }, 404);
    if(e.by !== pid && fp !== pid) return json({ ok: false, error: 'mine' }, 403);
    if(a === 'sgdel'){ so.sg = so.sg.filter(o=>o !== e); await st.setJSON('ps:' + fp + ':' + id, so); return json({ ok: true }); }
    if(card) e.card = card;
    e.k = k; e.n = n; e.x = x; e.upd = Date.now(); e.ename = (me && me.name) || '';
    await st.setJSON('ps:' + fp + ':' + id, so);
    // the other side hears of a change to their entry, or to a suggestion on their deck
    const to = e.by !== pid ? e.by : (fp !== pid ? fp : '');
    if(to){ const p = to === fp ? acc.p : await getP(to); if(p) await pushEvent(to, p, { k: 'sgn', owner: fp, deck: id, dn: acc.entry.n, x: (e.k === 'cut' ? '\u2212 ' : '+ ') + e.card, ed: 1 }); }
    return json({ ok: true, item: out(e) });
  }
  if(a === 'inbox'){
    const since = +body.since || 0; let on; const act = {};
    await bindGone(db).catch(()=>{});   // 4.115
    if(body.fg){   // 4.78: the app is open; the Android app's own check in the background does not count
      await socTables(db);
      if(me && me.prefs && me.prefs.seen === false) await db.prepare('DELETE FROM prof_seen WHERE pid = ?').bind(pid).run();   // 4.79: not kept at all, so nobody can be told
      else await db.prepare('INSERT INTO prof_seen (pid, t, act) VALUES (?, ?, ?) ON CONFLICT (pid) DO UPDATE SET t = excluded.t, act = excluded.act WHERE prof_seen.t < excluded.t - 60000').bind(pid, Date.now(), ACTS.includes(body.do) ? body.do : '').run();
      const m = await seenOf(db, (me && me.friends) || [], act); on = {}; for(const f of (me && me.friends) || []) on[f] = m[f] || 0;
    }
    const box = (await st.get('pn:' + pid, { type: 'json' })) || { seq: 0, ev: [] };
    const rs = box.rs || { s: 0, r: [] }, isRead = (e)=>e.n <= (+rs.s || 0) || (rs.r || []).includes(e.n);   // 4.165: read on another device: no notice here
    return json({ ok: true, pid, now: Date.now(), ...('fg' in body ? {} : { rv: await liveVersion(req, env) }), on, act, rs, last: box.seq || 0, events: (box.ev || []).filter(e=>e.n > since && ('fg' in body || !isRead(e)) && e.k !== 'msg' && (e.k !== 'bnew' || body.bn || !('fg' in body)) && (e.k !== 'ginv' || body.gv || !('fg' in body)) && (!/^play/.test(e.k) || body.pl || !('fg' in body)))   /* 4.141: an older app has no words for a play invitation */
      .map(e=>'fg' in body || e.x || !farHandle(e.owner) ? e : { ...e, x: '\u2026' }), prefs: Object.assign({ new: true, upd: true, like: true, cmt: true, trd: true, seen: true, play: true }, (me && me.prefs) || {}) });
  }
  if(a === 'read'){   // 4.165: what this player has read, kept with the inbox so every device of the account agrees
    const box = (await st.get('pn:' + pid, { type: 'json' })) || { seq: 0, ev: [] }, old = box.rs || { s: 0, r: [] }, top = box.seq || 0;
    const s = Math.max(+old.s || 0, Math.min(Math.max(0, Math.floor(+body.s || 0)), top));
    const r = [...new Set((old.r || []).concat(Array.isArray(body.r) ? body.r.slice(0, 80) : []).map(x=>Math.floor(+x)).filter(x=>x > s && x <= top))].sort((x, y)=>x - y).slice(-60);
    if(s !== (+old.s || 0) || r.join() !== (old.r || []).join()){ box.rs = { s, r }; await st.setJSON('pn:' + pid, box); }
    return json({ ok: true, rs: { s, r } });
  }
  if(a === 'prefs'){
    me = me || fresh();
    const p = body.prefs || {};
    const was = me.prefs || {}; me.prefs = {}; PREF_KEYS.forEach(k=>{ me.prefs[k] = (k in p ? p[k] : was[k]) !== false; });   // 4.78: an older app does not know every switch
    await putP(pid, me);
    if(me.prefs.seen === false){ await socTables(db); await db.prepare('DELETE FROM prof_seen WHERE pid = ?').bind(pid).run(); }
    return json({ ok: true, prefs: me.prefs });
  }
  /* ---------- 3.40: playgroups ---------- */
  const askedOk = (g, who)=>Date.now() - (((g && g.asked) || {})[who] || 0) < GROUP_INVITE_DAYS * 86400000;   // asked by name, inside the app
  const groupOut = async (gid, g)=>{
    const members = [];
    for(const m of g.members || []){ const p = m === pid ? me : await getP(m); if(p) members.push({ pid: m, name: p.name || '', n: (p.decks || []).length, t: p.t || 0, me: m === pid }); }
    const asked = Object.keys(g.asked || {}).filter(x=>askedOk(g, x) && !(g.members || []).includes(x));   // 4.133
    const far = farIn(g);   // 4.139: friends from the other Deckhand
    return { gid, name: g.name || '', mine: g.by === pid, members, ...(asked.length ? { asked } : {}), ...(far.length ? { far } : {}) };
  };
  const newInvite = async (gid, g)=>{
    let code = '';
    for(let i = 0; i < 5; i++){ code = newCode(); if(!(await st.get('gi:' + code))) break; }
    await st.setJSON('gi:' + code, { gid, t: Date.now() });
    if(g.code && g.code !== code) await st.delete('gi:' + g.code);
    g.code = code; g.ct = Date.now();
    await st.setJSON('g:' + gid, g);
    return code;
  };
  const inviteOf = async (body)=>{
    if(body.gid){ const gid = String(body.gid), g = await getG(gid); return g && ((g.members || []).includes(pid) || askedOk(g, pid)) ? { gid, g } : null; }   // 4.133
    const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^G(?=[A-Z0-9]{8}$)/, '');
    const inv = code.length === 8 ? await st.get('gi:' + code, { type: 'json' }) : null;
    if(!inv || Date.now() - (inv.t || 0) > GROUP_INVITE_DAYS * 86400000) return null;
    const g = await getG(inv.gid);
    return g && g.code === code ? { gid: inv.gid, g } : null;
  };
  if(a === 'gcreate'){
    if(!(await underLimit(db, 'pg|' + pid, 20))) return json({ ok: false, error: 'limit' }, 429);
    me = me || fresh();
    me.groups = me.groups || [];
    if(me.groups.length >= MAX_GROUPS) return json({ ok: false, error: 'full' }, 400);
    const name = str(String(body.name || '').trim(), 40);
    if(!name) return json({ ok: false, error: 'name' }, 400);
    let gid = '';
    for(let i = 0; i < 5; i++){ gid = newCode() + newCode().slice(0, 2); if(!(await st.get('g:' + gid))) break; }
    const g = { name, by: pid, t: Date.now(), members: [pid] };
    me.groups.push(gid);
    await putP(pid, me);
    await newInvite(gid, g);
    return json({ ok: true, group: await groupOut(gid, g) });
  }
  if(a === 'ginvite'){
    const gid = String(body.gid || ''), g = await getG(gid);
    if(!g || !(g.members || []).includes(pid)) return json({ ok: false, error: 'group' }, 403);
    if(!(await underLimit(db, 'pgi|' + pid, 40))) return json({ ok: false, error: 'limit' }, 429);
    const old = g.code && Date.now() - (g.ct || 0) < (GROUP_INVITE_DAYS - 7) * 86400000;
    const code = old && !body.renew ? g.code : await newInvite(gid, g);
    return json({ ok: true, code });
  }
  if(a === 'gask'){   // 4.133: ask a friend into the group, without a link
    const gid = String(body.gid || ''), to = String(body.pid || ''), g = await getG(gid);
    if(!g || !(g.members || []).includes(pid)) return json({ ok: false, error: 'group' }, 403);
    if(farHandle(to)){   // 4.139: a friend on the other server gets a page of their own
      const e = await active(db, pid, to).catch(()=>null); if(!e || e.st !== 'accepted') return json({ ok: false, error: 'friend' }, 403);
      g.far = g.far || {}; let x = g.far[to]; const l = farIn(g);
      if(x && !l.some(y=>y.pid === to)){ await farDrop(st, g, to); x = null; }
      if(!x && g.members.length + l.length >= MAX_MEMBERS) return json({ ok: false, error: 'full' }, 400);
      if(!(await underLimit(db, 'pgi|' + pid, 40))) return json({ ok: false, error: 'limit' }, 429);
      if(!x){ x = g.far[to] = { n: str(e.name || '', 40), by: pid, t: Date.now(), i: crypto.randomUUID(), k: newKey(), s: '' }; await st.setJSON('gf:' + x.k, { gid, h: to }); }
      const url = new URL(req.url).origin + '/g/group-' + x.k;
      if(!x.in && x.s !== 'sent') x.s = await fedInvite(env, pid, to, x.i, url, 'playgroup').catch(()=>'');
      await st.setJSON('g:' + gid, g);
      return json({ ok: true, sent: x.s === 'sent', member: !!x.in, url, group: await groupOut(gid, g) });
    }
    if(!((me && me.friends) || []).includes(to)) return json({ ok: false, error: 'friend' }, 403);
    if(g.members.includes(to)) return json({ ok: true, member: true });
    if(g.members.length >= MAX_MEMBERS) return json({ ok: false, error: 'full' }, 400);
    if(!(await underLimit(db, 'pgi|' + pid, 40))) return json({ ok: false, error: 'limit' }, 429);
    const p = await getP(to); if(!p) return json({ ok: false, error: 'friend' }, 403);
    const again = Date.now() - ((g.asked || {})[to] || 0) < 86400000;   // one message a day for the same group
    if(!again){
      g.asked = Object.fromEntries(Object.entries(g.asked || {}).filter(([k])=>askedOk(g, k)).slice(-60)); g.asked[to] = Date.now();
      await st.setJSON('g:' + gid, g);
      await pushEvent(to, p, { k: 'ginv', gid, gn: g.name || '', x: g.name || '' });
    }
    return json({ ok: true });
  }
  if(a === 'gfaroff'){   // 4.139: take a friend from the other server out of the group: who asked them, or who made the group
    const gid = String(body.gid || ''), to = String(body.pid || ''), g = await getG(gid), x = g && (g.far || {})[to];
    if(!g || !(g.members || []).includes(pid) || (x && x.by !== pid && g.by !== pid)) return json({ ok: false, error: 'group' }, 403);
    if(await farDrop(st, g, to)) await st.setJSON('g:' + gid, g);
    return json({ ok: true, group: await groupOut(gid, g) });
  }
  if(a === 'gpeek'){
    if(!(await underLimit(db, 'pgp|' + await sha(ip), 120))) return json({ ok: false, error: 'limit' }, 429);
    const iv = await inviteOf(body);
    if(!iv) return json({ ok: false, error: 'code' }, 404);
    const owner = await getP(iv.g.by);
    return json({ ok: true, gid: iv.gid, name: iv.g.name || '', owner: (owner && owner.name) || '', n: (iv.g.members || []).length, member: (iv.g.members || []).includes(pid) });
  }
  if(a === 'gjoin'){
    if(!(await underLimit(db, 'pa|' + await sha(ip), 60))) return json({ ok: false, error: 'limit' }, 429);
    const iv = await inviteOf(body);
    if(!iv) return json({ ok: false, error: 'code' }, 404);
    const { gid, g } = iv;
    me = me || fresh();
    if(typeof body.name === 'string' && !me.name) me.name = noMail(str(body.name.trim(), 40));
    me.groups = me.groups || [];
    g.members = g.members || [];
    if(!g.members.includes(pid)){
      if(g.members.length >= MAX_MEMBERS) return json({ ok: false, error: 'full' }, 400);
      if(me.groups.length >= MAX_GROUPS) return json({ ok: false, error: 'many' }, 400);
      g.members.push(pid); if(g.asked) delete g.asked[pid];
      await st.setJSON('g:' + gid, g);
      for(const m of g.members){ if(m === pid) continue; const p = await getP(m); if(p) await pushEvent(m, p, { k: 'gjoin', gid, gn: g.name || '' }); }
    }
    if(!me.groups.includes(gid)) me.groups.push(gid);
    await putP(pid, me);
    return json({ ok: true, group: await groupOut(gid, g) });
  }
  if(a === 'gleave'){
    const gid = String(body.gid || ''), g = await getG(gid);
    if(me){ me.groups = (me.groups || []).filter(x=>x !== gid); await putP(pid, me); }
    if(g){
      g.members = (g.members || []).filter(x=>x !== pid);
      if(!g.members.length){ await farDropAll(st, g); await st.delete('g:' + gid); if(g.code) await st.delete('gi:' + g.code); }
      else { if(g.by === pid) g.by = g.members[0]; await st.setJSON('g:' + gid, g); }
    }
    return json({ ok: true });
  }
  if(a === 'grename'){
    const gid = String(body.gid || ''), g = await getG(gid);
    if(!g || g.by !== pid) return json({ ok: false, error: 'group' }, 403);
    const name = str(String(body.name || '').trim(), 40);
    if(!name) return json({ ok: false, error: 'name' }, 400);
    g.name = name; await st.setJSON('g:' + gid, g);
    return json({ ok: true });
  }
  /* ---------- 3.41: games played together ---------- */
  const PID_RE = /^[0-9a-f]{16}$/;
  const cleanGame = (g)=>{
    if(!g || !ID_RE.test(String(g.id || ''))) return null;
    const players = (Array.isArray(g.players) ? g.players : []).slice(0, 10).map(p=>({
      pid: PID_RE.test((p && p.pid) || '') ? p.pid : '', name: str(p && p.name, 40), cmdr: str(p && p.cmdr, 160),
      art: /^https:\/\/cards\.scryfall\.io\//.test((p && p.art) || '') ? str(p.art, 300) : '',
      place: Math.max(0, Math.min(10, Math.round(+(p && p.place) || 0))), win: !!(p && p.win), first: !!(p && p.first) }));
    if(players.length < 2) return null;
    const more = {}; if(['basic', 'draft'].includes(g.kind)) more.kind = g.kind; if(Array.isArray(g.gw)) more.gw = g.gw.slice(0, 2).map(x=>Math.max(0, Math.min(9, Math.round(+x || 0)))); if(g.name) more.name = str(g.name, 60);
    if(typeof g.f === 'string' && g.f.length <= 120000 && g.f[0] === '{') more.f = g.f;
    return { ...more, id: str(g.id, 40), t: +g.t || Date.now(), fmt: str(g.fmt, 20), dur: Math.max(0, Math.min(864e5, +g.dur || 0)), rounds: Math.max(0, Math.min(99, Math.round(+g.rounds || 0))), players };
  };
  const linkedOf = (g)=>[...new Set(((g && g.players) || []).map(p=>p.pid).filter(Boolean))];
  const listAdd = async (k, v, max)=>{ const a = (await st.get(k, { type: 'json' })) || []; if(!a.includes(v)){ a.push(v); await st.setJSON(k, a.slice(-max)); } };
  const listDel = async (k, v)=>{ const a = (await st.get(k, { type: 'json' })) || []; if(a.includes(v)){ const b = a.filter(x=>x !== v); if(b.length) await st.setJSON(k, b); else await st.delete(k); } };
  // 4.127: what is new for a player who did not post it: [key, time, gone?], the newest last
  const newsFor = async (l, key, gone)=>{ for(const lp of l){ if(lp === pid) continue; const a = ((await st.get('pgn:' + lp, { type: 'json' })) || []).filter(x=>x[0] !== key); a.push(gone ? [key, Date.now(), 1] : [key, Date.now()]); await st.setJSON('pgn:' + lp, a.slice(-MAX_GAMES)); } };
  // the groups in which at least two of these players sit
  const sharedGroups = async (pids, profs)=>{
    const out = [], seen = new Set();
    for(const lp of pids){
      for(const gid of (profs[lp] && profs[lp].groups) || []){
        if(seen.has(gid)) continue; seen.add(gid);
        const g = await getG(gid); if(!g) continue;
        if(pids.filter(x=>(g.members || []).includes(x) && ((profs[x] && profs[x].groups) || []).includes(gid)).length >= 2) out.push(gid);
      }
    }
    return out;
  };
  const unlist = async (key, old)=>{
    for(const lp of old.pids || []) await listDel('pgl:' + lp, key);
    for(const gid of old.gids || []) await listDel('pgg:' + gid, key);
  };
  /* ---------- 4.0: loans, trades, proposals, challenges ---------- */
  const names60 = (a)=>(Array.isArray(a) ? a : String(a || '').split(/\n/)).map(x=>str(String(x || '').trim(), 140)).filter(Boolean).slice(0, 60);
  /* 4.119: a trade names exact copies: printing, foil and amount. The plain
     lines stay beside them, for an app that does not know better. */
  const tCards = (a)=>(Array.isArray(a) ? a : []).slice(0, 200).map(c=>{
    const n = str(String((c && c.n) || '').trim(), 140); if(!n) return null;
    const o = { n, q: Math.max(1, Math.min(99, Math.round(+c.q) || 1)) };
    if(/^[a-z0-9]{2,8}$/i.test(c.s || '')) o.s = c.s.toLowerCase();
    if(/^[\w\u2605\u2020-]{1,12}$/.test(c.cn || '')) o.cn = String(c.cn);
    if(c.f) o.f = 1;
    if(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(c.id || '')) o.id = c.id;
    if(+c.e >= 0 && +c.e < 1e6 && c.e != null) o.e = Math.round(c.e * 100) / 100;
    return o;
  }).filter(Boolean);
  const tLines = (a)=>a.map(c=>c.q + ' ' + c.n);
  const xOut = async (x)=>{
    const other = x.by === pid ? x.to : x.by;
    const p = other === pid ? me : await getP(other);
    return Object.assign({}, x, { mine: x.by === pid, other, oname: (p && p.name) || '' });
  };
  const xSummary = (x)=>{
    const d = x.data || {};
    const list = (a)=>(a || []).slice(0, 3).join(', ') + ((a || []).length > 3 ? ' +' + ((a || []).length - 3) : '');
    if(x.k === 'lend') return list(d.cards);
    if(x.k === 'trade') return list(d.give) + ' \u21c4 ' + list(d.want);
    if(x.k === 'sug') return (d.dn || '') + ': ' + [(d.add || []).length ? '+' + list(d.add) : '', (d.rem || []).length ? '\u2212' + list(d.rem) : ''].filter(Boolean).join(' ');
    if(x.k === 'chal') return (d.deck || '') + (d.tdeck ? ' vs ' + d.tdeck : '') + ' \u00b7 bo' + (d.bo || 3);
    return '';
  };
  // 4.27: the parts a notice needs to say what it is about -- for a trade
  // what the receiver gets (g) and gives (w), for a suggestion its deck
  const xParts = (x, forBy)=>{
    const d = x.data || {}, list = (a)=>(a || []).slice(0, 4).join(', ') + ((a || []).length > 4 ? ' +' + ((a || []).length - 4) : '');
    if(x.k === 'trade') return forBy ? { g: list(d.want), w: list(d.give) } : { g: list(d.give), w: list(d.want) };
    if(x.k === 'sug') return { dn: d.dn || '', deck: d.deck || '' };
    if(x.k === 'lend') return { n: (d.cards || []).length };
    return {};
  };
  /* 4.129: the same words for a friend on the other server; those trades have a longer number */
  const farX = (v)=>/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(String(v || '')), farErr = (r)=>json({ ok: false, error: r.error });
  if(a === 'xnew' && body.k === 'trade' && farHandle(body.to)){
    if(!(await underLimit(db, 'px|' + pid, 120))) return json({ ok: false, error: 'limit' }, 429);
    const b = body.data || {}, r = await farPropose(env, pid, String(body.to), tCards(b.want), tCards(b.give), str(String(b.note || '').trim(), 300), body.re ? String(body.re) : '');
    return r.error ? farErr(r) : json({ ok: true, item: r.item });
  }
  if((a === 'xans' || a === 'xcut') && farX(body.xid)){
    if(!(await underLimit(db, 'pxc|' + pid, 400))) return json({ ok: false, error: 'limit' }, 429);
    const op = a === 'xcut' ? 'remove' : { ok: 'accept', no: 'decline', gone: 'off' }[body.st]; if(!op) return json({ ok: false, error: 'move' }, 403);
    const r = await farChange(env, pid, body.xid, op, body.side === 'give' ? 'give' : 'want', Math.round(+body.i), body.n);
    return r.error ? farErr(r) : json({ ok: true, item: r.item });
  }
  if(a === 'fwants') return json(await (async ()=>{ const r = farHandle(body.pid) ? await farWants(env, pid, String(body.pid)) : { error: 'id' }; return r.error ? { ok: false, error: r.error } : { ok: true, ...r }; })());
  if(a === 'xnew'){
    if(!(await underLimit(db, 'px|' + pid, 120))) return json({ ok: false, error: 'limit' }, 429);
    const k = String(body.k || ''), to = String(body.to || '');
    if(!X_KINDS.includes(k) || !/^[0-9a-f]{16}$/.test(to) || to === pid) return json({ ok: false, error: 'kind' }, 400);
    const tp = await getP(to);
    if(!tp || !canSee(to, tp)) return json({ ok: false, error: 'friend' }, 403);
    const b = body.data || {}, data = { note: str(String(b.note || '').trim(), 300) };
    if(k === 'lend'){ data.cards = names60(b.cards); if(!data.cards.length) return json({ ok: false, error: 'empty' }, 400); }
    if(k === 'trade' && b.v === 2){ data.v = 2; data.gc = tCards(b.give); data.wc = tCards(b.want); data.give = tLines(data.gc); data.want = tLines(data.wc); }
    else if(k === 'trade'){ data.give = names60(b.give); data.want = names60(b.want); }
    if(k === 'trade'){ if(!data.give.length && !data.want.length) return json({ ok: false, error: 'empty' }, 400); }
    const re = k === 'trade' && body.re ? String(body.re) : '';   // 4.120
    if(re){
      const o = /^[A-Z0-9]{12}$/.test(re) ? await st.get('px:' + re, { type: 'json' }) : null;
      if(!o || o.k !== 'trade' || o.st !== 'open' || o.by !== to || o.to !== pid) return json({ ok: false, error: 'gone' }, 409);
      data.re = 1;
    }
    if(k === 'sug'){
      const id = String(b.deck || ''), e = (tp.decks || []).find(d=>d.id === id);
      if(!e) return json({ ok: false, error: 'gone' }, 404);
      data.deck = id; data.dn = e.n; data.add = names60(b.add); data.rem = names60(b.rem);
      if(!data.add.length && !data.rem.length) return json({ ok: false, error: 'empty' }, 400);
    }
    if(k === 'chal'){ data.deck = str(b.deck, 120); data.tdeck = str(b.tdeck, 120); data.bo = [1, 3, 5, 7].includes(+b.bo) ? +b.bo : 3; data.score = {}; }
    me = me || fresh();
    const xid = newCode() + newCode().slice(0, 4);
    const x = { xid, k, by: pid, to, t: Date.now(), upd: Date.now(), st: 'open', data };
    await st.setJSON('px:' + xid, x);
    await listAdd('pxl:' + pid, xid, MAX_X); await listAdd('pxl:' + to, xid, MAX_X);
    if(re){ await st.delete('px:' + re); await listDel('pxl:' + pid, re); await listDel('pxl:' + to, re); }
    await pushEvent(to, tp, Object.assign({ k, xid, x: xSummary(x) }, xParts(x, false), re ? { re: 1 } : {}));
    return json({ ok: true, item: await xOut(x) });
  }
  if(a === 'xans'){
    const xid = String(body.xid || ''), nst = String(body.st || '');
    if(!/^[A-Z0-9]{12}$/.test(xid)) return json({ ok: false, error: 'id' }, 400);
    const x = await st.get('px:' + xid, { type: 'json' });
    if(!x || (x.by !== pid && x.to !== pid)) return json({ ok: false, error: 'gone' }, 404);
    const recv = x.to === pid, maker = x.by === pid;
    const okMove = (nst === 'ok' || nst === 'no') ? recv && x.st === 'open'
      : nst === 'back' ? (x.k === 'lend' && maker)
      : nst === 'gone' ? (maker || (x.k === 'lend' && recv) || (x.k === 'trade' && recv && x.st === 'ok'))   // 4.25: a loan can be undone by either side; 4.119: so can an agreed trade
      : nst === 'done' ? (x.k === 'sug' ? recv : maker && !(x.data && x.data.v === 2)) : false;   // 4.119: xdone, for each side its own
    if(!okMove) return json({ ok: false, error: 'move' }, 403);
    if(nst === 'gone'){
      await st.delete('px:' + xid); await listDel('pxl:' + x.by, xid); await listDel('pxl:' + x.to, xid);
      // 4.25: an undone loan is told to the other side
      if(x.k === 'lend' || (x.k === 'trade' && x.st === 'ok' && !(x.dn && x.dn[recv ? x.by : x.to]))){ const other = recv ? x.by : x.to, op = await getP(other); if(op) await pushEvent(other, op, Object.assign({ k: 'xans', xid, kk: x.k, st: 'gone', x: xSummary(x) }, xParts(x, other === x.by))); }
      return json({ ok: true, item: null });
    }
    x.st = nst; x.upd = Date.now();
    await st.setJSON('px:' + xid, x);
    const other = recv ? x.by : x.to, op = await getP(other);
    if(op) await pushEvent(other, op, Object.assign({ k: 'xans', xid, kk: x.k, st: nst, x: xSummary(x) }, xParts(x, other === x.by)));
    return json({ ok: true, item: await xOut(x) });
  }
  /* 4.119: a card that does not come along after all, out of a trade that is
     still open or agreed -- by either side, until one of them is done */
  if(a === 'xcut'){
    const xid = String(body.xid || ''), side = body.side === 'give' ? 'gc' : 'wc', i = Math.round(+body.i);
    const x = /^[A-Z0-9]{12}$/.test(xid) ? await st.get('px:' + xid, { type: 'json' }) : null;
    if(!x || (x.by !== pid && x.to !== pid)) return json({ ok: false, error: 'gone' }, 404);
    if(x.k !== 'trade' || !x.data || x.data.v !== 2 || !['open', 'ok'].includes(x.st) || x.dn) return json({ ok: false, error: 'move' }, 403);
    const l = x.data[side], c = l && l[i];
    if(!c || c.n !== body.n) return json({ ok: false, error: 'card' }, 409);
    if(!(await underLimit(db, 'pxc|' + pid, 400))) return json({ ok: false, error: 'limit' }, 429);
    l.splice(i, 1); x.data.give = tLines(x.data.gc); x.data.want = tLines(x.data.wc); x.upd = Date.now();
    const left = x.data.gc.length + x.data.wc.length, other = x.by === pid ? x.to : x.by, op = await getP(other);
    if(left) await st.setJSON('px:' + xid, x);
    else { await st.delete('px:' + xid); await listDel('pxl:' + x.by, xid); await listDel('pxl:' + x.to, xid); }
    if(op) await pushEvent(other, op, { k: 'xans', xid, kk: 'trade', st: 'cut', x: c.n });
    return json({ ok: true, item: left ? await xOut(x) : null });
  }
  /* 4.119: when you see each other. Everyone finishes for their own
     collection; the trade is over once both have. */
  if(a === 'xdone'){
    const ids = [...new Set((Array.isArray(body.xids) ? body.xids : []).map(String))].filter(i=>/^[A-Z0-9]{12}$/.test(i)).slice(0, 60);
    const items = [], fresh1 = new Map();
    let err = '';   // 4.129: trades with the other server, one after another
    for(const xid of [...new Set((Array.isArray(body.xids) ? body.xids : []).map(String))].filter(farX).slice(0, 12)){ const r = await farChange(env, pid, xid, 'finish'); if(r.item) items.push(r.item); else err = r.error || err; }
    for(const xid of ids){
      const x = await st.get('px:' + xid, { type: 'json' });
      if(!x || x.k !== 'trade' || !x.data || (x.by !== pid && x.to !== pid) || !['ok', 'done'].includes(x.st)) continue;
      const other = x.by === pid ? x.to : x.by;
      if(!(x.dn && x.dn[pid])){
        x.dn = Object.assign({}, x.dn, { [pid]: Date.now() }); x.upd = Date.now();
        if(x.dn[other]) x.st = 'done'; else fresh1.set(other, (fresh1.get(other) || []).concat([x]));
        await st.setJSON('px:' + xid, x);
      }
      items.push(await xOut(x));
    }
    for(const [other, l] of fresh1){ const op = await getP(other); if(op) await pushEvent(other, op, { k: 'xans', xid: l[0].xid, kk: 'trade', st: 'done', x: xSummary(l[0]) }); }
    return json({ ok: true, items, ...(err ? { err } : {}) });
  }
  if(a === 'xlist'){
    const ids = (await st.get('pxl:' + pid, { type: 'json' })) || [];
    const items = [];
    for(const xid of ids.slice().reverse()){ const x = await st.get('px:' + xid, { type: 'json' }); if(x) items.push(await xOut(x)); }
    const far = await farTrades(env, pid);   // 4.129
    return json({ ok: true, pid, items: items.concat(far.items), ...(far.on === undefined ? {} : { far: far.on, fw: far.wants }) });
  }
  // 4.0: a game both sides of an accepted challenge played counts for it
  const chalScore = async (g, pids, profs)=>{
    try{
      const w = g.players.find(p=>p.win); if(!w || !w.pid) return;
      const seen = new Set();
      for(const lp of pids){
        for(const xid of (await st.get('pxl:' + lp, { type: 'json' })) || []){
          if(seen.has(xid)) continue; seen.add(xid);
          const x = await st.get('px:' + xid, { type: 'json' });
          if(!x || x.k !== 'chal' || x.st !== 'ok' || !pids.includes(x.by) || !pids.includes(x.to)) continue;
          if(w.pid !== x.by && w.pid !== x.to) continue;
          const sc = x.data.score = x.data.score || {};
          sc[w.pid] = (sc[w.pid] || 0) + 1;
          x.upd = Date.now();
          if(sc[w.pid] >= Math.ceil((x.data.bo || 3) / 2)){
            x.st = 'done'; x.data.winner = w.pid;
            for(const o of [x.by, x.to]){ const p = profs[o] || await getP(o); if(p && o !== pid) await pushEvent(o, p, { k: 'xans', xid, kk: 'chal', st: 'done', x: ((profs[w.pid] && profs[w.pid].name) || w.name || '') }); }
          }
          await st.setJSON('px:' + xid, x);
        }
      }
    }catch(e){}
  };
  if(a === 'cal') return json(await agendaOp(db, body, { pid, me }, { getP, getG, isFriend, push: pushEvent, limit: (k, n)=>underLimit(db, k, n), seal: (x)=>sealText(env, x), open: (x)=>openText(env, x),   // 4.141: the play calendar
    mkGroup: async (name, others)=>{   // 4.143: a game night's chat becomes a playgroup; the other players are asked in, as with "ask a friend"
      me = me || fresh(); me.groups = me.groups || [];
      if(me.groups.length >= MAX_GROUPS) return { error: 'full' };
      if(!(await underLimit(db, 'pg|' + pid, 20))) return { error: 'limit' };
      let gid = ''; for(let i = 0; i < 5; i++){ gid = newCode() + newCode().slice(0, 2); if(!(await st.get('g:' + gid))) break; }
      const g = { name: str(String(name || '').trim(), 40) || 'Magic', by: pid, t: Date.now(), members: [pid], asked: {} }, ask = others.filter(x=>/^[0-9a-f]{16}$/.test(x)).slice(0, MAX_MEMBERS - 1);
      for(const x of ask) g.asked[x] = Date.now();
      me.groups.push(gid); await putP(pid, me); await newInvite(gid, g);
      for(const x of ask){ const p = await getP(x); if(p) await pushEvent(x, p, { k: 'ginv', gid, gn: g.name, x: g.name }); }
      return { gid };
    } }));
  if(a === 'draft') return json(await draftOp(db, body, { pid, name: (me && me.name) || '' }, { getP, canSee, push: pushEvent, clock: wakeClock, wclock: (...a)=>webClock(db, ...a).catch(()=>{}), far: (other, inviteId, code)=>fedInvite(env, pid, other, inviteId, new URL(req.url).origin + '/g/draft-' + code) }, underLimit));   // 4.127
  if(a === 'gpost'){
    if(/_[0-9a-f]{6}$/.test(String((body.game && body.game.id) || ''))) return json({ ok: true });   // 4.127: a game that came from a friend is already here
    if(!(await underLimit(db, 'pgm|' + pid, 400))) return json({ ok: false, error: 'limit' }, 429);
    const g = cleanGame(body.game);
    if(!g) return json({ ok: false, error: 'game' }, 400);
    const pids = linkedOf(g);
    if(pids.length < 2) return json({ ok: false, error: 'alone' }, 400);
    const profs = { [pid]: me || fresh() };
    for(const lp of pids){
      if(lp === pid) continue;
      const p = await getP(lp);
      if(!p || !canSee(lp, p)) return json({ ok: false, error: 'friend' }, 403);
      profs[lp] = p;
    }
    const key = pid + ':' + g.id;
    const old = await st.get('pgm:' + key, { type: 'json' });
    const gids = await sharedGroups(pids, profs), same = old && [old.pids, old.gids].join('|') === [pids, gids].join('|');
    if(old && !same) await unlist(key, old);
    await st.setJSON('pgm:' + key, Object.assign({}, g, { by: pid, pids, gids, pt: Date.now() }));
    if(!same){
      for(const lp of pids) await listAdd('pgl:' + lp, key, MAX_GAMES);
      for(const gid of gids) await listAdd('pgg:' + gid, key, MAX_GROUP_GAMES);
    }
    if(old) await newsFor((old.pids || []).filter(x=>!pids.includes(x)), key, 1);
    await newsFor(pids, key);
    if(!old && g.kind !== 'draft') await chalScore(g, pids, profs);   // 4.0
    if(!old && !body.quiet){
      const w = g.players.find(p=>p.win);
      for(const lp of pids){ if(lp !== pid) await pushEvent(lp, profs[lp], { k: 'game', gm: key, x: (w && (profs[w.pid] ? profs[w.pid].name : w.name)) || '' }); }
    }
    return json({ ok: true, key, gids });
  }
  if(a === 'gdel'){
    const key = pid + ':' + str(body.id, 40);
    const old = await st.get('pgm:' + key, { type: 'json' });
    if(old){ await unlist(key, old); await st.delete('pgm:' + key); await newsFor(old.pids || [], key, 1); }
    return json({ ok: true });
  }
  if(a === 'gfull'){   // 4.127
    const since = +body.since || 0, l = ((await st.get('pgn:' + pid, { type: 'json' })) || []).filter(x=>x[1] > since).sort((x, y)=>x[1] - y[1]), cut = l.slice(0, 8), items = [];
    for(const [k, , gone] of cut){
      const g = gone ? null : await st.get('pgm:' + k, { type: 'json' }), by = k.slice(0, 16);
      if(!g){ items.push({ id: k.slice(17), by, del: 1 }); continue; }
      const { pids, gids, pt, ...x } = g; items.push(x);
    }
    return json({ ok: true, items, to: cut.length ? cut[cut.length - 1][1] : since, more: l.length > cut.length });
  }
  if(a === 'games'){
    const fp = String(body.pid || ''), gid = String(body.gid || '');
    let keys;
    if(gid){
      const g = await getG(gid);
      if(!g || !(g.members || []).includes(pid)) return json({ ok: false, error: 'group' }, 403);
      keys = (await st.get('pgg:' + gid, { type: 'json' })) || [];
    } else keys = (await st.get('pgl:' + pid, { type: 'json' })) || [];
    const names = { [pid]: (me && me.name) || '' };
    const nameOf = async (x)=>{ if(names[x] == null){ const p = await getP(x); names[x] = (p && p.name) || ''; } return names[x]; };
    const games = [];
    for(const k of keys.slice(-GAMES_OUT).reverse()){
      const g = await st.get('pgm:' + k, { type: 'json' });
      if(!g) continue;
      if(fp && !(g.pids || []).includes(fp)) continue;
      const players = [];
      for(const p of g.players || []) players.push(Object.assign({}, p, { name: (p.pid && await nameOf(p.pid)) || p.name, me: p.pid === pid }));
      games.push({ key: k, id: g.id, t: g.t, fmt: g.fmt, dur: g.dur, rounds: g.rounds, players, kind: g.kind, gw: g.gw, name: g.name, mine: g.by === pid });
    }
    return json({ ok: true, pid, games });
  }
  if(a === 'groups'){
    const out = [];
    for(const gid of (me && me.groups) || []){ const g = await getG(gid); if(g && (g.members || []).includes(pid)) out.push(await groupOut(gid, g)); }
    return json({ ok: true, pid, groups: out });
  }
  return json({ ok: false, error: 'action' }, 400);
}
