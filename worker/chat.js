/* Deckhand 4.106: the chat between friends (4.104) is gone again. No message
   can be sent, read or received any more. What was written in those hours is
   still in the two tables below; ending a friendship or an account wipes it,
   as was promised then. */
import { ensureTables } from './store.js';

const far = (o)=>o.includes('@');
export const chatKey = (pid, other)=>far(other) ? pid + '|' + other : [pid, other].sort().join('|');
let ready = null;
export function chatTables(db){
  if(!ready) ready = ensureTables(db).then(()=>db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS chat_msg (n INTEGER PRIMARY KEY AUTOINCREMENT, c TEXT NOT NULL, mid TEXT NOT NULL, who TEXT NOT NULL, x TEXT NOT NULL, t INTEGER NOT NULL, st INTEGER NOT NULL DEFAULT 0, ch INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, next INTEGER NOT NULL DEFAULT 0, UNIQUE (c, mid))"),
    db.prepare('CREATE TABLE IF NOT EXISTS chat_box (pid TEXT NOT NULL, other TEXT NOT NULL, c TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0, un INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (pid, other))')
  ])).catch(e=>{ ready = null; throw e; });
  return ready;
}
/* the friendship ended, or the account goes */
export const chatDrop = (db, c)=>[db.prepare('DELETE FROM chat_msg WHERE c = ?').bind(c), db.prepare('DELETE FROM chat_box WHERE c = ?').bind(c)];
export async function chatWipe(db, pid){
  await chatTables(db);
  await db.batch([db.prepare('DELETE FROM chat_msg WHERE c IN (SELECT c FROM chat_box WHERE pid = ?) OR who = ?').bind(pid, pid), db.prepare('DELETE FROM chat_box WHERE pid = ? OR other = ?').bind(pid, pid)]);
}
