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
   4.103: the decks friends share, too. Wants, comments and trades are not agreed yet. */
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
const LED = ['commander', 'admiral', 'paupercommander', 'predh', 'duel'];   // the other formats keep a sideboard where these have a maybeboard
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
/* 4.86: how the deck did at the table. The agreed representation has no field
   for it (and allows no others), so it goes along as plain text below the
   description: the other app shows it without having to know about games.
   Never the names of the other players. */
export function gamesText(d, link){
  const g = d.games, nl = d.lang === 'nl', T = (a, b)=>nl ? a : b, arr = (v)=>Array.isArray(v) ? v : [], num = (v)=>+v || 0;
  const n = g && typeof g === 'object' ? num(g.n) : 0, w = n ? Math.min(n, num(g.w)) : 0; if(n < 1) return '';
  const L = [T('— Speelresultaten uit Deckhand —', '— Game results from Deckhand —')];
  L.push(`${n} ${n === 1 ? T('potje', 'game') : T('potjes', 'games')} · ${w}–${n - w} · ${Math.round(100 * w / n)}% ${T('gewonnen', 'won')}${num(g.turns) ? ' · ' + T('gem. ', 'avg ') + num(g.turns) + ' ' + T('beurten', 'turns') : ''}`);
  const form = arr(g.list).slice(0, 10).map(x=>x && x.res === 'W' ? 'W' : 'L'); if(form.length) L.push(T('Laatste potjes (nieuwste eerst): ', 'Last games (newest first): ') + form.join(' '));
  const pairs = (a)=>arr(a).filter(Array.isArray).slice(0, 5).map(([c, k])=>text(c, 120) + ' ×' + num(k)).join(', ');
  if(pairs(g.mvp)) L.push(T('Beste kaarten: ', 'Best cards: ') + pairs(g.mvp));
  if(pairs(g.weak)) L.push(T('Zwakste kaarten: ', 'Weakest cards: ') + pairs(g.weak));
  if(num(g.v) >= 2){   // before that the analysis could name players
    const chips = arr(g.chips).filter(Array.isArray).slice(0, 8).map(([v, l])=>text(l, 40) + ' ' + text(v, 20)); if(chips.length) L.push(chips.join(' · '));
    const vs = arr(g.vs).filter(Array.isArray).slice(0, 6).map(([c, a, b])=>`${text(c, 120)} ${num(a)}–${num(b)}`); if(vs.length) L.push(T('Tegen: ', 'Versus: ') + vs.join(', '));
    arr(g.an).slice(0, 10).forEach(l=>{ const t = text(l, 300); if(t) L.push('• ' + t); });
  }
  if(link) L.push(T('Grafieken en alle potjes, bij Deck Log: ', 'Charts and all games, under Deck Log: ') + link);
  return L.join('\n').slice(0, 6000);
}
/* one of our own shared decks (decks.js) in the shared representation */
export function toSnapshot(d, link, friend){   // friend (4.103): for a friend on the other server -- without the games
  if(!d || !d.name) return null;
  const x = d.x || {}, cards = [];
  const add = (c, board)=>{ if(c && c.n) cards.push({ name: String(c.n), quantity: Math.max(1, Math.round(+c.q) || 1), board, scryfallId: c.s || (friend && (String(c.img || '').match(/^https:\/\/cards\.scryfall\.io\/.*\/([0-9a-f-]{36})\./) || [])[1]) || undefined, oracleId: c.o }); };
  if(Array.isArray(d.fc)) d.fc.forEach(c=>add(c, BOARDS.includes(c && c.b) ? c.b : 'main'));   // 4.78: every printing by itself
  else {   // a link from before 4.78 holds names only
    (d.leaders || []).forEach(c=>add(c, 'commander'));
    (d.groups || []).forEach(g=>((g && g.cards) || []).forEach(c=>add(c, 'main')));
    (d.maybe || []).forEach(c=>add(c, friend && !LED.includes(d.fk || 'commander') ? 'sideboard' : 'maybeboard'));
  }
  const gt = friend ? '' : gamesText(d, link), ds = text(d.desc || '', 20000 - gt.length - 2);
  return cleanSnapshot({ name: d.name, format: d.fk || x.f || 'commander', description: [ds, gt].filter(Boolean).join('\n\n'), cards, updated: d.t > 0 ? new Date(d.t).toISOString() : undefined });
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
    const deck = rec && rec.d && toSnapshot(rec.d, new URL(env.URL || req.url).origin + '/d/' + m[1]);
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
/* 4.119: the public decks of the other site, as its own app reads them (no
   signature: everyone may see them). Our own decks stand in that list too and
   are left out, and so are the ones it brings in from Moxfield. */
const pubMem = new Map();   // in memory, one minute
const FAR = PEERS[0], IMG = (id)=>`https://cards.scryfall.io/normal/front/${id[0]}/${id[1]}/${id}.jpg`;
export async function peerPublicList({ q, fmt, likes, cur }){
  if(cur && !/^(?:d~)?[\d.~]{1,40}$/.test(cur)) return { decks: [], next: '' };
  if(fmt === 'admiral') return { decks: [], next: '' };   // agreed: that format stays here
  const u = '/api/public-decks?' + new URLSearchParams(Object.assign({}, likes ? { sort: 'likes' } : {}, q ? { q } : {}, fmt ? { format: fmt } : {}, cur ? { cursor: cur } : {}));
  const c = pubMem.get(u); if(c && Date.now() - c.t < 60000) return c.v;
  const r = await ask(FAR, u);
  if(r.s !== 200 || !r.j || !Array.isArray(r.j.decks)) return { decks: [], next: '', down: FAR.name };
  const decks = r.j.decks.slice(0, 60).filter(d=>d && /^[0-9a-f]{32}$/.test(d.id || '')).map(d=>{
    const b = +d.bracket, f = text(d.format, 20).toLowerCase();
    return { id: 'r-' + d.id, n: text(d.name, 200) || 'Deck', cmdr: '', img: UUID.test(d.coverId || '') ? IMG(d.coverId.toLowerCase()) : '', fmt: f || 'commander', ci: text(d.colors, 6).replace(/[^WUBRGC]/g, ''),
      by: text(d.author, 60), likes: Math.max(0, Math.min(1e7, Math.round(+d.likes) || 0)), handle: null, bracket: [1, 2, 3, 4, 5].includes(b) ? b : null, far: FAR.name };
  });
  const nx = typeof r.j.next === 'string' ? r.j.next : r.j.next ? String(r.j.next) : '';
  const v = { decks, next: /^(?:d~)?[\d.~]{1,40}$/.test(nx) ? nx : '' };
  if(pubMem.size > 60) pubMem.clear();
  pubMem.set(u, { t: Date.now(), v });
  return v;
}
export async function peerPublicDeck(id){
  const r = await ask(FAR, '/api/public-decks/' + id);
  if(r.s === 404 || r.s === 410) return { error: 'gone' };
  const p = r.s === 200 && r.j && r.j.payload, deck = p && fromOwn(p);
  return deck ? { deck, by: text(p.by, 60), far: FAR.name } : { error: 'busy' };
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
