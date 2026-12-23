/* 4.66 · automatic backups. Once a day the app sends a backup here,
   encrypted on the device with the player's backup code -- this server only
   ever sees locked bytes and two numbers (decks, cards) for the list. The
   code is hashed before it is used as a key, the same way Sync does it.
   Kept: the 7 newest days, plus the newest of each of the 4 weeks before. */
import { kvStore, ensureTables } from './store.js';
import { idOf } from '../netlify/functions/sync.mjs';

const PIECE = 1_500_000;          // characters per D1 row (a row holds up to 2 MB)
const MAX = 16_000_000;           // one backup, locked and in base64
const KEEP_DAYS = 7, KEEP_WEEKS = 4;
const dayOk = (d)=>/^\d{4}-\d\d-\d\d$/.test(String(d || ''));
const weekOf = (day)=>{ const d = new Date(day + 'T00:00:00Z'); const w = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - w); return d.toISOString().slice(0, 10); };

export function backupKeep(list){
  const s = list.slice().sort((a, b)=>a.day < b.day ? 1 : a.day > b.day ? -1 : 0);
  const keep = s.slice(0, KEEP_DAYS), weeks = new Set(keep.map(x=>weekOf(x.day)));
  let extra = 0;
  for(const x of s.slice(KEEP_DAYS)){
    if(extra >= KEEP_WEEKS) break;
    const w = weekOf(x.day);
    if(weeks.has(w)) continue;
    weeks.add(w); keep.push(x); extra++;
  }
  const kept = new Set(keep.map(x=>x.day));
  return { keep, drop: s.filter(x=>!kept.has(x.day)) };
}

export async function onBackupApi(req, env, json, underLimit, sha){
  const db = env.DB;
  if(!db) return json({ ok: false, error: 'store' }, 503);
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const text = await req.text();
  if(!text || text.length > MAX + 8000 || text[0] !== '{') return json({ ok: false, error: 'size' }, 413);
  let body; try{ body = JSON.parse(text); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  const id = idOf(body && body.code);
  if(!id) return json({ ok: false, error: 'code' }, 400);
  const ip = req.headers.get('cf-connecting-ip') || '';
  if(!(await underLimit(db, 'bk|' + await sha(ip), 120)) || !(await underLimit(db, 'bk|all', 50000))) return json({ ok: false, error: 'limit' }, 429);
  await ensureTables(db);                          // a raw delete may come before any other call
  const st = kvStore(db, 'bk');
  const index = async ()=>{ const a = await st.get(id, { type: 'json' }); return Array.isArray(a) ? a : []; };
  const dropDay = (day)=>db.prepare("DELETE FROM kv WHERE ns = 'bk' AND k LIKE ?").bind(id + ':' + day + ':%').run();

  if(body.op === 'list') return json({ ok: true, list: (await index()).sort((a, b)=>a.day < b.day ? 1 : -1) });

  if(body.op === 'get'){
    const day = String(body.day || '');
    const meta = dayOk(day) && (await index()).find(x=>x.day === day);
    if(!meta) return json({ ok: false, error: 'gone' }, 404);
    const parts = [];
    for(let i = 0; i < meta.n; i++){ const p = await st.get(id + ':' + day + ':' + i); if(p == null) return json({ ok: false, error: 'gone' }, 404); parts.push(p); }
    return json({ ok: true, day, meta, data: parts.join('') });
  }

  if(body.op === 'put'){
    const day = String(body.day || ''), data = typeof body.data === 'string' ? body.data : '';
    if(!dayOk(day) || !data || data.length > MAX || !/^[A-Za-z0-9+/=]+$/.test(data.slice(0, 200))) return json({ ok: false, error: 'data' }, 400);
    if(!(await underLimit(db, 'bkput|' + id, 12))) return json({ ok: false, error: 'limit' }, 429);
    const n = Math.ceil(data.length / PIECE), now = Date.now();
    await dropDay(day);
    const ins = [];
    for(let i = 0; i < n; i++) ins.push(db.prepare('INSERT INTO kv (ns, k, v, t) VALUES (?, ?, ?, ?) ON CONFLICT (ns, k) DO UPDATE SET v = excluded.v, t = excluded.t').bind('bk', id + ':' + day + ':' + i, data.slice(i * PIECE, (i + 1) * PIECE), now));
    for(let i = 0; i < ins.length; i += 10) await db.batch(ins.slice(i, i + 10));
    const list = (await index()).filter(x=>x.day !== day);
    list.push({ day, t: now, n, size: data.length, decks: Math.max(0, +body.decks || 0), cards: Math.max(0, +body.cards || 0), v: String(body.v || '').slice(0, 12) });
    const { keep, drop } = backupKeep(list);
    for(const x of drop) await dropDay(x.day);
    await st.setJSON(id, keep);
    return json({ ok: true, day, kept: keep.length });
  }
  if(body.op === 'del'){
    // switched off: every copy of this code goes
    await db.prepare("DELETE FROM kv WHERE ns = 'bk' AND (k = ? OR k LIKE ?)").bind(id, id + ':%').run();
    return json({ ok: true });
  }
  return json({ ok: false, error: 'op' }, 400);
}
