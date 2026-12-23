/* 4.67 · backups no longer go to this server (4.66 did that for a day; the
   database would run full). The Android app keeps them on the phone itself
   now. What 4.66 already sent is wiped: any call here takes every copy away
   and answers 410, so an app still on 4.66 stops sending. */
import { ensureTables } from './store.js';

export async function onBackupApi(req, env, json){
  const db = env.DB;
  if(!db) return json({ ok: false, error: 'store' }, 503);
  if(req.method !== 'POST') return json({ ok: false }, 405);
  try{ await req.text(); }catch(e){}
  await ensureTables(db);
  await db.prepare("DELETE FROM kv WHERE ns = 'bk'").run();
  return json({ ok: false, error: 'off' }, 410);
}
