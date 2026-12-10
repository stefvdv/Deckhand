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
  await ensureTables(db);
  const one = async (sql, ...a)=>{ const r = await db.prepare(sql).bind(...a).first(); return r ? Number(r.n) || 0 : 0; };
  const users30 = await one('SELECT COUNT(*) AS n FROM kv WHERE ns = ? AND t > ?', 'seen', now - 30 * DAY);
  const users1 = await one('SELECT COUNT(*) AS n FROM kv WHERE ns = ? AND t > ?', 'seen', now - DAY);
  const usersAll = await one('SELECT COUNT(*) AS n FROM kv WHERE ns = ?', 'seen');
  const synced = await one('SELECT COUNT(*) AS n FROM sync_doc');
  const shared = await one('SELECT COUNT(*) AS n FROM kv WHERE ns = ?', 'deck');
  const syncBytes = await one('SELECT COALESCE(SUM(LENGTH(v)), 0) AS n FROM sync_key');
  const kvBytes = await one('SELECT COALESCE(SUM(LENGTH(v)), 0) AS n FROM kv');
  let dbBytes = 0;
  try{ const r = await db.prepare('SELECT 1').run(); dbBytes = Number(r && r.meta && r.meta.size_after) || 0; }catch(e){}
  return json({ ok: true, users30, users1, usersAll, synced, shared, syncBytes, dbBytes: dbBytes || (syncBytes + kvBytes) });
}
