/* Deckhand 4.75: accounts. Based on the accounts of Remo's Deckhand
   (github.com/rjjong/Deckhand, GPL v3), rebuilt for Cloudflare and D1.

   Until now a random secret (the profile key) said who you were, and a link
   code tied your devices together. An account takes over both:
     - the profile id (pid) stays the same, so friends, likes, comments,
       groups and trades simply carry on; "pid@deckhand" is also the address
       other Deckhand servers will know you by (the federation);
     - every device that signs in gets a key of its own, which works wherever
       the old profile key worked and dies at sign-out;
     - the synced data hangs on the account instead of on a code.
   Google proves who you are, or (4.78) an e-mail address with a password, or
   a one-time code by mail once we can send mail.

   GET  /api/account                      -> { google, mail }  what is switched on
   POST /api/account { op, ... }
     start  { challenge }                 -> { url, state }    (the Google page)
     mail   { challenge, email, lang, why } -> {}              (mails a code)
     pw     { challenge, email, pass, make, confirm } -> { code } or { mailed }   (4.78: a password)
     login  { verifier, code, name, only, adopt:{ prof, sync } }
                                          -> { key, user, created, space, fresh }
     me     { key }                       -> { user }
     logout { key }                       -> {}
     setpw  { key, email, pass }          -> { user }          (4.78: set or change it)
     link   { key, verifier, code }       -> { user }          (4.78: add Google)
     delete { key, confirm:'DELETE' }     -> {}
   POST /api/account/google               Google sends its answer here

   The device makes a verifier and sends only its hash (the challenge). The
   sign-in happens in a browser window, which then shows a short code; only
   verifier + code together sign in. So a link someone else sends you never
   signs THEM in, and a code read over your shoulder is useless.

   Passwords (4.78): the app never sends the password itself. It stretches it
   on the device (PBKDF2, 600,000 rounds, salted with the address) and sends
   the outcome; the server keeps only a salted hash of that. So neither the
   server nor a stolen database holds anything you could sign in with, and the
   heavy work does not run on the server. Nobody has proven such an address is
   theirs, so it only signs in to the account it was made for: it never opens
   or joins an account that Google or a mailed code made for that address.

   A forgotten password (4.177, once mail is switched on): a code mailed to
   the address signs in on the device that asked for it, and that device may
   then choose a new password without the old one (for a quarter of an hour).
   The mailbox is the proof. If nobody had proven the address before, the
   password someone once chose for it stops working at that moment and every
   device is signed out: whoever made an account with an address that is not
   theirs loses it to the owner of the mailbox. A new account proves its
   address the same way before it exists (apps from 4.177).

   4.81: a deck or a collection needs an account, and the number of accounts is what keeps
   the site within the free plan: ACCT_MAX places (the maker changes it in the
   maker panel), and no new ones once the database is nearly full. Signing in
   to an account that exists always works, and so does making one on a device
   that already used Deckhand before accounts were needed.

   Switched on by GOOGLE_CLIENT_ID (or CLIENT_ID below: it is public, not a
   secret) and, for mail, RESEND_API_KEY + ACCOUNT_MAIL_FROM (an address on a
   domain of our own; Resend mails nobody else without one). */
import { kvStore, ensureTables } from './store.js';
import { idOf } from '../netlify/functions/sync.mjs';
import { pidOf, wipeSocial } from './profiles.js';
import { fedForget } from './fedfriends.js';   // 4.80
import { farDropAll } from './fedgroups.js';   // 4.139
import { agendaForget, agendaMove } from './agenda.js';   // 4.141
import { sendMail } from './mail.js';
import { oldAppsOut, allHave } from './release.js';

const CLIENT_ID = '85355038810-lde1019h4tvctrkrklksq4dh7ad8s8e1.apps.googleusercontent.com';   // <number>-<letters>.apps.googleusercontent.com
const CALLBACK = '/api/account/google';
const CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const DAY = 86400000, START_MS = 15 * 60000, CODE_MS = 10 * 60000, IDLE_MS = 400 * DAY;
const HEX32 = /^[0-9a-f]{32}$/, HEX64 = /^[0-9a-f]{64}$/;
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const toHex = (b)=>Array.from(b).map(x=>x.toString(16).padStart(2, '0')).join('');
const rand = (n)=>{ const b = new Uint8Array(n); crypto.getRandomValues(b); return toHex(b); };
const sha = async (s)=>toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
const newCode = ()=>{ const b = new Uint8Array(8); crypto.getRandomValues(b); return Array.from(b).map(x=>ABC[x % 32]).join(''); };
const cleanCode = (v)=>String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
const cleanName = (v)=>String(v == null ? '' : v).normalize('NFC').replace(/[\p{Cc}\p{Cf}@]/gu, '').trim().slice(0, 40);
export function normalizeEmail(v){
  const e = String(v || '').trim().toLowerCase();
  return e.length <= 254 && !e.startsWith('.') && !e.includes('..') && !e.includes('.@')
    && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?!-)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(e) ? e : null;
}
const clientId = (env)=>env.GOOGLE_CLIENT_ID || CLIENT_ID;
const mailOn = (env)=>!!(env.RESEND_API_KEY && env.ACCOUNT_MAIL_FROM);
const siteOf = (env, req)=>(env.URL || new URL(req.url).origin).replace(/\/$/, '');

let ready = null;
export const acctTables = (db)=>tables(db);   // 4.80
function tables(db){
  if(!ready) ready = ensureTables(db).then(()=>db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS acct (id TEXT PRIMARY KEY, sub TEXT UNIQUE, email TEXT UNIQUE, shown TEXT, pid TEXT NOT NULL UNIQUE, space TEXT NOT NULL UNIQUE, t INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS acct_key (h TEXT PRIMARY KEY, id TEXT NOT NULL, seen INTEGER NOT NULL, dead INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE INDEX IF NOT EXISTS acct_key_id ON acct_key (id)'),
    db.prepare('CREATE TABLE IF NOT EXISTS acct_pw (login TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, hash TEXT NOT NULL, t INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS acct_tix (k TEXT PRIMARY KEY, v TEXT NOT NULL, exp INTEGER NOT NULL)')
  ])).catch(e=>{ ready = null; throw e; });
  return ready;
}

/* Who does this key belong to? { pid, acct } for a signed-in device, { pid }
   for a profile from before accounts, { dead:true } after signing out. */
export async function whoIs(db, key){
  await tables(db);
  const h = await sha('acct|' + key);
  const r = await db.prepare('SELECT k.dead, k.seen, a.id, a.pid, a.space, a.sub, a.shown FROM acct_key k LEFT JOIN acct a ON a.id = k.id WHERE k.h = ?').bind(h).first();
  if(!r){
    // 4.151: a profile from before accounts that now belongs to an account: its old key is dead (it stayed a way in, even after signing out or a new password)
    const pid = await pidOf(key);
    if(await db.prepare('SELECT 1 AS n FROM acct WHERE pid = ?').bind(pid).first()) return { dead: true };
    return { pid, acct: null };
  }
  if(r.dead || !r.pid || Date.now() - r.seen > IDLE_MS) return { dead: true };
  if(Date.now() - r.seen > 7 * DAY) await db.prepare('UPDATE acct_key SET seen = ? WHERE h = ?').bind(Date.now(), h).run();
  return { pid: r.pid, acct: { id: r.id, pid: r.pid, space: r.space, sub: r.sub, shown: r.shown } };
}
/* 4.81: how many accounts there are, how many fit, and is there room for one more */
const ACCT_MAX = 100, DB_FULL = 450e6, NEEDED_SINCE = '2026-12-26';   // the free database holds 500 MB
export async function acctRoom(db){
  await tables(db);
  const m = await kvStore(db, 'maker').get('acctMax', { type: 'json' }), max = m && m.n > 0 ? m.n : ACCT_MAX;
  const r = await db.prepare('SELECT COUNT(*) AS n FROM acct').all();
  const n = Number(r.results && r.results[0] && r.results[0].n) || 0, bytes = Number(r.meta && r.meta.size_after) || 0;
  return { n, max, full: n >= max || bytes > DB_FULL };
}
export const setAcctMax = (db, n)=>kvStore(db, 'maker').setJSON('acctMax', { n: Math.max(1, Math.min(5000, Math.round(+n) || ACCT_MAX)), t: Date.now() });
/* a device that was here before accounts were needed (worker/maker.js counts them) always gets its place */
async function placeFor(db, device){
  if(!(await acctRoom(db)).full) return true;
  const dev = String(device || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);
  const s = dev.length >= 6 ? await kvStore(db, 'seen').get(dev, { type: 'json' }) : null;
  return !!(s && s.f && s.f < NEEDED_SINCE);
}
/* the synced document of a signed-in device, or null */
export async function spaceOf(db, key){
  if(!db || !HEX32.test(String(key || ''))) return null;
  const w = await whoIs(db, String(key));
  return w.acct ? w.acct.space : null;
}

const putTix = (db, k, v, ms)=>db.batch([
  db.prepare('DELETE FROM acct_tix WHERE exp <= ?').bind(Date.now()),
  db.prepare('INSERT OR REPLACE INTO acct_tix (k, v, exp) VALUES (?, ?, ?)').bind(k, JSON.stringify(v), Date.now() + ms)
]);
async function takeTix(db, k){   // read and gone in one step: every ticket works once
  const r = await db.prepare('DELETE FROM acct_tix WHERE k = ? RETURNING v, exp').bind(k).first();
  return r && r.exp > Date.now() ? JSON.parse(r.v) : null;
}
const pwHash = (salt, pass)=>sha('pw|' + salt + '|' + pass);
const FRESH_MS = 15 * 60000;   // 4.177: how long a device that came in by a mailed code may choose a new password
const freshKey = async (key)=>'r:' + await sha('acct|' + key);
/* 4.177: the account a password was made for, by the address it signs in with */
const byLogin = (db, email)=>db.prepare('SELECT a.* FROM acct_pw w JOIN acct a ON a.id = w.id WHERE w.login = ?').bind(email).first();
const MAIL_L = (nl, a, b)=>nl ? a : b;
function mailCode(env, to, code, nl, why){
  const nice = code.slice(0, 4) + '-' + code.slice(4);
  const what = why === 'reset' ? MAIL_L(nl, 'om een nieuw wachtwoord te kiezen', 'to choose a new password')
    : why === 'new' ? MAIL_L(nl, 'om je e-mailadres te bevestigen', 'to confirm your email address') : MAIL_L(nl, 'om in te loggen', 'to sign in');
  return sendMail(env, { to, from: env.ACCOUNT_MAIL_FROM, subject: MAIL_L(nl, `${nice} is je Deckhand-code`, `${nice} is your Deckhand code`),
    text: MAIL_L(nl, `Vul deze code in Deckhand in ${what}:\n\n${nice}\n\nHij werkt 10 minuten, en alleen op het toestel waarop je hem aanvroeg. Niet zelf gevraagd? Dan hoef je niets te doen. Geef de code aan niemand.`,
      `Enter this code in Deckhand ${what}:\n\n${nice}\n\nIt works for 10 minutes, and only on the device that asked for it. Did not ask for it? Then you need not do anything. Give the code to nobody.`) });
}
const same = (a, b)=>{ let d = a.length ^ b.length; for(let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0); return d === 0; };
const codeKey = async (challenge, code)=>'c:' + await sha(challenge + '|' + code);

/* ---------- Google ---------- */
const unb64 = (s)=>Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c=>c.charCodeAt(0));
let certs = null, certsAt = 0;
async function googleKey(kid){
  const find = ()=>certs && certs.find(k=>k.kid === kid);
  if(!find() || Date.now() - certsAt > 3600000){
    if(find() == null && Date.now() - certsAt < 10000) return null;   // an unknown key does not make us ask again and again
    const r = await fetch(CERTS); if(!r.ok) throw new Error('certs ' + r.status);
    certs = (await r.json()).keys || []; certsAt = Date.now();
  }
  return find() || null;
}
/* the claims of a genuine, fresh Google id token made for us, or null */
export async function verifyGoogle(token, cid, nonce){
  try{
    const p = String(token || '').split('.'); if(p.length !== 3 || token.length > 8000) return null;
    const dec = (s)=>JSON.parse(new TextDecoder().decode(unb64(s)));
    const head = dec(p[0]), c = dec(p[1]);
    if(head.alg !== 'RS256') return null;
    const jwk = await googleKey(head.kid); if(!jwk || jwk.kty !== 'RSA') return null;
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    if(!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64(p[2]), new TextEncoder().encode(p[0] + '.' + p[1])))) return null;
    const now = Date.now() / 1000;
    if(c.iss !== 'https://accounts.google.com' && c.iss !== 'accounts.google.com') return null;
    if(c.aud !== cid || (c.azp && c.azp !== cid) || !(c.exp > now - 60) || !(c.iat < now + 300)) return null;
    if(!nonce || c.nonce !== nonce || typeof c.sub !== 'string' || !c.sub || c.sub.length > 255) return null;
    return c;
  }catch(e){ console.log('google token', String(e)); return null; }
}
const L = (nl, a, b)=>nl ? a : b;
/* the little page Google returns to: it hands the code to the app that is
   waiting in this browser, and shows it for the Android app */
function page(req, { code, state, error }){
  const nl = /^nl/i.test(req.headers.get('accept-language') || ''), android = /Android/i.test(req.headers.get('user-agent') || '');
  const host = new URL(req.url).host;
  const nice = code ? code.slice(0, 4) + '-' + code.slice(4) : '', nonce = rand(16);
  const body = code
    ? `<p>${L(nl, 'Je bent aangemeld bij Google.', 'You are signed in with Google.')}</p>
       <div class="c">${nice}</div>
       <p class="s">${android ? L(nl, 'Gaat Deckhand niet vanzelf verder? Vul daar deze code in. Geef hem aan niemand anders.', 'Does Deckhand not carry on by itself? Enter this code there. Give it to nobody else.')
         : L(nl, 'Gaat Deckhand niet vanzelf verder? Kopieer de code, sluit dit venster en plak hem in Deckhand. Geef hem aan niemand anders.', 'Does Deckhand not carry on by itself? Copy the code, close this window and paste it in Deckhand. Give it to nobody else.')}</p>
       ${android ? `<a class="b" id="b" href="intent://${host}/d/A${code}#Intent;scheme=https;package=app.deckhand.companion;end">${L(nl, 'Terug naar Deckhand', 'Back to Deckhand')}</a>` : `<button type="button" class="b" id="b">${L(nl, 'Kopieer de code', 'Copy the code')}</button>`}
       <script nonce="${nonce}">var done=0,b=document.getElementById('b');
         if(b&&b.tagName==='BUTTON')b.onclick=function(){var ok=function(){b.textContent=${JSON.stringify(L(nl, 'Gekopieerd', 'Copied'))};};try{navigator.clipboard.writeText('${nice}').then(ok,function(){});}catch(e){}};
         try{var c=new BroadcastChannel('dh-acct-${state}');c.onmessage=function(e){if(e.data==='ok'){done=1;if(b)b.remove();document.getElementById('m').textContent=${JSON.stringify(L(nl, 'Klaar. Je kunt dit venster sluiten.', 'Done. You can close this window.'))};window.close();}};c.postMessage('${code}');}catch(e){}
         /* 4.123: the app in this same browser does not answer any more (an iPad dropped it): go on here */
         setTimeout(function(){if(done)return;try{var p=JSON.parse(localStorage.getItem('admiral_app:acctPend')||'null');if(p&&p.v&&Date.now()-p.t<1800000)location.replace('/?ds=A${code}');}catch(e){}},2500);</script><p id="m"></p>`
    : `<p>${error === 'cancel' ? L(nl, 'Inloggen is geannuleerd.', 'Sign-in was cancelled.') : L(nl, 'Inloggen lukte niet, of duurde te lang.', 'Sign-in failed, or took too long.')}</p><p class="s">${L(nl, 'Sluit dit venster en begin opnieuw in Deckhand.', 'Close this window and start again in Deckhand.')}</p>`;
  return new Response(`<!doctype html><html lang="${nl ? 'nl' : 'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deckhand</title>
<style>body{margin:0;min-height:100dvh;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;box-sizing:border-box;padding:24px 18px 48px;background:#0f1b26;color:#e6edf3;font:17px/1.5 system-ui;text-align:center}main{max-width:24rem}.c{font:700 32px/1.2 ui-monospace,monospace;letter-spacing:.08em;margin:18px 0;user-select:all}.s{font-size:14px;opacity:.8}.b{display:block;width:100%;box-sizing:border-box;border:0;font:inherit;margin-top:18px;padding:14px 20px;border-radius:12px;background:#c9a227;color:#0f1b26;font-weight:700;text-decoration:none}@media(min-width:700px){body{justify-content:center}}</style>
<main>${body}</main></html>`, { status: code ? 200 : 400, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` } });
}
async function onGoogle(req, env){
  if(req.method !== 'POST' || !env.DB || !clientId(env)) return page(req, {});
  const f = new URLSearchParams((await req.text()).slice(0, 20000));
  const state = String(f.get('state') || '');
  if(!HEX32.test(state)) return page(req, {});
  await tables(env.DB);
  const tix = await takeTix(env.DB, 's:' + state);
  if(!tix) return page(req, {});
  if(f.get('error')) return page(req, { error: 'cancel' });
  const c = await verifyGoogle(f.get('id_token'), clientId(env), tix.n);
  if(!c) return page(req, {});
  const email = c.email_verified === true ? normalizeEmail(c.email) : null;
  // Google only vouches for a mailbox it runs itself; another address is shown, but claims nothing
  const sure = !!(email && (/@gmail\.com$/.test(email) || c.hd));
  const code = newCode();
  await putTix(env.DB, await codeKey(tix.c, code), { sub: c.sub, email: sure ? email : null, shown: email || '', name: cleanName(c.given_name || c.name) }, CODE_MS);
  return page(req, { code, state });
}

/* ---------- account and profile ---------- */
const byId = (db, id)=>db.prepare('SELECT * FROM acct WHERE id = ?').bind(id).first();
const revOf = async (db, space)=>{ const r = await db.prepare('SELECT rev FROM sync_doc WHERE id = ?').bind(space).first(); return r ? +r.rev || 0 : 0; };
async function userOut(db, a){
  const p = await kvStore(db, 'prof').get('p:' + a.pid, { type: 'json' });
  const w = await db.prepare('SELECT login FROM acct_pw WHERE id = ?').bind(a.id).first();
  return { id: a.id, pid: a.pid, address: a.pid + '@deckhand', email: a.shown || (w && w.login) || '', google: !!a.sub, login: (w && w.login) || '', name: (p && p.name) || '', proven: !!a.email };
}
/* A device that signs in to an account that already has a profile, while it
   had one of its own: its friends and groups move along to the account. */
async function mergeProfile(db, from, to){
  const st = kvStore(db, 'prof'), get = (k)=>st.get(k, { type: 'json' });
  const old = await get('p:' + from); if(!old) return;
  const me = (await get('p:' + to)) || { name: '', t: Date.now(), decks: [], friends: [] };
  me.friends = me.friends || []; me.groups = me.groups || [];
  const swap = (a)=>[...new Set((a || []).map(x=>x === from ? to : x))];
  for(const f of old.friends || []){
    if(f === to) continue;
    const p = await get('p:' + f); if(!p || !(p.friends || []).includes(from)) continue;
    p.friends = swap(p.friends); await st.setJSON('p:' + f, p);
    if(!me.friends.includes(f)) me.friends.push(f);
  }
  for(const gid of old.groups || []){
    const g = await get('g:' + gid); if(!g || !(g.members || []).includes(from)) continue;
    g.members = swap(g.members); if(g.by === from) g.by = to; await st.setJSON('g:' + gid, g);
    if(!me.groups.includes(gid)) me.groups.push(gid);
  }
  me.friends = me.friends.filter(x=>x !== from && x !== to);
  if(!me.name) me.name = old.name || '';
  await st.setJSON('p:' + to, me);
  const ms = kvStore(db, 'maker'), mk = await ms.get('p:' + from);
  if(mk) await ms.set('p:' + to, mk);
  await agendaMove(db, from, to).catch(()=>{});   // 4.141
  await wipeProfile(db, from);
}
async function wipeProfile(db, pid){
  await fedForget(db, pid);   // 4.80: friends on the other server hear it too
  await wipeSocial(db, pid);   // 4.78: handle, requests, public decks
  await agendaForget(db, pid).catch(()=>{});   // 4.141: the play calendar
  const st = kvStore(db, 'prof'), p = (await st.get('p:' + pid, { type: 'json' })) || {};
  for(const f of p.friends || []){
    const o = await st.get('p:' + f, { type: 'json' });
    if(o && (o.friends || []).includes(pid)){ o.friends = o.friends.filter(x=>x !== pid); await st.setJSON('p:' + f, o); }
  }
  for(const gid of p.groups || []){
    const g = await st.get('g:' + gid, { type: 'json' }); if(!g) continue;
    g.members = (g.members || []).filter(x=>x !== pid);
    if(!g.members.length){ await farDropAll(st, g); await st.delete('g:' + gid); if(g.code) await st.delete('gi:' + g.code); continue; }
    if(g.by === pid) g.by = g.members[0];
    await st.setJSON('g:' + gid, g);
  }
  const ws = kvStore(db, 'wants'), wid = await ws.get('wo:' + pid);
  if(wid){ await ws.delete('w:' + wid); await ws.delete('wo:' + pid); }
  await kvStore(db, 'maker').delete('p:' + pid);
  // pid is 16 hex characters: nothing in it can act as a LIKE wildcard
  await db.batch(['pd', 'ps', 'pb', 'pgm'].map(x=>db.prepare("DELETE FROM kv WHERE ns = 'prof' AND k LIKE ?").bind(x + ':' + pid + ':%'))
    .concat([db.prepare("DELETE FROM kv WHERE ns = 'prof' AND k IN (?, ?, ?, ?)").bind('p:' + pid, 'pn:' + pid, 'pgn:' + pid, 'pgl:' + pid)]));   // 4.127: and the games
}

async function login(req, env, body, json, underLimit){
  const db = env.DB;
  const ip = await sha(req.headers.get('cf-connecting-ip') || '');
  if(!(await underLimit(db, 'al|' + ip, 100))) return json({ ok: false, error: 'limit' }, 429);
  const verifier = String(body.verifier || ''), code = cleanCode(body.code);
  if(!HEX64.test(verifier) || code.length !== 8) return json({ ok: false, error: 'code' }, 400);
  const k = await codeKey(await sha(verifier), code);
  const c = await takeTix(db, k);
  if(!c) return json({ ok: false, error: 'code' }, 401);
  // what this device was until now
  const ad = body.adopt && typeof body.adopt === 'object' ? body.adopt : {};
  let oldPid = '';
  if(HEX32.test(String(ad.prof || ''))){ const w = await whoIs(db, ad.prof); if(!w.dead && !w.acct) oldPid = w.pid; }
  if(oldPid && await db.prepare('SELECT 1 AS n FROM acct WHERE pid = ?').bind(oldPid).first()) oldPid = '';
  const oldSpace = ad.sync ? idOf(ad.sync) : null;
  const spaceFree = async ()=>!!(oldSpace && await revOf(db, oldSpace) && !(await db.prepare('SELECT 1 AS n FROM acct WHERE space = ?').bind(oldSpace).first()));

  const find = async ()=>(c.id && await byId(db, c.id))   // 4.78: the password was right for this account
    || (c.sub && await db.prepare('SELECT * FROM acct WHERE sub = ?').bind(c.sub).first())
    || (c.email && await db.prepare('SELECT * FROM acct WHERE email = ?').bind(c.email).first())
    || (c.mail && c.email && await byLogin(db, c.email)) || null;   // 4.177: the mailbox proves it
  let a = await find(), created = false, fresh = false;
  if(a && c.sub && a.sub && a.sub !== c.sub) return json({ ok: false, error: 'taken' }, 409);   // this address belongs to another Google account's Deckhand account
  if(!a){
    if(body.only){ await putTix(db, k, c, CODE_MS); return json({ ok: false, error: 'noaccount' }, 404); }
    if(!(await placeFor(db, body.device))) return json({ ok: false, error: 'full' }, 409);   // 4.81
    if(!(await underLimit(db, 'ac|all', 500))) return json({ ok: false, error: 'limit' }, 429);
    const id = crypto.randomUUID();
    try{
      const ins = [db.prepare('INSERT INTO acct (id, sub, email, shown, pid, space, t) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(id, c.sub || null, c.email || null, c.shown || c.email || '', oldPid || rand(8), (await spaceFree()) ? oldSpace : rand(32), Date.now())];
      if(c.pw) ins.push(db.prepare('INSERT INTO acct_pw (login, id, salt, hash, t) VALUES (?, ?, ?, ?, ?)').bind(c.pw.login, id, c.pw.salt, c.pw.hash, Date.now()));
      await db.batch(ins);   // both or neither
      if(c.pw) c.id = id;
      created = true;
    }catch(e){ console.log('acct insert', String(e)); }
    a = await find();
    if(!a && c.pw) return json({ ok: false, error: 'exists' }, 409);
    if(!a) return json({ ok: false, error: 'server' }, 500);
  } else {
    if(c.mail && c.email){
      if(!a.email){
        // 4.177: nobody had proven this address until now. The owner of the mailbox takes the account:
        // the password someone once chose stops working, and every device is signed out.
        await db.batch([
          db.prepare('UPDATE acct SET email = ? WHERE id = ? AND email IS NULL').bind(c.email, a.id),
          db.prepare('DELETE FROM acct_pw WHERE id = ?').bind(a.id),
          db.prepare('UPDATE acct_key SET dead = 1 WHERE id = ?').bind(a.id)
        ]);
        a = await byId(db, a.id);
      }
      fresh = true;
    }
    if(c.sub && !a.sub){ await db.prepare('UPDATE acct SET sub = ? WHERE id = ? AND sub IS NULL').bind(c.sub, a.id).run(); a = await byId(db, a.id); }
    if(oldPid) await mergeProfile(db, oldPid, a.pid);
    if(!(await revOf(db, a.space)) && await spaceFree()){ await db.prepare('UPDATE acct SET space = ? WHERE id = ?').bind(oldSpace, a.id).run(); a = await byId(db, a.id); }
  }
  const st = kvStore(db, 'prof');
  const p = (await st.get('p:' + a.pid, { type: 'json' })) || { name: '', t: Date.now(), decks: [], friends: [] };
  if(!p.name){ p.name = cleanName(body.name) || c.name || ''; await st.setJSON('p:' + a.pid, p); }
  const key = rand(16);
  await db.prepare('INSERT INTO acct_key (h, id, seen) VALUES (?, ?, ?)').bind(await sha('acct|' + key), a.id, Date.now()).run();
  if(fresh) await putTix(db, await freshKey(key), { id: a.id }, FRESH_MS);   // this device may choose a new password without the old one
  return json({ ok: true, key, created, fresh, user: await userOut(db, a), space: oldSpace && oldSpace === a.space ? 'same' : (await revOf(db, a.space)) ? 'has' : 'empty' });
}

export async function onAccountApi(req, env, path, json, underLimit){
  if(path === CALLBACK) return onGoogle(req, env);
  if(req.method === 'GET') return json({ ok: true, google: !!(env.DB && clientId(env)), mail: !!(env.DB && mailOn(env)), pw: !!env.DB,
    full: !!(env.DB && (await acctRoom(env.DB)).full), old: await oldAppsOut(env) });   // 4.81: a place left? players still on a version with invitations?
  if(req.method !== 'POST') return json({ ok: false }, 405);
  const db = env.DB; if(!db) return json({ ok: false, error: 'store' }, 503);
  const text = await req.text(); if(text.length > 5000) return json({ ok: false, error: 'size' }, 413);
  let body; try{ body = JSON.parse(text) || {}; }catch(e){ return json({ ok: false, error: 'json' }, 400); }
  await tables(db);
  const op = String(body.op || '');
  if(op === 'login') return login(req, env, body, json, underLimit);
  if(op === 'start' || op === 'mail'){
    const challenge = String(body.challenge || '');
    if(!HEX64.test(challenge)) return json({ ok: false, error: 'challenge' }, 400);
    const ip = await sha(req.headers.get('cf-connecting-ip') || '');
    if(!(await underLimit(db, 'as|' + ip, 100)) || !(await underLimit(db, 'as|all', 5000))) return json({ ok: false, error: 'limit' }, 429);
    if(op === 'start'){
      const cid = clientId(env); if(!cid) return json({ ok: false, error: 'off' }, 503);
      const state = rand(16), nonce = rand(16);
      await putTix(db, 's:' + state, { c: challenge, n: nonce }, START_MS);
      return json({ ok: true, state, url: 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: cid, redirect_uri: siteOf(env, req) + CALLBACK,
        response_type: 'id_token', response_mode: 'form_post', scope: 'openid email profile', prompt: 'select_account', state, nonce }) });
    }
    if(!mailOn(env)) return json({ ok: false, error: 'off' }, 503);
    const email = normalizeEmail(body.email); if(!email) return json({ ok: false, error: 'email' }, 400);
    if(!(await underLimit(db, 'am|' + ip, 10)) || !(await underLimit(db, 'am|' + await sha(email), 5)) || !(await underLimit(db, 'am|all', 80))) return json({ ok: false, error: 'limit' }, 429);
    const code = newCode();
    await putTix(db, await codeKey(challenge, code), { sub: null, email, shown: email, name: '', mail: 1 }, CODE_MS);
    const ok = await mailCode(env, email, code, body.lang === 'nl', body.why === 'reset' ? 'reset' : '');
    return ok ? json({ ok: true }) : json({ ok: false, error: 'mail' }, 502);
  }
  if(op === 'pw'){
    const challenge = String(body.challenge || ''), email = normalizeEmail(body.email), pass = String(body.pass || '');
    if(!HEX64.test(challenge)) return json({ ok: false, error: 'challenge' }, 400);
    if(!email) return json({ ok: false, error: 'email' }, 400);
    if(!HEX64.test(pass)) return json({ ok: false, error: 'pass' }, 400);
    const ip = await sha(req.headers.get('cf-connecting-ip') || ''), who = await sha(email);
    if(!(await underLimit(db, 'aw|' + ip, 60)) || !(await underLimit(db, 'aw|' + who + '|' + ip, 20)) || !(await underLimit(db, 'aw|' + who, 200))) return json({ ok: false, error: 'limit' }, 429);
    const row = await db.prepare('SELECT * FROM acct_pw WHERE login = ?').bind(email).first();
    let tix;
    if(body.make){
      if(row || await db.prepare('SELECT 1 AS n FROM acct WHERE email = ?').bind(email).first()) return json({ ok: false, error: 'exists' }, 409);
      if(!(await placeFor(db, body.device))) return json({ ok: false, error: 'full' }, 409);   // 4.81
      if(!(await underLimit(db, 'an|' + ip, 10))) return json({ ok: false, error: 'limit' }, 429);
      const salt = rand(16);
      tix = { pw: { login: email, salt, hash: await pwHash(salt, pass) }, shown: email, name: cleanName(body.name) };
      // 4.177: with mail switched on, the address is proven before the account exists: the code goes by mail.
      // Apps before 4.177 cannot ask for a mailed code: for them the rule starts once that version is released to everyone.
      if(mailOn(env) && (body.confirm || await allHave(env, 4, 177))){
        if(!(await underLimit(db, 'am|' + ip, 10)) || !(await underLimit(db, 'am|' + who, 5)) || !(await underLimit(db, 'am|all', 80))) return json({ ok: false, error: 'limit' }, 429);
        tix.email = email; tix.mail = 1;
        const code = newCode();
        await putTix(db, await codeKey(challenge, code), tix, CODE_MS);
        return (await mailCode(env, email, code, body.lang === 'nl', 'new')) ? json({ ok: true, mailed: true }) : json({ ok: false, error: 'mail' }, 502);
      }
    } else {
      const good = same(await pwHash(row ? row.salt : '0', pass), row ? row.hash : '');
      if(!row || !good) return json({ ok: false, error: 'credentials' }, 401);
      tix = { id: row.id, name: '' };
    }
    const code = newCode();   // from here on the same road as Google: a one-time code for this device only
    await putTix(db, await codeKey(challenge, code), tix, CODE_MS);
    return json({ ok: true, code });
  }
  // everything below: a signed-in device
  const key = String(body.key || '');
  const w = HEX32.test(key) ? await whoIs(db, key) : { dead: true };
  if(op === 'logout'){ await db.prepare('UPDATE acct_key SET dead = 1 WHERE h = ?').bind(await sha('acct|' + key)).run(); return json({ ok: true }); }
  if(w.dead || !w.acct) return json({ ok: false, error: 'signin' }, 401);
  if(op === 'setpw'){
    const pass = String(body.pass || ''), had = await db.prepare('SELECT login FROM acct_pw WHERE id = ?').bind(w.acct.id).first();
    // the address of the account itself: what Google vouched for, else the one already in use
    const a = await byId(db, w.acct.id), email = had ? had.login : (a.email || normalizeEmail(a.shown));
    if(!email) return json({ ok: false, error: 'email' }, 400);
    if(normalizeEmail(body.email) !== email) return json({ ok: false, error: 'email', email }, 400);   // the app salted with another address
    if(!HEX64.test(pass)) return json({ ok: false, error: 'pass' }, 400);
    if(!(await underLimit(db, 'aq|' + w.acct.id, 20))) return json({ ok: false, error: 'limit' }, 429);
    // 4.173: changing a password asks for the current one, so a device left unlocked cannot take the account.
    // An account that also signs in with Google may leave it out (a forgotten password must stay fixable).
    // Apps before 4.173 cannot send it: for them the rule starts once that version is released to everyone.
    const viaMail = await takeTix(db, await freshKey(key));   // 4.177: this device proved the mailbox a moment ago (works once)
    if(had && !a.sub && !(viaMail && viaMail.id === a.id)){
      const old = String(body.old || '');
      if(old || await allHave(env, 4, 173)){
        const row = await db.prepare('SELECT salt, hash FROM acct_pw WHERE id = ?').bind(a.id).first();
        if(!HEX64.test(old) || !row || !same(await pwHash(row.salt, old), row.hash)) return json({ ok: false, error: 'old' }, 403);
      }
    }
    const other = await db.prepare('SELECT id FROM acct_pw WHERE login = ?').bind(email).first();
    if(other && other.id !== a.id) return json({ ok: false, error: 'exists' }, 409);
    const salt = rand(16);
    await db.batch([
      db.prepare('INSERT INTO acct_pw (login, id, salt, hash, t) VALUES (?, ?, ?, ?, ?) ON CONFLICT (login) DO UPDATE SET salt = excluded.salt, hash = excluded.hash, t = excluded.t WHERE acct_pw.id = excluded.id').bind(email, a.id, salt, await pwHash(salt, pass), Date.now()),
      // whoever got in with the old password is out; this device stays
      ...(had ? [db.prepare('UPDATE acct_key SET dead = 1 WHERE id = ? AND h <> ?').bind(a.id, await sha('acct|' + key))] : [])
    ]);
    // 4.177: the owner hears that the password changed
    if(had && mailOn(env)){
      const nl = body.lang === 'nl';
      await sendMail(env, { to: email, from: env.ACCOUNT_MAIL_FROM, subject: MAIL_L(nl, 'Je Deckhand-wachtwoord is gewijzigd', 'Your Deckhand password was changed'),
        text: MAIL_L(nl, 'Het wachtwoord van je Deckhand-account is zojuist gewijzigd. Alle andere toestellen zijn uitgelogd.\n\nWas jij dit niet? Open Deckhand, kies bij inloggen Wachtwoord vergeten? en kies een nieuw wachtwoord.',
          'The password of your Deckhand account was just changed. All other devices are signed out.\n\nWas this not you? Open Deckhand, choose Forgot password? when signing in and choose a new password.') });
    }
    return json({ ok: true, user: await userOut(db, a) });
  }
  if(op === 'link'){
    const verifier = String(body.verifier || ''), code = cleanCode(body.code);
    const c = HEX64.test(verifier) && code.length === 8 ? await takeTix(db, await codeKey(await sha(verifier), code)) : null;
    if(!c || !c.sub) return json({ ok: false, error: 'code' }, 401);
    const a = await byId(db, w.acct.id);
    if(a.sub && a.sub !== c.sub) return json({ ok: false, error: 'linked' }, 409);
    const own = await db.prepare('SELECT id FROM acct WHERE sub = ? OR (email IS NOT NULL AND email = ?)').bind(c.sub, c.email || '').all();
    if((own.results || []).some(x=>x.id !== a.id)) return json({ ok: false, error: 'taken' }, 409);
    await db.prepare('UPDATE acct SET sub = ?, email = COALESCE(email, ?) WHERE id = ?').bind(c.sub, c.email || null, a.id).run();
    return json({ ok: true, user: await userOut(db, await byId(db, a.id)) });
  }
  if(op === 'me') return json({ ok: true, user: await userOut(db, w.acct) });
  if(op === 'delete'){
    if(body.confirm !== 'DELETE') return json({ ok: false, error: 'confirm' }, 400);
    await wipeProfile(db, w.pid);
    await db.batch([
      db.prepare('DELETE FROM sync_key WHERE id = ?').bind(w.acct.space),
      db.prepare('DELETE FROM sync_doc WHERE id = ?').bind(w.acct.space),
      db.prepare('UPDATE acct_key SET dead = 1 WHERE id = ?').bind(w.acct.id),
      db.prepare('DELETE FROM acct_pw WHERE id = ?').bind(w.acct.id),
      db.prepare('DELETE FROM acct WHERE id = ?').bind(w.acct.id)
    ]);
    return json({ ok: true });
  }
  return json({ ok: false, error: 'op' }, 400);
}
