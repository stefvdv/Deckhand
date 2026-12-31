/* Deckhand on Cloudflare (Workers with static assets).
   The site itself (index.html, icons, the APK) is served by Cloudflare
   straight from dist/. This code only answers what needs a server, at the
   SAME addresses the app already uses on Netlify:
     /.netlify/functions/judge | share-gate | sync | news | push-subscribe
     /.netlify/functions/move  (2.67: the one-time move from the old address)
     POST /  (feedback and share requests, Netlify's form format) -> a mail
     the data files (oracle-slim.jsonl.gz, ...) -> from GitHub's data branch
   Storage: D1 (binding DB). Keys: Cloudflare secrets (see wrangler.jsonc). */
import { handle as judgeHandle } from '../netlify/functions/judge.mjs';
import { handleJson as shareJson, handlePage as sharePage } from '../netlify/functions/share-gate.mjs';
import newsFn from '../netlify/functions/news.js';
import { syncHandle } from './sync.js';
import { kvStore, ensureTables } from './store.js';
import { SAFE } from './secure.js';   // 4.151
import { sendMail } from './mail.js';
import { onDeckApi, onDeckPage } from './decks.js';
import { onGroupApi, groupPage } from './fedgroups.js';   // 4.139: friends from mtgdeckhand.com in a playgroup
import { onDraftApi, draftPage } from './draft.js';   // 4.127: a draft, live for the whole table
import { onGameApi, onGamePage, onDeckImport } from './games.js';   // 2.89: shared games, deck import
import { onFormat } from './format.js';
import { onBrackets } from './brackets.js';
import { onProfileApi, agendaDaily, onPlayApi } from './profiles.js';
import { playPage } from './playweb.js';   // 4.147: the play calendar for who has no Deckhand
import { agendaFeed } from './agenda.js';
import { onBackupApi } from './backup.js';   // 4.67: only wipes what 4.66 sent (backups stay on the phone now)
import { onAccountApi } from './accounts.js';   // 4.75: sign in with Google
import { onWantsApi } from './wants.js';   // 4.8: a shared Wants list
import { onInviteApi } from './invite.js';   // 4.87
import { privacyPage } from './privacy.js';
import { onFederation, onFederationApi } from './federation.js';   // 4.78: deck links between Deckhand servers
import { fedKick } from './fedfriends.js';   // 4.80: friends on the other server
import { fedAfter } from './fedcomments.js';   // 4.116
import { onPushApi, pushAfter, versionKick } from './push.js';   // 4.132: notices on the phone within seconds
import { webKick, webCron } from './webpush.js';   // 4.138: notices on Apple devices and in browsers
import { onPublicApi } from './public.js';   // 4.78: decks set to Public
import { onRelease, releaseServe, oldAppsOut } from './release.js';   // 4.0: calmer rollout   // 3.38: profiles shared between friends   // 3.38: the maker sets the bracket limits live   // 3.28: the maker edits Admiral's format live
import { onErr, onErrs } from './errors.js';   // 3.40: errors on players' devices reach the maker
import { onSeen, onStats, onMaker, makerCookieFor } from './maker.js';      // 2.87: user count for the maker   // 2.83: short deck links

const DATA_FILES = new Set(['oracle-slim.jsonl.gz', 'rulings-slim.jsonl.gz', 'bulk-meta.json', 'tags-slim.jsonl.gz', 'tags-index.json',
  'combos-slim.jsonl.gz', 'prints-slim.tsv.gz', 'prices-slim.tsv.gz', 'prices-meta.json', 'arthash.tsv.gz', 'arthash-meta.json', 'meta.json', 'edhrec-slim.json.gz', 'edhrec-meta.json', 'brackets-watch.json']);
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS', 'access-control-allow-headers': 'content-type' };
const json = (o, status = 200, extra)=>Response.json(o, { status, headers: Object.assign({}, CORS, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, extra || {}) });
const sha = async (s)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))).map(b=>b.toString(16).padStart(2, '0')).join('');
const site = (env, req)=>(env.URL || new URL(req.url).origin).replace(/\/$/, '');
const esc = (s)=>String(s == null ? '' : s).replace(/[&<>"]/g, c=>({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* A day counter in the store: true while under the limit (and counts it). */
let limReady = null;
async function underLimit(db, key, max){
  if(!db) return true;
  // 4.151: counted in one step. Read-then-write let a burst of requests all
  // pass at once; and the counters of earlier days are cleared away now.
  const day = new Date().toISOString().slice(0, 10);
  if(!limReady) limReady = ensureTables(db).then(()=>db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS lim (k TEXT PRIMARY KEY, n INTEGER NOT NULL)'),
    db.prepare("DELETE FROM kv WHERE ns = 'limits'")
  ])).then(()=>db.prepare('DELETE FROM lim WHERE k < ?').bind(day).run()).catch(e=>{ limReady = null; throw e; });
  await limReady;
  const r = await db.prepare('INSERT INTO lim (k, n) VALUES (?, 1) ON CONFLICT (k) DO UPDATE SET n = n + 1 RETURNING n').bind(day + '|' + key).first();
  return !r || r.n <= max;
}
/* One household has one IPv6 block (/64) and can pick any address in it: all of them count as one. */
const ip64 = (ip)=>{
  if(!ip || ip.indexOf(':') < 0) return ip || '';
  const two = ip.split('::'), h = two[0] ? two[0].split(':') : [], t = two.length > 1 && two[1] ? two[1].split(':') : [];
  const full = two.length > 1 ? h.concat(Array(Math.max(0, 8 - h.length - t.length)).fill('0'), t) : h;
  return full.slice(0, 4).map(x=>String(x).toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
};

async function shareNotify(env, f){
  const text = `${f.message}\n\nToestaan (één keer): ${f.allow}\nWeigeren: ${f.refuse}\n\n${f.context || ''}`;
  const html = `<p>${esc(f.message)}</p><p><a href="${esc(f.allow)}">Toestaan (één keer)</a> &nbsp;·&nbsp; <a href="${esc(f.refuse)}">Weigeren</a></p><p style="color:#888;font-size:12px">${esc(f.context || '')}</p>`;
  return sendMail(env, { subject: `Deckhand: ${f.name || 'iemand'} wil de app delen`, text, html });
}

async function onForm(req, env){
  let fd;
  try{ fd = await req.formData(); }catch(e){ return new Response('bad form', { status: 400 }); }
  const form = String(fd.get('form-name') || '');
  if(fd.get('bot-field')) return new Response('ok');              // a bot filled the trap
  const ip = req.headers.get('cf-connecting-ip') || '';
  if(form === 'feedback'){
    if(!(await underLimit(env.DB, 'fb|' + await sha(ip), 8)) || !(await underLimit(env.DB, 'fb|all', 150))) return new Response('limit', { status: 429 });
    const files = ['screenshot1', 'screenshot2', 'screenshot3'].map(n=>fd.get(n)).filter(f=>f && typeof f === 'object' && f.size > 0 && f.size < 4_000_000);
    const message = String(fd.get('message') || '').slice(0, 5000), email = String(fd.get('email') || '').slice(0, 200), context = String(fd.get('context') || '').slice(0, 600);
    const diag = String(fd.get('diag') || '').slice(0, 12000);   // 2.88: only when the sender ticked the box
    const ok = await sendMail(env, { subject: 'Deckhand feedback' + (email ? ' van ' + email : ''),
      text: `${message}\n\n${email ? 'E-mail: ' + email + '\n' : ''}${context}${diag ? '\n\n--- Diagnose ---\n' + diag : ''}`, files });
    return new Response(ok ? 'ok' : 'mail failed', { status: ok ? 200 : 502 });
  }
  return new Response('unknown form', { status: 400 });
}

/* The move (2.67): the app on the old Netlify address sends all of a
   device's data here once and gets a one-time code; the app on this address
   collects it with that code (and the parcel is gone). Pieces of 600k
   characters keep every row well under D1's size limit. */
const OLD_SITE = 'https://deckhandcompanion.netlify.app';
const MOVE_PIECE = 600000, MOVE_MAX = 40_000_000, MOVE_KEEP = 3 * 86400000, MOVE_HELD = 80_000_000;
async function onMove(req, env){
  const db = env.DB;
  if(!db) return json({ ok: false, error: 'store' }, 503);
  const st = kvStore(db, 'move');
  if(req.method === 'POST'){
    const origin = req.headers.get('origin') || '';
    if(origin && origin !== OLD_SITE && origin !== new URL(req.url).origin) return json({ ok: false, error: 'origin' }, 403);
    const ip = req.headers.get('cf-connecting-ip') || '';
    if(!(await underLimit(db, 'mv|' + await sha(ip), 6)) || !(await underLimit(db, 'mv|all', 300))) return json({ ok: false, error: 'limit' }, 429);   // 4.151: was 30 and 3000
    const text = await req.text();
    if(!text || text.length > MOVE_MAX || text[0] !== '{') return json({ ok: false, error: 'size' }, 413);
    await st.get('-');                                   // makes the tables on a first call
    await db.prepare("DELETE FROM kv WHERE ns = 'move' AND t < ?").bind(Date.now() - MOVE_KEEP).run();
    // 4.151: all parcels that wait together stay under a fixed size, so this door cannot fill the database
    const held = await db.prepare("SELECT COALESCE(SUM(LENGTH(v)), 0) AS n FROM kv WHERE ns = 'move'").first();
    if((+(held && held.n) || 0) + text.length > MOVE_HELD) return json({ ok: false, error: 'limit' }, 429);
    const b = new Uint8Array(16); crypto.getRandomValues(b);
    const code = Array.from(b).map(x=>x.toString(16).padStart(2, '0')).join('');
    const n = Math.ceil(text.length / MOVE_PIECE), now = Date.now(), ins = [];
    for(let i = 0; i < n; i++) ins.push(db.prepare('INSERT INTO kv (ns, k, v, t) VALUES (?, ?, ?, ?)').bind('move', code + ':' + i, text.slice(i * MOVE_PIECE, (i + 1) * MOVE_PIECE), now));
    ins.push(db.prepare('INSERT INTO kv (ns, k, v, t) VALUES (?, ?, ?, ?)').bind('move', code, JSON.stringify({ n, len: text.length }), now));
    for(let i = 0; i < ins.length; i += 20) await db.batch(ins.slice(i, i + 20));
    return json({ ok: true, code });
  }
  if(req.method === 'GET'){
    const code = String(new URL(req.url).searchParams.get('c') || '').toLowerCase();
    if(!/^[0-9a-f]{32}$/.test(code)) return json({ ok: false, error: 'code' }, 400);
    const meta = await st.get(code, { type: 'json' });
    if(!meta || !(meta.n > 0)) return json({ ok: false, error: 'gone' }, 404);
    const parts = [];
    for(let i = 0; i < meta.n; i++){ const p = await st.get(code + ':' + i); if(p == null) return json({ ok: false, error: 'gone' }, 404); parts.push(p); }
    await db.prepare("DELETE FROM kv WHERE ns = 'move' AND (k = ? OR k LIKE ?)").bind(code, code + ':%').run();
    return new Response(parts.join(''), { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  }
  return json({ ok: false }, 405);
}

async function onData(name, req){
  const r = await fetch('https://raw.githubusercontent.com/stefvdv/Deckhand/data/' + name, { cf: { cacheTtl: 300 } });
  const h = new Headers(r.headers);
  ['content-security-policy', 'x-frame-options', 'strict-transport-security'].forEach(k=>h.delete(k));
  h.set('access-control-allow-origin', '*');
  h.set('cache-control', /meta|index/.test(name) ? 'no-cache' : 'public, max-age=300');
  return new Response(r.body, { status: r.status, headers: h });
}

export default {
  async scheduled(ev, env, ctx){ ctx.waitUntil(webCron(env)); ctx.waitUntil(agendaDaily(env).catch(()=>{})); },   // 4.141: every minute (wrangler.jsonc); timed notices no longer wait for someone to use Deckhand
  async fetch(req, env, ctx){
    const url = new URL(req.url), path = url.pathname;
    { const ip = req.headers.get('cf-connecting-ip') || '';   // 4.151
      if(ip.indexOf(':') >= 0){ try{ const h = new Headers(req.headers); h.set('cf-connecting-ip', ip64(ip)); req = new Request(req, { headers: h }); }catch(e){} } }
    if(req.method === 'OPTIONS' && (path.startsWith('/.netlify/functions/') || path.startsWith('/api/'))) return new Response(null, { status: 204, headers: CORS });
    try{
      if(path.startsWith('/api/')){ versionKick(env, ctx); webKick(env, ctx); }   // 4.132, 4.138
      if(path === '/.netlify/functions/judge'){
        if(req.method !== 'POST') return json({ ok: false }, 405);
        let body; try{ body = await req.json(); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
        if(!env.DB) return json({ ok: false, error: 'quota' }, 503);   // no counters, no questions (they cost money)
        const store = (n)=>kvStore(env.DB, n);
        if(!(await underLimit(env.DB, 'jq|' + await sha(req.headers.get('cf-connecting-ip') || ''), 120))) return json({ ok: false, error: 'quota' }, 429);   // 4.151: the judge's own limit goes by a device number the asker picks
        const r = await judgeHandle(body, { env, fetch: (...a)=>fetch(...a), store, ip: req.headers.get('cf-connecting-ip') || '' });
        return json(r.json, r.status);
      }
      if(path === '/.netlify/functions/share-gate'){
        const deps = { store: env.DB ? kvStore(env.DB, 'share-gate') : null, site: site(env, req), notify: (f)=>shareNotify(env, f),
          daily: env.SHARE_DAILY, perDevice: env.SHARE_PER_DEVICE, ownerKey: env.SHARE_OWNER_KEY || '' };
        if(!deps.store) return json({ ok: false, error: 'store' }, 503);
        const isForm = /x-www-form-urlencoded/.test(req.headers.get('content-type') || '');
        if(req.method === 'GET' || isForm){
          let t = url.searchParams.get('t'), a = url.searchParams.get('a');
          let why = '';
          if(isForm){ const f = new URLSearchParams(await req.text()); t = f.get('t') || t; a = f.get('a') || a; why = f.get('why') || ''; }
          const r = await sharePage(req.method, t, a, deps, why);
          return new Response(r.html, { status: r.status, headers: Object.assign({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, SAFE) });
        }
        let body; try{ body = await req.json(); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
        // 4.81: no more invitations; only the maker's own device still reports here
        if(!(body && (body.action === 'owner' || body.action === 'peek')) && !(await oldAppsOut(env))) return json({ ok: false, error: 'gone' }, 410);
        if(body && body.action === 'owner' && (!(await underLimit(env.DB, 'own|' + await sha(req.headers.get('cf-connecting-ip') || ''), 8)) || !(await underLimit(env.DB, 'own|all', 40))))
          return json({ ok: false, error: 'tries' }, 429);   // 4.151: its own limit went by a device number the sender picks, so the code could be guessed without end
        const r = await shareJson(body, deps);
        return json(r.json, r.status);
      }
      if(path === '/.netlify/functions/sync'){
        if(req.method !== 'POST') return json({ ok: false }, 405);
        let body; try{ body = await req.json(); }catch(e){ return json({ ok: false, error: 'json' }, 400); }
        const r = await syncHandle(body, env.DB, !(body && body.key) && await oldAppsOut(env));
        return json(r.json, r.status);
      }
      if(path === '/.netlify/functions/news'){
        const r = await newsFn.handler();
        return new Response(r.body, { status: r.statusCode || 200, headers: Object.assign({}, r.headers || {}, CORS) });
      }
      if(path === '/.netlify/functions/move') return onMove(req, env);
      if(path === '/api/seen'){
        // 2.88: a flood of made-up device numbers cannot fill the database
        const ip = req.headers.get('cf-connecting-ip') || '';
        if(!(await underLimit(env.DB, 'seen|' + await sha(ip), 20)) || !(await underLimit(env.DB, 'seen|all', 20000))) return json({ ok: false }, 429);
        return onSeen(req, env, json);
      }
      if(path === '/api/stats') return onStats(req, env, json);
      if(path === '/api/err') return onErr(req, env, json, underLimit, sha);
      if(path === '/api/errs') return onErrs(req, env, json);
      if(path === '/api/format') return onFormat(req, env, json);
      if(path === '/api/brackets') return onBrackets(req, env, json);
      if(path === '/api/profile' || path === '/api/account' || path.startsWith('/federation/')) fedKick(env, ctx);
      if(path === '/api/profile'){ const probe = req.clone(); const r = await onProfileApi(req, env, json, underLimit); fedAfter(env, ctx); pushAfter(env, ctx); return makerCookieFor(probe, env, r); }
      if(path === '/api/privacy') return privacyPage(req);   // 4.77
      if(path === '/api/account' || path === '/api/account/google') return onAccountApi(req, env, path, json, underLimit);
      if(path === '/api/maker') return onMaker(req, env, json, underLimit);   // 4.13: the maker panel follows the maker's profile
      if(path === '/api/release'){ const r = await onRelease(req, env, json); versionKick(env, ctx, true); return r; }
      if(path === '/api/push') return onPushApi(req, env, json, underLimit, await sha(req.headers.get('cf-connecting-ip') || ''));
      if(path.startsWith('/api/cal/')){   // 4.145: a player's own calendar link, read by their calendar app
        const m = /^\/api\/cal\/([0-9a-f]{32})\.ics$/.exec(path), no = ()=>new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
        if(!m || (req.method !== 'GET' && req.method !== 'HEAD')) return no();
        if(!(await underLimit(env.DB, 'calfeed|' + await sha(req.headers.get('cf-connecting-ip') || ''), 1500))) return new Response('Too many requests', { status: 429 });
        const ics = await agendaFeed(env.DB, m[1]); if(ics == null) return no();
        return new Response(req.method === 'HEAD' ? null : ics, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="deckhand.ics"', 'cache-control': 'private, max-age=600', 'x-robots-tag': 'noindex' } });
      }
      if(path.startsWith('/federation/')){ const r = await onFederation(req, env, path, underLimit); fedAfter(env, ctx); pushAfter(env, ctx); return r; }
      if(path === '/api/federation') return onFederationApi(req, env, json, underLimit);
      if(path === '/api/public' || path.startsWith('/api/public/')) return onPublicApi(req, env, path, json, underLimit);
      if(path.startsWith('/api/invite/')) return onInviteApi(req, env, path, json, underLimit, await sha(req.headers.get('cf-connecting-ip') || ''));
      if(path === '/api/wants'){ const r = await onWantsApi(req, env, json, underLimit); pushAfter(env, ctx); return r; }
      if(path === '/api/backup') return onBackupApi(req, env, json);
      if(path === '/api/deck' || path.startsWith('/api/deck/')) return onDeckApi(req, env, path, json, underLimit);
      if(path.startsWith('/d/') && (req.method === 'GET' || req.method === 'HEAD')) return onDeckPage(req, env, path, site(env, req));
      if(path === '/api/draft') return onDraftApi(req, env, json, underLimit, await sha(req.headers.get('cf-connecting-ip') || ''));
      if(path === '/api/group') return onGroupApi(req, env, json, underLimit, await sha(req.headers.get('cf-connecting-ip') || ''));   // 4.139
      if(path.startsWith('/g/group-') && (req.method === 'GET' || req.method === 'HEAD')) return groupPage(req, path.slice(9));
      if(path === '/api/play'){ const r = await onPlayApi(req, env, json, underLimit, await sha(req.headers.get('cf-connecting-ip') || '')); pushAfter(env, ctx); return r; }   // 4.147
      if(path.startsWith('/g/play-') && (req.method === 'GET' || req.method === 'HEAD')) return playPage(req, path.slice(8));
      if(path.startsWith('/g/draft-') && (req.method === 'GET' || req.method === 'HEAD')) return draftPage(req, path.slice(9));
      if(path === '/api/game') return onGameApi(req, env, json, underLimit);
      if(path.startsWith('/g/') && (req.method === 'GET' || req.method === 'HEAD')) return onGamePage(req, env, path, site(env, req));
      if(path === '/api/deckimport') return onDeckImport(req, env, json, underLimit);
      if(path === '/.well-known/assetlinks.json'){
        // Android App Links: a deck link (/d/...) opens in the Deckhand app
        // when it is installed (APK 1.5+), else in the browser as before.
        return new Response(JSON.stringify([{
          relation: ['delegate_permission/common.handle_all_urls'],
          target: { namespace: 'android_app', package_name: 'app.deckhand.companion',
            sha256_cert_fingerprints: ['85:EA:59:F3:EE:44:A5:23:D4:1F:0B:49:E7:15:AE:04:70:E0:6B:FA:1A:06:58:3F:11:F7:F3:0C:16:EA:3B:B0'] }
        }]), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' } });
      }
      if(path === '/.netlify/functions/push-subscribe'){
        // Web push is not on the Cloudflare side (yet): the Android app checks for itself.
        return json({ ok: false, error: 'off' }, 501);
      }
      if(path === '/' && req.method === 'POST') return onForm(req, env);
      const name = path.slice(1);
      if(DATA_FILES.has(name) && (req.method === 'GET' || req.method === 'HEAD')) return onData(name, req);
      { const held = await releaseServe(req, env, ctx); if(held) return shell(held); }
    }catch(e){
      console.log('error', path.replace(/(shares|d|g|deck|public|invite|cal)\/[^/]+/, '$1/…'), String(e && e.stack || e));   // 4.151: no secret link in the log
      return json({ ok: false, error: 'server' }, 500);
    }
    return shell(await env.ASSETS.fetch(req));
  }
};
/* 4.151: the app's own page is never shown inside another site's page (a
   trick to make you tap something you do not see), and always over https. */
function shell(r){
  if(!r || !/text\/html/.test(r.headers.get('content-type') || '')) return r;
  const h = new Headers(r.headers);
  h.set('content-security-policy', "frame-ancestors 'self'"); h.set('x-content-type-options', 'nosniff'); h.set('strict-transport-security', 'max-age=31536000');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}
