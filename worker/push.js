/* Deckhand 4.132: a notice on the phone within seconds, through Firebase
   Cloud Messaging (Google). Only the Android app (2.10 and up) uses it.
   What goes to Google is a nudge and nothing else: "look now". The app then
   asks this server what there is, as it always did every quarter of an hour;
   that look stays, for phones without Google services and for a lost nudge.
   Two Cloudflare secrets switch it on (either may hold either file):
     FCM_KEY   the service account file of the Firebase project (secret)
     FCM_APP   its google-services.json (tells the app which project to use)
   A nudge has one field, k:  soc (friends)  ver (a new version)
   clock (the clock of a draft changed)  test (the maker's button).
     POST /api/push  { op: 'conf' }            -> { conf } or { conf: null }
                     { op: 'reg', key, fid, tz } -> { maker }
                     { op: 'unreg', fid }
                     { op: 'test', key }       -> { step, devices, sent, why }   (maker) */
import { kvStore, ensureTables } from './store.js';
import { whoIs } from './accounts.js';
import { liveShas } from './release.js';
import { webFlush, webForget, webTest, onWebPush } from './webpush.js';   // 4.138: Apple and browsers

const APP = 'app.deckhand.companion', DAY = 864e5, KEEP = 60 * DAY, MAX_DEV = 6, MAX_SEND = 30;   // a request may make 50 calls
const FID = /^[A-Za-z0-9_-]{16,64}$/, TOKEN_URL = 'https://oauth2.googleapis.com/token';

/* ---------- the two files ---------- */
let _cfg = null;
export function pushCfg(env){
  const raw = [env.FCM_KEY || '', env.FCM_APP || ''];
  if(_cfg && _cfg.raw[0] === raw[0] && _cfg.raw[1] === raw[1]) return _cfg;
  const c = { raw, key: null, app: null, step: '' }; let bad = false, pkg = false;
  for(const t of raw){
    if(!t) continue;
    let j = null; try{ j = JSON.parse(t); }catch(e){}
    if(j && j.type === 'service_account' && j.client_email && j.private_key && j.project_id) c.key = { mail: j.client_email, pem: j.private_key, project: j.project_id };
    else if(j && j.project_info && Array.isArray(j.client)){
      const cl = j.client.find(x=>(((x || {}).client_info || {}).android_client_info || {}).package_name === APP), k = cl && ((cl.api_key || [])[0] || {}).current_key;
      if(cl && k) c.app = { app: cl.client_info.mobilesdk_app_id, project: j.project_info.project_id, sender: String(j.project_info.project_number || ''), key: k }; else pkg = true;
    }else bad = true;
  }
  c.step = c.key && c.app ? (c.key.project === c.app.project ? 'ok' : 'other') : pkg ? 'pkg' : bad ? 'bad' : 'missing';
  return (_cfg = c);
}

/* ---------- Google ---------- */
const b64u = (b)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const txt = (o)=>b64u(new TextEncoder().encode(typeof o === 'string' ? o : JSON.stringify(o)));
let _tok = null;   // { mail, v, until }: an hour's pass, kept in memory only
async function pass(cfg, fresh){
  if(!fresh && _tok && _tok.mail === cfg.key.mail && _tok.until > Date.now()) return _tok.v;
  const der = Uint8Array.from(atob(cfg.key.pem.replace(/-----[^-]+-----|\s/g, '')), c=>c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const head = txt({ alg: 'RS256', typ: 'JWT' }) + '.' + txt({ iss: cfg.key.mail, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: TOKEN_URL, iat: now, exp: now + 3600 });
  const jwt = head + '.' + b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(head)));
  const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString(), signal: AbortSignal.timeout(6000) });
  const j = await r.json().catch(()=>({}));
  if(!r.ok || !j.access_token) throw Object.assign(new Error('pass'), { why: String(j.error || r.status).slice(0, 60) });
  _tok = { mail: cfg.key.mail, v: j.access_token, until: Date.now() + Math.max(60, (+j.expires_in || 3600) - 300) * 1000 };
  return _tok.v;
}
const TTL = { soc: '7200s', ver: '86400s', clock: '900s', test: '300s' };
/* to: { fid } or { topic }. -> '' when it went, 'gone' for a phone that no longer has the app, else why not */
async function send(cfg, to, data){
  const body = JSON.stringify({ message: { ...to, data, android: { priority: 'high', ttl: TTL[data.k] || '3600s', collapseKey: data.k } } });
  for(let again = 0; ; again++){
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(cfg.key.project)}/messages:send`, { method: 'POST', headers: { authorization: 'Bearer ' + await pass(cfg, again), 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(6000) });
    if(r.ok){ await r.body?.cancel(); return ''; }
    if(r.status === 401 && !again){ await r.body?.cancel(); continue; }
    const j = await r.json().catch(()=>({})), e = j.error || {}, code = ((e.details || []).find(x=>x && x.errorCode) || {}).errorCode || e.status || '';
    return code === 'UNREGISTERED' && to.fid ? 'gone' : (r.status + ' ' + code).trim().slice(0, 60);
  }
}

/* ---------- the phones ---------- */
let ready = null;
function tables(db){
  if(!ready) ready = ensureTables(db).then(()=>db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS push_dev (fid TEXT PRIMARY KEY, pid TEXT NOT NULL, tz TEXT, t INTEGER NOT NULL)'),
    db.prepare('CREATE INDEX IF NOT EXISTS push_dev_pid ON push_dev (pid)'),
    db.prepare('CREATE TABLE IF NOT EXISTS push_told (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
  ])).catch(e=>{ ready = null; throw e; });
  return ready;
}
export async function pushForget(db, pid){ await webForget(db, pid); await tables(db); await db.prepare('DELETE FROM push_dev WHERE pid = ?').bind(pid).run(); }
const isMaker = async (db, pid)=>!!(await kvStore(db, 'maker').get('p:' + pid, { type: 'json' }));
/* The app shows nothing at night (22:00-8:00), so nobody is woken for that */
export function asleep(tz, t = Date.now()){
  let h; try{ h = +new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Europe/Amsterdam', hour: '2-digit', hourCycle: 'h23' }).format(t); }catch(e){ return false; }
  return h < 8 || h >= 22;
}
async function toPhones(env, cfg, l, dataOf){
  const db = env.DB; let sent = 0, why = '';
  for(let i = 0; i < l.length; i += 6) await Promise.all(l.slice(i, i + 6).map(async (d)=>{
    let r; try{ r = await send(cfg, { fid: d.fid }, dataOf(d)); }catch(e){ r = e.why || 'net'; }
    if(!r) sent++; else { why = r; if(r === 'gone') await db.prepare('DELETE FROM push_dev WHERE fid = ?').bind(d.fid).run(); }
  }));
  return { sent, why };
}

/* ---------- nudges: queued while a request is handled, sent after its answer ---------- */
let due = new Map();
/* now: also at night (a draft that is being played) */
export function wake(pid, now){ if(pid) due.set(pid + '|soc', { pid, k: 'soc', now: !!now || !!(due.get(pid + '|soc') || {}).now }); }
export function wakeClock(pids){ for(const pid of pids || []) due.set(pid + '|clock', { pid, k: 'clock', now: true }); }
export async function pushFlush(env){
  if(!due.size) return;
  const jobs = [...due.values()].slice(0, 80); due = new Map();
  if(env.DB) await webFlush(env, jobs).catch(e=>console.log('web push', String(e && (e.message || e.name) || e)));   // 4.138
  const cfg = pushCfg(env); if(cfg.step !== 'ok' || !env.DB) return;
  try{
    await tables(env.DB);
    const pids = [...new Set(jobs.map(x=>x.pid))];
    const r = await env.DB.prepare(`SELECT fid, pid, tz FROM push_dev WHERE pid IN (${pids.map(()=>'?').join(',')})`).bind(...pids).all(), l = [];
    for(const x of jobs) for(const d of r.results || []) if(d.pid === x.pid && (x.now || !asleep(d.tz))) l.push({ fid: d.fid, k: x.k, now: x.now });
    await toPhones(env, cfg, l.slice(0, MAX_SEND), (d)=>d.now && d.k === 'soc' ? { k: d.k, now: '1' } : { k: d.k });
  }catch(e){ console.log('push', String(e && (e.why || e.name) || e)); }
}
export function pushAfter(env, ctx){ if(due.size && ctx && ctx.waitUntil) ctx.waitUntil(pushFlush(env)); }

/* ---------- a new version: the maker's phones at once, the others when it is released ---------- */
let lookAt = 0, _known = {};
export async function tellVersion(env, fresh){
  const cfg = pushCfg(env); if(cfg.step !== 'ok' || !env.DB) return;
  if(!fresh && Date.now() - lookAt < 60000) return;
  lookAt = Date.now();
  const now = await liveShas(env, fresh), db = env.DB;
  const news = ['maker', 'all'].filter(k=>now[k] && _known[k] !== now[k]); if(!news.length) return;
  await tables(db);
  for(const k of news){
    _known[k] = now[k];   // this instance says it once; the row below makes that once for all of them
    const w = await db.prepare('INSERT INTO push_told (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v WHERE push_told.v <> excluded.v').bind(k, now[k]).run();
    if(!(w.meta && w.meta.changes)) continue;
    if(k === 'all'){ await send(cfg, { topic: 'updates' }, { k: 'ver' }); continue; }
    if(now.all === now.maker) continue;   // no hold: everyone hears it together
    const r = await db.prepare("SELECT fid FROM push_dev WHERE pid IN (SELECT substr(k, 3) FROM kv WHERE ns = 'maker' AND k LIKE 'p:%') LIMIT 12").all();
    await toPhones(env, cfg, r.results || [], ()=>({ k: 'ver' }));
  }
}
export function versionKick(env, ctx, fresh){
  if(!env.FCM_KEY || !ctx || !ctx.waitUntil || (!fresh && Date.now() - lookAt < 60000)) return;
  ctx.waitUntil(tellVersion(env, fresh).catch(e=>console.log('push version', String(e && (e.why || e.name) || e))));
}

/* ---------- the app's own calls ---------- */
export async function onPushApi(req, env, json, underLimit, ipKey){
  if(req.method !== 'POST' || !env.DB) return json({ ok: false }, 405);
  const t = await req.text(); if(t.length > 24000) return json({ ok: false, error: 'size' }, 413);
  let b; try{ b = JSON.parse(t); }catch(e){} if(!b || typeof b !== 'object') return json({ ok: false, error: 'json' }, 400);
  if(!(await underLimit(env.DB, 'push|' + ipKey, 300))) return json({ ok: false, error: 'limit' }, 429);
  const cfg = pushCfg(env), db = env.DB, fid = String(b.fid || '');
  if(b.op === 'conf') return json({ ok: true, conf: cfg.step === 'ok' ? cfg.app : null });
  if(b.op === 'unreg'){ if(!FID.test(fid)) return json({ ok: false, error: 'fid' }, 400); await tables(db); await db.prepare('DELETE FROM push_dev WHERE fid = ?').bind(fid).run(); return json({ ok: true }); }
  if(b.op === 'wkey' || b.op === 'web' || b.op === 'webdel' || b.op === 'webseen'){   // 4.138: an account is not needed for spoilers and updates
    const who = b.op === 'web' && /^[0-9a-f]{32}$/.test(String(b.key || '')) ? await whoIs(db, b.key) : null;
    return onWebPush(b, env, json, who);
  }
  if(b.op !== 'reg' && b.op !== 'test') return json({ ok: false, error: 'op' }, 400);
  if(!/^[0-9a-f]{32}$/.test(String(b.key || ''))) return json({ ok: false, error: 'key' }, 400);
  const { pid } = await whoIs(db, b.key); if(!pid) return json({ ok: false, error: 'signin' }, 401);
  const maker = await isMaker(db, pid);
  await tables(db);
  if(b.op === 'reg'){
    if(!FID.test(fid)) return json({ ok: false, error: 'fid' }, 400);
    const tz = /^[A-Za-z0-9_+\/-]{2,40}$/.test(String(b.tz || '')) ? b.tz : '';
    await db.batch([
      db.prepare('INSERT INTO push_dev (fid, pid, tz, t) VALUES (?, ?, ?, ?) ON CONFLICT (fid) DO UPDATE SET pid = excluded.pid, tz = excluded.tz, t = excluded.t').bind(fid, pid, tz, Date.now()),
      db.prepare('DELETE FROM push_dev WHERE t < ?').bind(Date.now() - KEEP),
      db.prepare('DELETE FROM push_dev WHERE pid = ? AND fid NOT IN (SELECT fid FROM push_dev WHERE pid = ? ORDER BY t DESC LIMIT ?)').bind(pid, pid, MAX_DEV)
    ]);
    return json({ ok: true, maker });
  }
  if(!maker) return json({ ok: false, error: 'owner' }, 403);
  const web = await webTest(env, pid);   // 4.138
  if(cfg.step !== 'ok') return json({ ok: true, web, step: cfg.step, set: [!!env.FCM_KEY, !!env.FCM_APP], devices: 0, sent: 0 });
  const l = (await db.prepare('SELECT fid FROM push_dev WHERE pid = ?').bind(pid).all()).results || [];
  try{ await pass(cfg, true); }catch(e){ return json({ ok: true, web, step: e.why ? 'refused' : /fetch|timeout|abort/i.test(String(e && e.name)) ? 'down' : 'bad', why: e.why || '', devices: l.length, sent: 0 }); }
  const r = await toPhones(env, cfg, l, ()=>({ k: 'test' }));
  return json({ ok: true, web, step: !l.length || (!r.sent && r.why === 'gone') ? 'none' : r.sent ? 'ok' : 'refused', why: r.why, devices: l.length, sent: r.sent });
}
