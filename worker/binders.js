/* Deckhand 4.115: for one day (4.113, 4.114) binders could be shared for a day
   or a week. A binder is now private or for friends, like a deck, and lives
   with the profile (profiles.js: publish, binder). The copies made for those
   shares are wiped here, with their notices; once the tables are gone this
   costs one look per start of the server. */
import { ensureTables, kvStore } from './store.js';

export const BIND_OPS = ['bsask', 'bsgive', 'bsput', 'bsend', 'bslist', 'bscards'];
const OLD = ['bask', 'bgive', 'bno', 'bstop'];
let done = false;
export async function bindGone(db){
  if(done) return;
  await ensureTables(db);
  if(((await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('bind_share', 'bind_card')").all()).results || []).length){
    const st = kvStore(db, 'prof');
    for(const r of (await db.prepare("SELECT k FROM kv WHERE ns = 'prof' AND k >= 'pn:' AND k < 'pn;'").all()).results || []){
      const box = await st.get(r.k, { type: 'json' });
      if(box && (box.ev || []).some(e=>e && OLD.includes(e.k))){ box.ev = box.ev.filter(e=>!(e && OLD.includes(e.k))); await st.setJSON(r.k, box); }
    }
    await db.batch([db.prepare('DROP TABLE IF EXISTS bind_card'), db.prepare('DROP TABLE IF EXISTS bind_share')]);
  }
  done = true;
}
