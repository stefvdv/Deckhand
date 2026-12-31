/* Deckhand 4.0: a calmer rollout. Normally every push reaches everyone at
   once. When the maker turns "hold" on, a new push reaches only the maker's
   own devices (a cookie the maker panel sets); everyone else keeps getting
   the version the maker last released, fetched from that exact commit on
   GitHub. The maker then releases it to everyone, or sends everyone back to
   an earlier release. Anything that goes wrong here falls back to the
   current files: this can hold a version back, never break the site. */
import { kvStore } from './store.js';
import { makerWhy } from './maker.js';

const REPO_RAW = 'https://raw.githubusercontent.com/stefvdv/Deckhand/';
const PINNED = { '/': 'index.html', '/index.html': 'index.html', '/sw.js': 'sw.js', '/version.json': 'version.json' };
// 4.0: the app's own script files (deckhand-playtest.js, ...) belong to their version too
const pinnedFile = (p)=>PINNED[p] || (/^\/deckhand-[a-z]+\.js$/.test(p) && p !== '/deckhand-check.js' ? p.slice(1) : '');
const TYPES = { 'index.html': 'text/html; charset=utf-8', 'sw.js': 'text/javascript; charset=utf-8', 'version.json': 'application/json; charset=utf-8' };
const COOKIE = 'dh_canary';
const cleanDev = (v)=>String(v || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);
const okSha = (s)=>/^[0-9a-f]{40}$/.test(String(s || ''));

let _build = null, _buildAt = 0;
/* the commit and version this deploy was built from (build.json, written by cf-dist) */
export async function buildInfo(env){
  if(_build && Date.now() - _buildAt < 60000) return _build;
  let b = { sha: '', v: '' };
  try{
    const r = await env.ASSETS.fetch(new Request('https://assets.local/build.json'));
    if(r.ok){ const j = await r.json(); b = { sha: okSha(j.sha) ? j.sha : '', v: String(j.v || '') }; }
  }catch(e){}
  _build = b; _buildAt = Date.now();
  return b;
}
let _st = null, _stAt = 0;
async function relState(env, fresh){
  if(!env.DB) return null;
  if(!fresh && _st && Date.now() - _stAt < 30000) return _st;
  try{ _st = await kvStore(env.DB, 'rel').get('state', { type: 'json' }); }catch(e){ _st = null; }
  _stAt = Date.now();
  return _st;
}
/* 4.81: an account is needed, and link codes and invitations are gone. As long
   as the maker holds the players on an older version, that version still gets
   its answers here; the moment 4.81 is released to them, this turns false. */
export async function oldAppsOut(env){
  const st = await relState(env);
  if(!st || !st.hold || !st.stable) return false;
  const [a, b] = String(st.stable.v || '0.0').split('.').map(Number);
  return !(a > 4 || (a === 4 && b >= 81));
}
/* 4.173: a rule that older apps cannot follow yet starts once everyone has the version that can */
export async function allHave(env, maj, min){
  try{ const [a, b] = String((await liveVersions(env)).all.v || '0.0').split('.').map(Number); return a > maj || (a === maj && b >= min); }catch(e){ return false; }
}
const isCanary = (req)=>new RegExp('(?:^|;\\s*)' + COOKIE + '=1').test(req.headers.get('cookie') || '');

/* 4.132: what the maker's devices run now and what everyone else runs */
export async function liveShas(env, fresh){
  const b = await buildInfo(env), st = await relState(env, fresh);
  return { maker: b.sha, all: st && st.hold && st.stable && okSha(st.stable.sha) ? st.stable.sha : b.sha };
}
/* 4.138: both, with their number, and what is new in them */
export async function liveVersions(env){
  const b = await buildInfo(env), st = await relState(env), held = st && st.hold && st.stable && okSha(st.stable.sha) ? st.stable : null;
  return { maker: { v: b.v, sha: b.sha }, all: held ? { v: String(held.v || ''), sha: held.sha } : { v: b.v, sha: b.sha } };
}
const _notes = new Map();
export async function versionNotes(env, x){
  if(_notes.has(x.sha)) return _notes.get(x.sha);
  try{
    const b = await buildInfo(env), r = b.sha === x.sha ? await env.ASSETS.fetch(new Request('https://assets.local/version.json')) : await fetch(REPO_RAW + x.sha + '/version.json', { cf: { cacheTtl: 86400 } });
    const j = r.ok ? await r.json() : null; if(j && j.notes){ _notes.set(x.sha, j.notes); return j.notes; }
  }catch(e){}
  return null;
}
export async function liveVersion(req, env){
  try{ const b = await buildInfo(env), st = await relState(env); return String((st && st.hold && st.stable && !isCanary(req) ? st.stable.v : b.v) || ''); }catch(e){ return ''; }
}
/* index.html / sw.js / version.json: the held version for everyone but the maker */
export async function releaseServe(req, env, ctx){
  const url = new URL(req.url), file = pinnedFile(url.pathname);
  if(!file || (req.method !== 'GET' && req.method !== 'HEAD')) return null;
  try{
    const st = await relState(env);
    if(!st || !st.hold || !st.stable || !okSha(st.stable.sha) || isCanary(req)) return null;
    const b = await buildInfo(env);
    if(!b.sha || b.sha === st.stable.sha) return null;
    const src = REPO_RAW + st.stable.sha + '/' + file;
    const cache = caches.default, key = new Request('https://rel.cache/' + st.stable.sha + '/' + file);
    let body = null;
    const hit = await cache.match(key);
    if(hit) body = await hit.arrayBuffer();
    else{
      const r = await fetch(src, { cf: { cacheTtl: 86400 } });
      if(!r.ok) return null;
      body = await r.arrayBuffer();
      if(body.byteLength < 20) return null;
      ctx && ctx.waitUntil && ctx.waitUntil(cache.put(key, new Response(body, { headers: { 'cache-control': 'public, max-age=86400' } })));
    }
    return new Response(req.method === 'HEAD' ? null : body, { headers: { 'content-type': TYPES[file] || 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'x-deckhand-release': st.stable.v || st.stable.sha.slice(0, 7) } });
  }catch(e){ return null; }
}

/* the maker panel: see, hold, release, roll back */
export async function onRelease(req, env, json){
  if(req.method !== 'POST' || !env.DB) return json({ ok: false }, 405);
  let body; try{ body = await req.json(); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  const why = await makerWhy(env, body);   // 4.173: the maker's account, not only the device
  if(why) return json({ ok: false, error: why }, 403);
  const store = kvStore(env.DB, 'rel');
  const b = await buildInfo(env);
  let st = (await relState(env, true)) || { hold: false, stable: null, hist: [] };
  st.hist = Array.isArray(st.hist) ? st.hist : [];
  const cur = b.sha ? { sha: b.sha, v: b.v, t: Date.now() } : null;
  const remember = (x)=>{ if(!x) return; st.hist = [x].concat(st.hist.filter(h=>h.sha !== x.sha)).slice(0, 8); };
  const a = String(body.action || 'state');
  if(a === 'hold'){
    if(!cur) return json({ ok: false, error: 'build' }, 409);
    if(!st.hold){ st.hold = true; st.stable = cur; remember(cur); }
  }else if(a === 'release'){
    if(!cur) return json({ ok: false, error: 'build' }, 409);
    st.stable = cur; remember(cur);
  }else if(a === 'back'){
    const sha = String(body.sha || '');
    const to = st.hist.find(h=>h.sha === sha);
    if(!to) return json({ ok: false, error: 'sha' }, 400);
    st.hold = true; st.stable = to;
  }else if(a === 'off'){
    st.hold = false; st.stable = null;
  }else if(a !== 'state') return json({ ok: false, error: 'action' }, 400);
  if(a !== 'state'){ await store.setJSON('state', st); _st = st; _stAt = Date.now(); }
  const out = json({ ok: true, hold: !!st.hold, stable: st.stable, current: cur, hist: st.hist });
  // the maker's device always runs the newest version
  const res = new Response(out.body, out);
  res.headers.append('set-cookie', COOKIE + '=1; Path=/; Max-Age=31536000; Secure; SameSite=Lax');
  return res;
}
