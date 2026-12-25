/* Deckhand 4.78: decks set to Public -- everyone who uses Deckhand can find
   them, with the maker's name. After Remo's Deckhand (GPL v3): the address of
   a public deck is a random one, gone for good once the deck is no longer
   public. Only the deck goes out: no games (they name other players).
     GET /api/public?q=&fmt=&sort=new|likes&cur=  -> { decks:[...], next }
     GET /api/public/<id>                         -> { deck, by, likes }
   Likes go through /api/profile (plike, psoc): they need to know who you are. */
import { kvStore } from './store.js';
import { socTables } from './profiles.js';

export const PUB_RE = /^[0-9a-f]{32}$/;
const PAGE = 24;
export const norm = (t)=>String(t || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
export async function publicRow(db, id){
  await socTables(db);
  return PUB_RE.test(id || '') ? db.prepare('SELECT * FROM pub_deck WHERE id = ?').bind(id).first() : null;
}
export async function onPublicApi(req, env, path, json, underLimit){
  const db = env.DB;
  if(!db) return json({ ok: false, error: 'store' }, 503);
  if(req.method !== 'GET') return json({ ok: false }, 405);
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(req.headers.get('cf-connecting-ip') || ''));
  if(!(await underLimit(db, 'pu|' + Array.from(new Uint8Array(b)).slice(0, 12).join('.'), 1500))) return json({ ok: false, error: 'limit' }, 429);
  const id = path.split('/')[3] || '';
  if(id){
    const r = await publicRow(db, id);
    const rec = r && await kvStore(db, 'prof').get('pd:' + r.pid + ':' + r.deck, { type: 'json' });
    if(!rec || !rec.d) return json({ ok: false, error: 'gone' }, 404);
    const d = Object.assign({}, rec.d, { games: null, by: r.maker, x: Object.assign({}, rec.d.x, { wr: null, by: r.maker }) });
    return json({ ok: true, id, deck: d, by: r.maker, likes: r.likes });
  }
  await socTables(db);
  const p = new URL(req.url).searchParams, q = norm(p.get('q')).trim().slice(0, 80), fmt = String(p.get('fmt') || '');
  const likes = p.get('sort') === 'likes', cur = String(p.get('cur') || '').match(/^(\d{1,9})\.(\d{1,15})$/);
  if(fmt && !/^[a-z0-9]{1,20}$/.test(fmt)) return json({ ok: false, error: 'fmt' }, 400);
  const w = [], a = [];
  if(q){ w.push('instr(q, ?) > 0'); a.push(q); }
  if(fmt){ w.push('fmt = ?'); a.push(fmt); }
  if(cur){ if(likes){ w.push('(likes < ? OR (likes = ? AND seq < ?))'); a.push(+cur[1], +cur[1], +cur[2]); } else { w.push('seq < ?'); a.push(+cur[2]); } }
  const r = await db.prepare(`SELECT seq, id, n, cmdr, img, fmt, ci, maker, likes FROM pub_deck ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ${likes ? 'likes DESC, ' : ''}seq DESC LIMIT ${PAGE + 1}`).bind(...a).all();
  const rows = r.results || [], page = rows.slice(0, PAGE), last = page[page.length - 1];
  return json({ ok: true, decks: page.map(({ seq, maker, ...d })=>Object.assign(d, { by: maker })), next: rows.length > PAGE ? last.likes + '.' + last.seq : '' });
}
