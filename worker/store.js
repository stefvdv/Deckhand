/* Deckhand on Cloudflare: a small key-value store in D1 (the free SQL
   database), with the same get / setJSON calls the server code already
   used on Netlify. One table for everything, split by "ns" (the store name).
   The tables are made on first use, so nothing needs setting up by hand. */
import { pack, unpack } from './pack.js';   // 4.88: long values are stored packed
let ready = null;
export function ensureTables(db){
  if(!ready) ready = db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS kv (ns TEXT NOT NULL, k TEXT NOT NULL, v TEXT, t INTEGER, PRIMARY KEY (ns, k))'),
    db.prepare('CREATE TABLE IF NOT EXISTS sync_doc (id TEXT PRIMARY KEY, rev INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE TABLE IF NOT EXISTS sync_key (id TEXT NOT NULL, k TEXT NOT NULL, t REAL NOT NULL, r INTEGER NOT NULL, del INTEGER NOT NULL DEFAULT 0, v TEXT, PRIMARY KEY (id, k))'),
    db.prepare('CREATE INDEX IF NOT EXISTS sync_key_r ON sync_key (id, r, k)'),
    db.prepare('CREATE TABLE IF NOT EXISTS guard (ok INTEGER NOT NULL)')
  ]).catch(e=>{ ready = null; throw e; });
  return ready;
}
export function kvStore(db, ns){
  return {
    async get(k, o){
      await ensureTables(db);
      const row = await db.prepare('SELECT v FROM kv WHERE ns = ? AND k = ?').bind(ns, String(k)).first();
      if(!row || row.v == null) return null;
      let v; try{ v = unpack(row.v); }catch(e){ return null; }
      if(o && o.type === 'json'){ try{ return JSON.parse(v); }catch(e){ return null; } }
      return v;
    },
    async set(k, v){
      await ensureTables(db);
      await db.prepare('INSERT INTO kv (ns, k, v, t) VALUES (?, ?, ?, ?) ON CONFLICT (ns, k) DO UPDATE SET v = excluded.v, t = excluded.t')
        .bind(ns, String(k), pack(String(v)), Date.now()).run();
      return { modified: true };
    },
    async setJSON(k, v){ return this.set(k, JSON.stringify(v)); },
    async delete(k){
      await ensureTables(db);
      await db.prepare('DELETE FROM kv WHERE ns = ? AND k = ?').bind(ns, String(k)).run();
    },
    async list(){
      await ensureTables(db);
      const r = await db.prepare('SELECT k FROM kv WHERE ns = ?').bind(ns).all();
      return { blobs: (r.results || []).map(x=>({ key: x.k })) };
    }
  };
}
