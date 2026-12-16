/* Deckhand 3.38: the Commander bracket limits, set live by the maker. The
   app ships with the limits of the 14 Dec 2026 update; while a live set is
   stored here, every app uses that instead. Only the maker's device may
   change it; anyone may read it. */
import { kvStore } from './store.js';

const cleanDev = (v)=>String(v || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);
const int = (v, lo, hi)=>{ const n = Math.round(+v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

export function cleanRules(b){
  const r = { gc3: int(b.gc3, 0, 40), gc4: int(b.gc4, 0, 60), fm4: int(b.fm4, 0, 40), xt2: int(b.xt2, 0, 20) };
  if(Object.values(r).some(v=>v == null) || r.gc4 < r.gc3) return null;
  const fast = Array.isArray(b.fast) ? [...new Set(b.fast.map(x=>String(x || '').trim()).filter(x=>x && x.length <= 80))].slice(0, 80) : null;
  if(!fast) return null;
  r.fast = fast;
  r.note = String(b.note || '').slice(0, 300);
  return r;
}

export async function onBrackets(req, env, json){
  if(!env.DB) return json({ ok: false, error: 'store' }, 503);
  const st = kvStore(env.DB, 'brackets');
  if(req.method === 'GET'){
    const rec = await st.get('live', { type: 'json' });
    return json({ ok: true, rules: rec ? rec.rules : null, t: rec ? rec.t || 0 : 0 });
  }
  if(req.method !== 'POST') return json({ ok: false }, 405);
  let body; try{ body = await req.json(); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  const dev = cleanDev(body && body.device);
  const owner = dev.length >= 6 ? await kvStore(env.DB, 'share-gate').get('dev:' + dev, { type: 'json' }) : null;
  if(!owner || !owner.owner) return json({ ok: false, error: 'owner' }, 403);
  if(body.reset){ await st.delete('live'); return json({ ok: true, rules: null, t: 0 }); }
  const rules = cleanRules(body.rules || {});
  if(!rules) return json({ ok: false, error: 'rules' }, 400);
  const t = Date.now();
  await st.setJSON('live', { rules, t });
  return json({ ok: true, t });
}
