/* Deckhand sync on Cloudflare: one synced document per account, every piece
   its own row in D1. A call only touches the pieces that changed, so it stays
   quick however big an account grows.
     { op:'probe', key }                        -> { rev }
     { op:'sync', key, since, changes, after }  -> { rev, changes, more }
     { op:'pack', key, after }                  -> { next }
   4.88: long pieces travel and rest packed (pack.js). An app that can read
   them says so with z: 1; for any other the server unpacks. 'pack' packs what
   was stored before that, a little at a time, without counting as a change.
   4.81: only a signed-in device syncs. A link code still works for as long as
   players are held on a version from before that (codes = true).
   4.197: the collection is one piece, and "the newest change wins" let a
   device that had not seen the account's copy yet write its older one over
   it (cards added elsewhere were gone). An app that says g: 1 is refused
   that write: it gets the account's copy back, puts the two together and
   sends again. Only a backup that is put back (f: 1) still replaces it. */
import { idOf } from '../netlify/functions/sync.mjs';
import { ensureTables } from './store.js';
import { pack, unpack, isPacked } from './pack.js';
import { spaceOf } from './accounts.js';

const PAGE = 1_500_000;          // characters per answer page (the app asks for the next page)
const MAX_DOC = 60_000_000;
const MAX_KEY = 160;
const MAX_PIECE = 1_900_000;     // one D1 row holds up to 2 MB
const GUARDED = new Set(['collection']);

export async function syncHandle(body, db, codes){
  if(!db) return { status: 503, json: { ok: false, error: 'store' } };
  await ensureTables(db);
  const byKey = !!(body && body.key) || !codes;
  const id = byKey ? await spaceOf(db, body && body.key) : idOf(body && body.code);
  if(!id && byKey) return { status: 401, json: { ok: false, error: 'signin' } };
  if(!id) return { status: 400, json: { ok: false, error: 'code' } };
  const revOf = async ()=>{ const r = await db.prepare('SELECT rev FROM sync_doc WHERE id = ?').bind(id).first(); return r ? +r.rev || 0 : 0; };
  if(body.op === 'probe') return { status: 200, json: { ok: true, rev: await revOf() } };
  if(body.op === 'pack') return packOld(db, id, String(body.after || ''));
  if(body.op !== 'sync') return { status: 400, json: { ok: false, error: 'op' } };
  const since = Math.max(0, +body.since || 0);
  const incoming = (body.changes && typeof body.changes === 'object') ? body.changes : {};
  const keys = Object.keys(incoming).filter(k=>typeof k === 'string' && k && k.length <= MAX_KEY);

  const guard = !!body.g;
  let rev = 0, applied = new Set(), refused = [];
  for(let attempt = 0; attempt < 5; attempt++){
    rev = await revOf();
    // what the store holds now for the pieces that came in
    const cur = new Map();
    for(let i = 0; i < keys.length; i += 90){
      const part = keys.slice(i, i + 90);
      const r = await db.prepare(`SELECT k, t, r FROM sync_key WHERE id = ? AND k IN (${part.map(()=>'?').join(',')})`).bind(id, ...part).all();
      (r.results || []).forEach(x=>cur.set(x.k, { t: +x.t, r: +x.r || 0 }));
    }
    applied = new Set(); refused = [];
    const newRev = rev + 1, stmts = [], put = [];
    let grow = 0;
    for(const k of keys){
      const c = incoming[k];
      if(!c || typeof c.t !== 'number' || !isFinite(c.t)) continue;
      const have = cur.get(k); let t = c.t;
      if(guard && GUARDED.has(k) && have){
        if(!c.f && have.r > since){ refused.push(k); continue; }   // this device has not seen what the account holds
        if(!(t > have.t)) t = have.t + 1;                          // it has: its change counts, whatever its clock says
      }
      else if(have && !(c.t > have.t)) continue;               // the newest change wins
      if(!c.del && typeof c.v !== 'string') continue;
      if(!c.del && c.v.length > MAX_PIECE) return { status: 413, json: { ok: false, error: 'size' } };
      applied.add(k); grow += c.del ? 0 : c.v.length;
      put.push(db.prepare('INSERT INTO sync_key (id, k, t, r, del, v) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (id, k) DO UPDATE SET t = excluded.t, r = excluded.r, del = excluded.del, v = excluded.v')
        .bind(id, k, t, newRev, c.del ? 1 : 0, c.del ? null : c.v));
    }
    if(!applied.size) break;
    if(grow > 200_000 || (grow > 0 && newRev % 16 === 0)){   // 4.151: also every sixteenth write (it was only checked for one big write, so many small ones grew without end)
      const s = await db.prepare('SELECT COALESCE(SUM(LENGTH(v)), 0) AS n FROM sync_key WHERE id = ?').bind(id).first();
      if((+s.n || 0) + grow > MAX_DOC) return { status: 413, json: { ok: false, error: 'size' } };
    }
    // all or nothing: the guard fails (and the whole batch with it) when
    // another device wrote in between -- then read again and retry
    stmts.push(db.prepare('INSERT INTO guard (ok) SELECT NULL WHERE COALESCE((SELECT rev FROM sync_doc WHERE id = ?), 0) <> ?').bind(id, rev));
    stmts.push(...put);
    stmts.push(db.prepare('INSERT INTO sync_doc (id, rev) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET rev = excluded.rev').bind(id, newRev));
    try{ await db.batch(stmts); rev = newRev; break; }
    catch(e){ if(attempt === 4) return { status: 409, json: { ok: false, error: 'busy' } }; }
  }

  // everything newer than what the device has seen, page by page
  const after = body.after && typeof body.after === 'object' ? body.after : null;
  const aR = after ? +after.r || 0 : 0, aK = after ? String(after.k || '') : '';
  const out = {}, z = !!body.z;
  let size = 0, more = null, last = null;
  const rows = await db.prepare(after
      ? 'SELECT k, t, r, del, v FROM sync_key WHERE id = ? AND r > ? AND (r > ? OR (r = ? AND k > ?)) ORDER BY r, k LIMIT 400'
      : 'SELECT k, t, r, del, v FROM sync_key WHERE id = ? AND r > ? ORDER BY r, k LIMIT 400')
    .bind(...(after ? [id, since, aR, aR, aK] : [id, since])).all();
  const list = rows.results || [];
  for(const e of list){
    if(applied.has(e.k)){ last = e; continue; }
    if(size && size + (e.v ? e.v.length : 0) + e.k.length + 40 > PAGE){ more = true; break; }
    let v = e.v; if(!z && isPacked(v)){ try{ v = unpack(v); }catch(x){ last = e; continue; } }   // one unreadable piece never holds up the rest
    const len = (v ? v.length : 0) + e.k.length + 40;
    if(size && size + len > PAGE){ more = true; break; }
    out[e.k] = e.del ? { t: +e.t, del: 1 } : { t: +e.t, v };
    size += len; last = e;
  }
  if(!more && list.length === 400) more = true;
  if(more && last) more = { r: +last.r, k: last.k };
  else more = null;
  return { status: 200, json: refused.length ? { ok: true, rev, changes: out, more, refused } : { ok: true, rev, changes: out, more } };
}
/* Pack a few pieces from before 4.88, from `after` on. Only the text changes:
   the same time and revision, and only when nobody wrote it in between. */
async function packOld(db, id, after){
  const r = await db.prepare('SELECT k, t, r, LENGTH(v) AS n FROM sync_key WHERE id = ? AND k > ? AND del = 0 AND LENGTH(v) > 1500 AND substr(v, 1, 4) <> ? ORDER BY k LIMIT 4').bind(id, after, '~z1:').all();
  const list = r.results || []; let sum = 0, last = '';
  for(const e of list){
    if(sum && sum + e.n > 160_000) return { status: 200, json: { ok: true, next: last } };
    const v = (await db.prepare('SELECT v FROM sync_key WHERE id = ? AND k = ?').bind(id, e.k).first() || {}).v, p = pack(v);
    if(p !== v) await db.prepare('UPDATE sync_key SET v = ? WHERE id = ? AND k = ? AND t = ? AND r = ?').bind(p, id, e.k, e.t, e.r).run();
    sum += e.n; last = e.k;
  }
  return { status: 200, json: { ok: true, next: list.length === 4 ? last : '' } };
}
