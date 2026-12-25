/* Deckhand 2.87: how many people use Deckhand, for the maker only.
   Every app says once a day "this device was here" (a random device number,
   nothing else); the maker's own device (marked by SHARE_OWNER_KEY in the
   share gate) can read the totals next to what the free Cloudflare plan
   holds. Nobody else gets numbers back. */
import { kvStore, ensureTables } from './store.js';

const cleanDev = (v)=>String(v || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);
const DAY = 86400000;

export async function onSeen(req, env, json){
  if(req.method !== 'POST' || !env.DB) return json({ ok: false }, 405);
  let body; try{ body = await req.json(); }catch(e){ return json({ ok: false }, 400); }
  const dev = cleanDev(body && body.device);
  if(dev.length < 6) return json({ ok: false }, 400);
  const st = kvStore(env.DB, 'seen'), day = new Date().toISOString().slice(0, 10);
  const had = await st.get(dev, { type: 'json' });
  if(!had || had.d !== day) await st.setJSON(dev, { d: day, f: had && had.f || day });
  return json({ ok: true });
}

export async function onStats(req, env, json){
  if(req.method !== 'POST' || !env.DB) return json({ ok: false }, 405);
  let body; try{ body = await req.json(); }catch(e){ return json({ ok: false }, 400); }
  const dev = cleanDev(body && body.device);
  const rec = dev.length >= 6 ? await kvStore(env.DB, 'share-gate').get('dev:' + dev, { type: 'json' }) : null;
  if(!rec || !rec.owner) return json({ ok: false, error: 'owner' }, 403);
  const db = env.DB, now = Date.now();
  if(body.max != null) await setAcctMax(db, body.max);   // 4.81: how many accounts fit
  await ensureTables(db);
  const one = async (sql, ...a)=>{ const r = await db.prepare(sql).bind(...a).first(); return r ? Number(r.n) || 0 : 0; };
  const users30 = await one('SELECT COUNT(*) AS n FROM kv WHERE ns = ? AND t > ?', 'seen', now - 30 * DAY);
  const users1 = await one('SELECT COUNT(*) AS n FROM kv WHERE ns = ? AND t > ?', 'seen', now - DAY);
  const usersAll = await one('SELECT COUNT(*) AS n FROM kv WHERE ns = ?', 'seen');
  const synced = await one('SELECT COUNT(*) AS n FROM sync_doc');
  const room = await acctRoom(db);   // 4.81
  const shared = await one('SELECT COUNT(*) AS n FROM kv WHERE ns = ?', 'deck');
  const syncBytes = await one('SELECT COALESCE(SUM(LENGTH(v)), 0) AS n FROM sync_key');
  const kvBytes = await one('SELECT COALESCE(SUM(LENGTH(v)), 0) AS n FROM kv');
  let dbBytes = 0;
  try{ const r = await db.prepare('SELECT 1').run(); dbBytes = Number(r && r.meta && r.meta.size_after) || 0; }catch(e){}
  return json({ ok: true, users30, users1, usersAll, synced, accounts: room.n, acctMax: room.max, full: room.full, shared, syncBytes, dbBytes: dbBytes || (syncBytes + kvBytes) });
}

/* 4.13: the maker panel follows the maker's PROFILE, not one device. The
   maker's device says "this profile is mine" ({action:'link'}); any device
   that carries the same profile key -- it comes along with sync -- asks
   {action:'claim'} and becomes a maker device too. Both answers set the
   cookie that gives the maker the newest version during a held rollout,
   and so does any profile call from such a device, so an older held app
   on a synced device catches up by itself. */
import { whoIs, acctRoom, setAcctMax } from './accounts.js';   // 4.75: the maker's account counts as the maker's profile
const MAKER_COOKIE = 'dh_canary=1; Path=/; Max-Age=31536000; Secure; SameSite=Lax';
const withCookie = (res)=>{ const r = new Response(res.body, res); r.headers.append('set-cookie', MAKER_COOKIE); return r; };
const okProf = (v)=>/^[0-9a-f]{32}$/.test(String(v || ''));

export async function onMaker(req, env, json){
  if(req.method !== 'POST' || !env.DB) return json({ ok: false }, 405);
  let body; try{ body = await req.json(); }catch(e){ return json({ ok: false }, 400); }
  const dev = cleanDev(body && body.device), prof = String(body && body.prof || '');
  if(dev.length < 6 || !okProf(prof)) return json({ ok: false, error: 'input' }, 400);
  const gate = kvStore(env.DB, 'share-gate'), ms = kvStore(env.DB, 'maker');
  const pid = (await whoIs(env.DB, prof)).pid;
  if(!pid) return json({ ok: false, error: 'signin' }, 401);
  const rec = (await gate.get('dev:' + dev, { type: 'json' })) || {};
  if(body.action === 'link'){
    if(!rec.owner) return json({ ok: false, error: 'owner' }, 403);
    const had = await ms.get('p:' + pid, { type: 'json' });
    if(!had) await ms.setJSON('p:' + pid, { t: Date.now() });
    return withCookie(json({ ok: true, owner: true }));
  }
  if(body.action === 'claim'){
    const mine = await ms.get('p:' + pid, { type: 'json' });
    if(!mine) return json({ ok: true, owner: false });
    if(!rec.owner) await gate.setJSON('dev:' + dev, Object.assign({}, rec, { owner: true, status: 'owner', viaProfile: Date.now() }));
    return withCookie(json({ ok: true, owner: true }));
  }
  return json({ ok: false, error: 'action' }, 400);
}

/* a profile call from a device that belongs to the maker's profile gets the
   newest-version cookie too (the request is a clone taken before it was read) */
export async function makerCookieFor(probe, env, res){
  try{
    if(!env.DB || /(?:^|;\s*)dh_canary=1/.test(probe.headers.get('cookie') || '')) return res;
    const t = await probe.text();
    if(!t || t.length > 200000) return res;
    const m = /"key"\s*:\s*"([0-9a-f]{32})"/.exec(t);
    if(!m) return res;
    const pid = (await whoIs(env.DB, m[1])).pid;
    const mine = pid && await kvStore(env.DB, 'maker').get('p:' + pid, { type: 'json' });
    return mine ? withCookie(res) : res;
  }catch(e){ return res; }
}
