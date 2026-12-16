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
     unfriend { pid }           -> {} */
import { kvStore } from './store.js';

const MAX_SNAP = 400_000, MAX_DECKS = 80, MAX_FRIENDS = 100, INVITE_DAYS = 14;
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
      const index = [];
      for(const d of list){
        if(!d || !ID_RE.test(String(d.id || ''))) continue;
        const e = cleanEntry(d);
        if(d.snap && typeof d.snap === 'object'){
          const s = JSON.stringify(d.snap);
          if(s.length > MAX_SNAP) continue;
          await st.set('pd:' + pid + ':' + e.id, JSON.stringify({ d: d.snap, t: Date.now() }));
          e.t = Date.now();
        } else if(old.has(e.id)){ e.t = old.get(e.id).t || e.t; }
        else continue;                                   // never seen and no content: skip
        keep.add(e.id); index.push(e);
      }
      for(const d of me.decks || []) if(!keep.has(d.id)) await st.delete('pd:' + pid + ':' + d.id);
      me.decks = index;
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
  return json({ ok: false, error: 'action' }, 400);
}
