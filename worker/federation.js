/* Deckhand 4.78: the Deckhand federation, draft 0.1
   (github.com/rjjong/deckhand-federation). Two Deckhand servers, each with
   its own accounts and data, that can open each other's deck links.

   What we serve to a peer (public deck links only, no signature needed):
     GET /federation/v1/info          -> { server, version, capabilities }
     GET /federation/v1/shares/<id>   -> the deck in the shared representation
                                         (400, 404, 410 withdrawn, 429, 503)
   What our own app asks us:
     GET  /api/federation             -> { server, peers:[{ host, name }] }
     POST /api/federation { link }    -> { deck, server } or { error }
       errors: link (not a link we know), unsupported (open it in the browser),
       gone (no longer shared), busy (try again)

   We only ever talk to the peers listed here, never to a host taken from a
   link. Nothing of the player goes along, nothing is stored, and links stay
   out of the logs (that is why the app POSTs them).
   4.80: friends and their basic profiles (signed) are in fedfriends.js.
     POST /api/federation { check, device } -> the maker's check of the keys
   Later milestones (decks, Wants, comments, trades) are not agreed yet. */
import { kvStore } from './store.js';
import { fedCaps, onFedPost, fedCheck } from './fedfriends.js';

const PEERS = [{
  host: 'mtgdeckhand.com', name: 'mtgdeckhand.com',
  // https://mtgdeckhand.com/share?deck=s<22 characters>
  shareId: (u)=>u.pathname === '/share' ? ((u.searchParams.get('deck') || '').match(/^s([A-Za-z0-9_-]{22})$/) || [])[1] : '',
  // until that server speaks the federation: the address its own app uses
  own: (id)=>'/api/deck-share/' + id
}];
const CAPS = ['deck-links'];
const SHARE_RE = /^[A-Za-z0-9_-]{1,128}$/, OUR_RE = /^[A-Za-z0-9]{8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOARDS = ['commander', 'main', 'sideboard', 'maybeboard', 'companion'];
const MAX_BYTES = 1_000_000, MAX_ROWS = 1500, WAIT = 7000;
const sha = async (s)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(b=>b.toString(16).padStart(2, '0')).join('');
const text = (v, n)=>typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, n) : '';
const out = (o, status = 200)=>new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });

/* only the agreed fields, each of the agreed kind; null when it is no deck */
export function cleanSnapshot(d){
  if(!d || typeof d !== 'object' || !Array.isArray(d.cards)) return null;
  const name = text(d.name, 200), format = text(d.format, 40).toLowerCase();
  if(!name || !format) return null;
  const cards = [];
  for(const c of d.cards.slice(0, MAX_ROWS)){
    const n = text(c && c.name, 200), q = c && c.quantity;
    if(!n || !Number.isInteger(q) || q < 1 || !BOARDS.includes(c.board)) continue;
    const e = { name: n, quantity: Math.min(q, 999), board: c.board };
    if(UUID.test(c.scryfallId || '')) e.scryfallId = c.scryfallId.toLowerCase();
    if(UUID.test(c.oracleId || '')) e.oracleId = c.oracleId.toLowerCase();
    cards.push(e);
  }
  const r = { name, format, cards }, ds = text(d.description, 20000);
  if(ds) r.description = ds;
  const t = typeof d.updated === 'string' ? Date.parse(d.updated) : NaN;
  if(t > 0) r.updated = new Date(t).toISOString();
  return r;
}
/* one of our own shared decks (decks.js) in the shared representation */
export function toSnapshot(d){
  if(!d || !d.name) return null;
  const x = d.x || {}, cards = [];
  const add = (c, board)=>{ if(c && c.n) cards.push({ name: String(c.n), quantity: Math.max(1, Math.round(+c.q) || 1), board, scryfallId: c.s, oracleId: c.o }); };
  if(Array.isArray(d.fc)) d.fc.forEach(c=>add(c, BOARDS.includes(c && c.b) ? c.b : 'main'));   // 4.78: every printing by itself
  else {   // a link from before 4.78 holds names only
    (d.leaders || []).forEach(c=>add(c, 'commander'));
    (d.groups || []).forEach(g=>((g && g.cards) || []).forEach(c=>add(c, 'main')));
    (d.maybe || []).forEach(c=>add(c, 'maybeboard'));
  }
  return cleanSnapshot({ name: d.name, format: d.fk || x.f || 'commander', description: d.desc || '', cards, updated: d.t > 0 ? new Date(d.t).toISOString() : undefined });
}
/* the deck as mtgdeckhand.com hands it to its own app: names, one per copy */
export function fromOwn(p){
  if(!p || typeof p !== 'object') return null;
  const cards = [];
  const add = (a, board)=>{ const m = new Map(); (Array.isArray(a) ? a : [a]).forEach(n=>{ if(typeof n === 'string' && n.trim()) m.set(n, (m.get(n) || 0) + 1); }); m.forEach((q, n)=>cards.push({ name: n, quantity: q, board })); };
  add([p.a, p.a2], 'commander'); add(p.c, 'main'); add(p.s, 'sideboard'); add(p.m, 'maybeboard'); add(p.cp, 'companion');
  return cleanSnapshot({ name: p.n, format: p.f || 'commander', description: p.ds || '', cards });
}

/* ---------- what a peer asks us ---------- */
export async function onFederation(req, env, path, underLimit){
  if(req.method === 'POST') return onFedPost(req, env, path, underLimit);   // 4.80
  if(req.method !== 'GET' && req.method !== 'HEAD') return out({ error: 'method' }, 405);
  if(path === '/federation/v1/info') return out({ server: new URL(env.URL || req.url).host, version: 1, capabilities: CAPS.concat(await fedCaps(env)) });
  const m = path.match(/^\/federation\/v1\/shares\/([^/]*)$/);
  if(!m) return out({ error: 'not_found' }, 404);
  if(!SHARE_RE.test(m[1])) return out({ error: 'share' }, 400);
  if(!env.DB) return out({ error: 'unavailable' }, 503);
  try{
    if(!(await underLimit(env.DB, 'fed|' + await sha(req.headers.get('cf-connecting-ip') || ''), 3000))) return out({ error: 'limit' }, 429);
    const rec = OUR_RE.test(m[1]) ? await kvStore(env.DB, 'deck').get(m[1], { type: 'json' }) : null;
    if(rec && rec.gone) return out({ error: 'gone' }, 410);
    const deck = rec && toSnapshot(rec.d);
    return deck ? out(deck) : out({ error: 'not_found' }, 404);
  }catch(e){ console.log('federation share', String(e && e.message || e)); return out({ error: 'unavailable' }, 503); }
}

/* ---------- what we ask a peer ---------- */
export function peerLink(link){
  let u; try{ u = new URL(String(link || '').trim()); }catch(e){ return null; }
  if(u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const peer = PEERS.find(p=>p.host === u.host), id = peer && peer.shareId(u);
  return id ? { peer, id } : null;
}
/* { s: status, j: body }; s 0 = no (usable) answer */
async function ask(peer, path){
  try{
    const r = await fetch('https://' + peer.host + path, { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(WAIT) });
    if(r.status !== 200){ try{ await r.body?.cancel(); }catch(e){} return { s: r.status, j: null }; }
    if(!/json/i.test(r.headers.get('content-type') || '')){ try{ await r.body?.cancel(); }catch(e){} return { s: 404, j: null }; }   // a web page: this address does not exist there
    const rd = r.body.getReader(), dec = new TextDecoder(); let t = '', n = 0;
    for(;;){
      const { done, value } = await rd.read(); if(done) break;
      n += value.length; if(n > MAX_BYTES){ await rd.cancel(); return { s: 0, j: null }; }
      t += dec.decode(value, { stream: true });
    }
    return { s: 200, j: JSON.parse(t + dec.decode()) };
  }catch(e){ console.log('peer', peer.host, String(e && e.name || e)); return { s: 0, j: null }; }
}
const infos = new Map();   // host -> { t, ok }; in memory only, for ten minutes
async function speaks(peer){
  const c = infos.get(peer.host); if(c && Date.now() - c.t < 600000) return c.ok;
  const r = await ask(peer, '/federation/v1/info');
  if(r.s === 0 || r.s === 429 || r.s >= 500) return null;   // cannot tell now
  const ok = !!(r.j && r.j.version === 1 && Array.isArray(r.j.capabilities) && r.j.capabilities.includes('deck-links'));
  infos.set(peer.host, { t: Date.now(), ok });
  return ok;
}
export async function openPeerDeck(link){
  const f = peerLink(link); if(!f) return { error: 'link' };
  const { peer, id } = f, fed = await speaks(peer);
  const r = await ask(peer, fed ? '/federation/v1/shares/' + id : peer.own(id));
  if(r.s === 404 || r.s === 410) return { error: 'gone', server: peer.name };
  if(r.s === 0 || r.s === 429 || r.s >= 500) return { error: 'busy', server: peer.name };
  const deck = r.j && (fed ? cleanSnapshot(r.j) : fromOwn(r.j.payload));
  return deck ? { deck, server: peer.name } : { error: 'unsupported', server: peer.name };
}
export async function onFederationApi(req, env, json, underLimit){
  if(req.method === 'GET') return json({ ok: true, server: new URL(env.URL || req.url).host, peers: PEERS.map(p=>({ host: p.host, name: p.name })) });
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const t = await req.text(); if(t.length > 3000) return json({ ok: false, error: 'link' }, 413);
  let b; try{ b = JSON.parse(t) || {}; }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  if(b.check){   // 4.80: only on the maker's own device
    const rec = /^[a-z0-9]{6,40}$/i.test(String(b.device || '')) ? await kvStore(env.DB, 'share-gate').get('dev:' + b.device, { type: 'json' }) : null;
    if(!rec || !rec.owner) return json({ ok: false, error: 'owner' }, 403);
    return json({ ok: true, fed: await fedCheck(env) });
  }
  if(!peerLink(b.link)) return json({ ok: false, error: 'link' }, 400);
  if(!(await underLimit(env.DB, 'fo|' + await sha(req.headers.get('cf-connecting-ip') || ''), 200)) || !(await underLimit(env.DB, 'fo|all', 5000))) return json({ ok: false, error: 'limit' }, 429);
  const r = await openPeerDeck(b.link);
  return json(Object.assign({ ok: !r.error }, r));
}
