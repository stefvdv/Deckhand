/* Deckhand 3.40: errors that happen on players' devices reach the maker.
   An app that hits a JavaScript error sends one short note: the message, the
   first lines of where it happened, the app version and the page -- no deck,
   no cards, no name. Notes with the same message and place are counted
   together. Only the maker's own device (marked in the share gate) reads
   them, in the maker panel. */
import { kvStore, ensureTables } from './store.js';
import { unpack } from './pack.js';

const clean = (v, n)=>String(v == null ? '' : v).slice(0, n);
const cleanDev = (v)=>String(v || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);
const MAX_DEVICES = 50;

export async function onErr(req, env, json, underLimit, sha){
  if(req.method !== 'POST' || !env.DB) return json({ ok: false }, 405);
  let body; try{ body = await req.json(); }catch(e){ return json({ ok: false }, 400); }
  const ip = req.headers.get('cf-connecting-ip') || '';
  if(!(await underLimit(env.DB, 'err|' + await sha(ip), 40)) || !(await underLimit(env.DB, 'err|all', 5000))) return json({ ok: false }, 429);
  const m = clean(body.m, 300).trim();
  if(!m) return json({ ok: false }, 400);
  const v = clean(body.v, 12), s = clean(body.s, 900), w = clean(body.w, 40), k = clean(body.k, 20), pf = clean(body.pf, 20);
  const key = (await sha(v + '|' + m + '|' + (s.split('\n')[0] || ''))).slice(0, 24);
  const st = kvStore(env.DB, 'err'), now = Date.now();
  const rec = (await st.get(key, { type: 'json' })) || { v, m, s, k, n: 0, f: now, dv: [], pf: [] };
  rec.n = (rec.n || 0) + 1; rec.l = now; if(w) rec.w = w;
  const dev = cleanDev(body.device);
  if(dev){ const dh = (await sha('err|' + dev)).slice(0, 10); rec.dv = rec.dv || []; if(!rec.dv.includes(dh) && rec.dv.length < MAX_DEVICES) rec.dv.push(dh); }
  if(pf){ rec.pf = rec.pf || []; if(!rec.pf.includes(pf) && rec.pf.length < 5) rec.pf.push(pf); }
  await st.setJSON(key, rec);
  return json({ ok: true });
}

export async function onErrs(req, env, json){
  if(req.method !== 'POST' || !env.DB) return json({ ok: false }, 405);
  let body; try{ body = await req.json(); }catch(e){ return json({ ok: false }, 400); }
  const dev = cleanDev(body && body.device);
  const owner = dev.length >= 6 ? await kvStore(env.DB, 'share-gate').get('dev:' + dev, { type: 'json' }) : null;
  if(!owner || !owner.owner) return json({ ok: false, error: 'owner' }, 403);
  await ensureTables(env.DB);
  if(body.clear){
    if(body.key && /^[0-9a-f]{24}$/.test(String(body.key))) await env.DB.prepare("DELETE FROM kv WHERE ns = 'err' AND k = ?").bind(String(body.key)).run();
    else await env.DB.prepare("DELETE FROM kv WHERE ns = 'err'").run();
    return json({ ok: true });
  }
  const r = await env.DB.prepare("SELECT k, v FROM kv WHERE ns = 'err' ORDER BY t DESC LIMIT 80").all();
  const errors = (r.results || []).map(x=>{ try{ const o = JSON.parse(unpack(x.v)); return { key: x.k, v: o.v, m: o.m, s: o.s, w: o.w || '', k: o.k || '', n: o.n || 1, f: o.f, l: o.l, dv: (o.dv || []).length, pf: o.pf || [] }; }catch(e){ return null; } }).filter(Boolean);
  return json({ ok: true, errors });
}
