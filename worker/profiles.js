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
     prefs { prefs:{ new, upd, like, cmt } }
   Events: new (a friend's new public deck), upd (a friend changed a deck --
   at most once a day per deck, and only when its cards changed), like, cmt
   (a comment on your deck), re (a comment after yours), friend (someone
   accepted your invite). Each person picks which kinds they want. */
import { kvStore } from './store.js';

const MAX_SNAP = 400_000, MAX_DECKS = 80, MAX_FRIENDS = 100, INVITE_DAYS = 14;
const MAX_EVENTS = 60, MAX_COMMENTS = 200, UPD_GAP = 20 * 3600 * 1000;
const PREF_KEYS = ['new', 'upd', 'like', 'cmt'];
const wants = (p, k)=>!(p && p.prefs && p.prefs[k === 're' ? 'cmt' : k === 'friend' ? 'new' : k] === false);
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const sha = async (s)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(b=>b.toString(16).padStart(2, '0')).join('');
export const pidOf = async (key)=>(await sha('prof|' + key)).slice(0, 16);
const newCode = ()=>{ const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = new Uint8Array(8); crypto.getRandomValues(b); return Array.from(b).map(x=>A[x % A.length]).join(''); };
const str = (v, n)=>String(v == null ? '' : v).slice(0, n);
const cleanEntry = (d)=>({ id: str(d.id, 40), n: str(d.n, 120), cmdr: str(d.cmdr, 160), img: /^https:\/\//.test(d.img || '') ? str(d.img, 400) : '', fmt: str(d.fmt, 40), ci: str(d.ci, 5).replace(/[^WUBRGC]/g, ''), h: str(d.h, 40), t: +d.t || Date.now() });

export async function onProfileApi(req, env, json, underLimit){
  const db = env.DB;
  if(!db) return json({ ok: false, error: 'store' }, 503);
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const text = await req.text();
  if(!text || text.length > MAX_SNAP * 3) return json({ ok: false, error: 'size' }, 413);
  let body; try{ body = JSON.parse(text); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  const key = String(body.key || '');
  if(!/^[0-9a-f]{32}$/.test(key)) return json({ ok: false, error: 'key' }, 400);
  const st = kvStore(db, 'prof');
  const pid = await pidOf(key);
  const getP = async (id)=>(await st.get('p:' + id, { type: 'json' })) || null;
  const putP = (id, p)=>st.setJSON('p:' + id, p);
  let me = await getP(pid);
  const fresh = ()=>({ name: '', t: Date.now(), decks: [], friends: [] });
  const ip = req.headers.get('cf-connecting-ip') || '';
  const a = String(body.action || '');
  // 3.39: one person's notifications
  const pushEvent = async (to, toP, ev)=>{
    if(!to || to === pid || !wants(toP, ev.k)) return;
    const box = (await st.get('pn:' + to, { type: 'json' })) || { seq: 0, ev: [] };
    box.seq = (box.seq || 0) + 1;
    box.ev = (box.ev || []).concat([Object.assign({ n: box.seq, from: pid, name: (me && me.name) || '', t: Date.now() }, ev)]).slice(-MAX_EVENTS);
    await st.setJSON('pn:' + to, box);
  };
  const mutualFriends = async ()=>{
    const out = [];
    for(const f of (me && me.friends) || []){ const p = await getP(f); if(p && (p.friends || []).includes(pid)) out.push([f, p]); }
    return out;
  };
  const deckAccess = async (fp, id)=>{
    if(!/^[0-9a-f]{16}$/.test(fp) || !ID_RE.test(id)) return { err: json({ ok: false, error: 'id' }, 400) };
    const p = fp === pid ? me : await getP(fp);
    if(!p || (fp !== pid && !(p.friends || []).includes(pid))) return { err: json({ ok: false, error: 'friend' }, 403) };
    const entry = (p.decks || []).find(d=>d.id === id);
    if(!entry) return { err: json({ ok: false, error: 'gone' }, 404) };
    return { p, entry };
  };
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
    if(typeof body.name === 'string') me.name = str(body.name.trim(), 40);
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
      if(told.length){
        if(typeof body.name === 'string') me.name = me.name || '';
        const fr = await mutualFriends();
        for(const [k, e] of told.slice(0, 10)){
          me.nt[e.id] = Date.now();
          for(const [f, p] of fr) await pushEvent(f, p, { k, deck: e.id, dn: e.n, x: e.cmdr || '' });
        }
      }
    }
    me.t = Date.now();
    await putP(pid, me);
    return json({ ok: true, pid, decks: me.decks.map(d=>({ id: d.id, h: d.h })) });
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
    if(typeof body.name === 'string' && !me.name) me.name = str(body.name.trim(), 40);
    me.friends = me.friends || []; other.friends = other.friends || [];
    if(me.friends.length >= MAX_FRIENDS || other.friends.length >= MAX_FRIENDS) return json({ ok: false, error: 'full' }, 400);
    if(!me.friends.includes(inv.pid)) me.friends.push(inv.pid);
    if(!other.friends.includes(pid)) other.friends.push(pid);
    await putP(pid, me); await putP(inv.pid, other);
    await pushEvent(inv.pid, other, { k: 'friend' });   // 3.39
    return json({ ok: true, friend: { pid: inv.pid, name: other.name || '' } });
  }
  if(a === 'friends'){
    me = me || fresh();
    const out = [];
    for(const f of me.friends || []){
      const p = await getP(f);
      if(!p || !(p.friends || []).includes(pid)) continue;      // only both ways
      out.push({ pid: f, name: p.name || '', t: p.t || 0, decks: p.decks || [] });
    }
    return json({ ok: true, pid, friends: out });
  }
  if(a === 'deck'){
    const fp = String(body.pid || ''), id = String(body.id || '');
    if(!/^[0-9a-f]{16}$/.test(fp) || !ID_RE.test(id)) return json({ ok: false, error: 'id' }, 400);
    const p = await getP(fp);
    if(!p || (fp !== pid && !(p.friends || []).includes(pid))) return json({ ok: false, error: 'friend' }, 403);
    const rec = await st.get('pd:' + fp + ':' + id, { type: 'json' });
    if(!rec || !rec.d) return json({ ok: false, error: 'gone' }, 404);
    return json({ ok: true, deck: rec.d, t: rec.t || 0 });
  }
  if(a === 'unfriend'){
    const fp = String(body.pid || '');
    if(!/^[0-9a-f]{16}$/.test(fp)) return json({ ok: false, error: 'id' }, 400);
    if(me){ me.friends = (me.friends || []).filter(x=>x !== fp); await putP(pid, me); }
    const p = await getP(fp);
    if(p){ p.friends = (p.friends || []).filter(x=>x !== pid); await putP(fp, p); }
    return json({ ok: true });
  }
  /* ---------- 3.39: likes, comments, notifications ---------- */
  if(a === 'social'){
    const fp = String(body.pid || ''), id = String(body.id || '');
    const acc = await deckAccess(fp, id); if(acc.err) return acc.err;
    const so = await socialOf(fp, id);
    const names = {};
    const nameOf = async (x)=>{ if(names[x] == null){ const p = x === pid ? me : await getP(x); names[x] = (p && p.name) || ''; } return names[x]; };
    const likers = []; for(const x of so.likes || []) likers.push(await nameOf(x));
    const comments = [];
    for(const c of so.cm || []) comments.push({ id: c.id, name: c.name || await nameOf(c.by), x: c.x, t: c.t, mine: c.by === pid, del: c.by === pid || fp === pid });
    return json({ ok: true, likes: (so.likes || []).length, liked: (so.likes || []).includes(pid), likers, comments, owner: fp === pid });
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
    if(on && !had){
      so.told = so.told || [];
      if(!so.told.includes(pid)){ so.told.push(pid); await st.setJSON('ps:' + fp + ':' + id, so); await pushEvent(fp, acc.p, { k: 'like', deck: id, dn: acc.entry.n }); }
    }
    return json({ ok: true, likes: so.likes.length, liked: on });
  }
  if(a === 'comment'){
    const fp = String(body.pid || ''), id = String(body.id || '');
    const acc = await deckAccess(fp, id); if(acc.err) return acc.err;
    const x = str(String(body.x || '').trim(), 500);
    if(!x) return json({ ok: false, error: 'empty' }, 400);
    if(!(await underLimit(db, 'pc|' + pid, 150))) return json({ ok: false, error: 'limit' }, 429);
    const so = await socialOf(fp, id);
    so.cm = so.cm || [];
    const c = { id: newCode(), by: pid, name: (me && me.name) || '', x, t: Date.now() };
    so.cm = so.cm.concat([c]).slice(-MAX_COMMENTS);
    await st.setJSON('ps:' + fp + ':' + id, so);
    const snip = x.length > 90 ? x.slice(0, 88) + '\u2026' : x;
    if(fp !== pid) await pushEvent(fp, acc.p, { k: 'cmt', owner: fp, deck: id, dn: acc.entry.n, x: snip });
    const others = [...new Set(so.cm.map(o=>o.by))].filter(o=>o !== pid && o !== fp).slice(0, 20);
    for(const o of others){ const p = await getP(o); if(p) await pushEvent(o, p, { k: 're', owner: fp, deck: id, dn: acc.entry.n, x: snip }); }
    return json({ ok: true, comment: { id: c.id, name: c.name, x: c.x, t: c.t, mine: true, del: true } });
  }
  if(a === 'uncomment'){
    const fp = String(body.pid || ''), id = String(body.id || ''), cid = String(body.cid || '');
    const acc = await deckAccess(fp, id); if(acc.err) return acc.err;
    const so = await socialOf(fp, id);
    const c = (so.cm || []).find(o=>o.id === cid);
    if(!c) return json({ ok: true });
    if(c.by !== pid && fp !== pid) return json({ ok: false, error: 'mine' }, 403);
    so.cm = so.cm.filter(o=>o.id !== cid);
    await st.setJSON('ps:' + fp + ':' + id, so);
    return json({ ok: true });
  }
  if(a === 'inbox'){
    const since = +body.since || 0;
    const box = (await st.get('pn:' + pid, { type: 'json' })) || { seq: 0, ev: [] };
    return json({ ok: true, pid, last: box.seq || 0, events: (box.ev || []).filter(e=>e.n > since), prefs: Object.assign({ new: true, upd: true, like: true, cmt: true }, (me && me.prefs) || {}) });
  }
  if(a === 'prefs'){
    me = me || fresh();
    const p = body.prefs || {};
    me.prefs = {}; PREF_KEYS.forEach(k=>{ me.prefs[k] = p[k] !== false; });
    await putP(pid, me);
    return json({ ok: true, prefs: me.prefs });
  }
  return json({ ok: false, error: 'action' }, 400);
}
