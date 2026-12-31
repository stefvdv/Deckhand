/* Deckhand 4.78: decks set to Public -- everyone who uses Deckhand can find
   them, with the maker's name. After Remo's Deckhand (GPL v3): the address of
   a public deck is a random one, gone for good once the deck is no longer
   public. Only the deck goes out: no games (they name other players).
     GET /api/public?q=&fmt=&sort=new|likes&cur=  -> { decks:[{ ..., handle, bracket }], next }
     GET /api/public/<id>                         -> { deck, by, handle, bracket, likes }
   4.119: with far=1 the public decks of mtgdeckhand.com stand in the same list
   (id r-<theirs>, far = its name), read from the list that site shows everyone.
   Likes go through /api/profile (plike, psoc): they need to know who you are.
   So do comments (4.118: social, comment ... with pub, the address of the deck). */
import { kvStore } from './store.js';
import { socTables } from './profiles.js';
import { peerPublicList, peerPublicDeck } from './federation.js';

export const PUB_RE = /^[0-9a-f]{32}$/;
// Allow the other Deckhand client to identify a public creator even when
// multiple players share a display name. Only trust the publication owner.
const publicHandle = pid => typeof pid === 'string' && /^[a-f0-9]{16}$/.test(pid) ? pid + '@deckhand' : null;
const bracket = b => [1,2,3,4,5].includes(b) ? b : null;
// Upgrade old entries on first read without republishing decks or changing IDs.
// Read each owner's packed profile once and never overwrite a newer sync.
async function fillBrackets(db, rows){
  const old = rows.filter(r=>r.b == null);
  if(!old.length) return;
  const store = kvStore(db, 'prof'), writes = [];
  for(const pid of new Set(old.map(r=>r.pid))){
    const profile = await store.get('p:' + pid, { type:'json' });
    if(!Array.isArray(profile?.decks)) continue;
    const visible = new Map(profile.decks.filter(d=>d?.v === 'public').map(d=>[d.id, d.b]));
    for(const row of old){
      if(row.pid !== pid || !visible.has(row.deck)) continue;
      row.b = bracket(visible.get(row.deck)) || 0;
      writes.push(db.prepare('UPDATE pub_deck SET b = ? WHERE id = ? AND b IS NULL').bind(row.b, row.id));
    }
  }
  if(writes.length) await db.batch(writes);
}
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
  if(/^r-[0-9a-f]{32}$/.test(id)){   // 4.119
    if(!(await underLimit(db, 'pur|all', 8000))) return json({ ok: false, error: 'limit' }, 429);
    const f = await peerPublicDeck(id.slice(2));
    return f.deck ? json(Object.assign({ ok: true, id }, f)) : json({ ok: false, error: f.error }, f.error === 'gone' ? 404 : 503);
  }
  if(id){
    const r = await publicRow(db, id);
    const rec = r && await kvStore(db, 'prof').get('pd:' + r.pid + ':' + r.deck, { type: 'json' });
    if(!rec || !rec.d) return json({ ok: false, error: 'gone' }, 404);
    await fillBrackets(db, [r]);
    const d = Object.assign({}, rec.d, { games: null, by: r.maker, x: Object.assign({}, rec.d.x, { wr: null, by: r.maker }) });
    return json({ ok: true, id, deck: d, by: r.maker, handle: publicHandle(r.pid), bracket: bracket(r.b), likes: r.likes });
  }
  await socTables(db);
  const p = new URL(req.url).searchParams, q = norm(p.get('q')).trim().slice(0, 80), fmt = String(p.get('fmt') || '');
  // the place in both lists: "<ours>|<theirs>"; a part that is "-" has no more
  const likes = p.get('sort') === 'likes', far = p.get('far') === '1', cu = String(p.get('cur') || '').split('|');
  const cur = cu[0].match(/^(\d{1,9})\.(\d{1,15})$/), noOwn = cu[0] === '-', farCur = cu[1] || '';
  if(fmt && !/^[a-z0-9]{1,20}$/.test(fmt)) return json({ ok: false, error: 'fmt' }, 400);
  // 4.171: colours (all of them, exactly them, or at most them) and bracket
  const ciQ = String(p.get('ci') || '').toUpperCase().replace(/[^WUBRGC]/g, '').slice(0, 6), cs = [...new Set(ciQ.replace(/C/g, ''))], onlyC = ciQ.includes('C') && !cs.length, cm = String(p.get('cm') || 'all');
  const brs = [...new Set(String(p.get('br') || '').split(',').map(Number).filter(x=>[1, 2, 3, 4, 5].includes(x)))];
  const ciOk = (ci)=>{ const have = String(ci || '').toUpperCase().replace(/[^WUBRG]/g, ''); if(onlyC) return !have; if(!cs.length) return true;
    return cm === 'exact' ? have.length === cs.length && cs.every(c=>have.includes(c)) : cm === 'atmost' ? [...have].every(c=>cs.includes(c)) : cs.every(c=>have.includes(c)); };
  const w = [], a = [], CI = "replace(COALESCE(ci, ''), 'C', '')";
  if(onlyC) w.push(CI + " = ''");
  else if(cs.length){
    if(cm !== 'atmost') cs.forEach(c=>w.push(`instr(${CI}, '${c}') > 0`));
    if(cm === 'exact') w.push(`length(${CI}) = ${cs.length}`);
    if(cm === 'atmost') [...'WUBRG'].filter(c=>!cs.includes(c)).forEach(c=>w.push(`instr(${CI}, '${c}') = 0`));
  }
  if(brs.length){
    if(!noOwn) await fillBrackets(db, (await db.prepare('SELECT * FROM pub_deck WHERE b IS NULL LIMIT 60').all()).results || []);   // old entries get their bracket before it is asked for
    w.push(`b IN (${brs.join(', ')})`);
  }
  if(q){ w.push('instr(q, ?) > 0'); a.push(q); }
  if(fmt){ w.push('fmt = ?'); a.push(fmt); }
  if(cur){ if(likes){ w.push('(likes < ? OR (likes = ? AND seq < ?))'); a.push(+cur[1], +cur[1], +cur[2]); } else { w.push('seq < ?'); a.push(+cur[2]); } }
  const farAsk = far && farCur !== '-' ? peerPublicList({ q: String(p.get('q') || '').trim().slice(0, 80), fmt, likes, cur: farCur }) : null;
  const r = noOwn ? { results: [] } : await db.prepare(`SELECT seq, id, pid, deck, b, n, cmdr, img, fmt, ci, maker, likes FROM pub_deck ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ${likes ? 'likes DESC, ' : ''}seq DESC LIMIT ${PAGE + 1}`).bind(...a).all();
  const rows = r.results || [], page = rows.slice(0, PAGE), last = page[page.length - 1];
  await fillBrackets(db, page);
  let decks = page.map(({ seq, pid, deck, b, maker, ...d })=>Object.assign(d, { by: maker, handle: publicHandle(pid), bracket: bracket(b) })), next = rows.length > PAGE ? last.likes + '.' + last.seq : '';
  if(!far) return json({ ok: true, decks, next });
  const f0 = farAsk ? await farAsk : { decks: [], next: '' };   // never throws: without that site our own list is whole
  const f = ciQ || brs.length ? Object.assign({}, f0, { decks: f0.decks.filter(d=>ciOk(d.ci) && (!brs.length || brs.includes(d.bracket))) }) : f0;   // 4.171: that site is not asked for these: its page is sieved here (a copy: the answer is kept in memory)
  if(likes) decks = decks.concat(f.decks).sort((x, y)=>(y.likes || 0) - (x.likes || 0));
  else { const m = []; for(let i = 0; i < Math.max(decks.length, f.decks.length); i++){ if(decks[i]) m.push(decks[i]); if(f.decks[i]) m.push(f.decks[i]); } decks = m; }   // that list has no dates: in turn
  next = next || f.next ? (next || '-') + '|' + (f.next || '-') : '';
  return json({ ok: true, decks, next, down: f.down || undefined });
}
