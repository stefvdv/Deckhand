/* Deckhand 3.28: the maker edits Admiral's format (banlist, Universes Beyond
   sets, rules texts) from the maker panel, live for everyone. The text has
   the same layout as format.txt; while it is set, every app uses it instead
   of the format.txt that shipped with the site, and its "News" popup tells
   each player what changed. Only the maker's device (marked by
   SHARE_OWNER_KEY in the share gate) may change it; anyone may read it. */
import { kvStore } from './store.js';

const MAX = 200000;
const cleanDev = (v)=>String(v || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);

export async function onFormat(req, env, json){
  if(!env.DB) return json({ ok: false, error: 'store' }, 503);
  const st = kvStore(env.DB, 'format');
  if(req.method === 'GET'){
    const rec = await st.get('live', { type: 'json' });
    return json({ ok: true, text: rec && typeof rec.text === 'string' ? rec.text : null, t: rec ? rec.t || 0 : 0 });
  }
  if(req.method !== 'POST') return json({ ok: false }, 405);
  let body; try{ body = await req.json(); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  const dev = cleanDev(body && body.device);
  const owner = dev.length >= 6 ? await kvStore(env.DB, 'share-gate').get('dev:' + dev, { type: 'json' }) : null;
  if(!owner || !owner.owner) return json({ ok: false, error: 'owner' }, 403);
  if(body.reset){ await st.delete('live'); return json({ ok: true, text: null, t: 0 }); }
  const text = typeof body.text === 'string' ? body.text.replace(/\r\n?/g, '\n') : '';
  if(!text.trim() || text.length > MAX || /^\s*</.test(text) || !/^\[banned\]\s*$/m.test(text)) return json({ ok: false, error: 'text' }, 400);
  const t = Date.now();
  await st.setJSON('live', { text, t });
  return json({ ok: true, t });
}
