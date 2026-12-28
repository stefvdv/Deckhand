/* Deckhand 4.107: there was a chat between friends for part of a day (4.104,
   out again in 4.106). What was written then is wiped: any call to the old
   chat takes everything away and answers 410. Once the tables are gone a
   call costs one look and does nothing. */
import { ensureTables, kvStore } from './store.js';

const there = async (db)=>((await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('chat_msg', 'chat_box')").all()).results || []).length;
export async function onChatGone(db, json){
  await ensureTables(db);
  if(await there(db)){
    const st = kvStore(db, 'prof');   // a notice held the first words of a message
    for(const r of (await db.prepare("SELECT k FROM kv WHERE ns = 'prof' AND k >= 'pn:' AND k < 'pn;'").all()).results || []){
      const box = await st.get(r.k, { type: 'json' });
      if(box && (box.ev || []).some(e=>e && e.k === 'msg')){ box.ev = box.ev.filter(e=>!(e && e.k === 'msg')); await st.setJSON(r.k, box); }
    }
    await db.batch([db.prepare('DROP TABLE IF EXISTS chat_msg'), db.prepare('DROP TABLE IF EXISTS chat_box')]);
  }
  return json({ ok: false, error: 'off', left: await there(db) }, 410);
}
