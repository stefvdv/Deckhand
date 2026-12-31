/* Deckhand 4.138: notices on an iPhone, an iPad and in a browser, as good as
   in the Android app. Apple lets a site on the home screen receive them from
   iOS / iPadOS 16.4. Such a device cannot look for news by itself, so this
   server does that work: friends, a new version, spoilers, new sets, bans,
   price limits and the clock of a draft.
   A notice is encrypted for that one device (RFC 8291): Apple, Google or
   Mozilla pass it on and cannot read it. The key pair of this server (VAPID)
   makes itself on first use and stays in the database.
   There is no timer here: any call to /api/ may start a round (webKick), at
   most once a minute. A cron trigger would call scheduled(), which does the same.
     POST /api/push { op: 'wkey' }                                   -> { key }
                    { op: 'web', sub, key?, tz, nl, upd, spe, v, w, hi } -> {}
                    { op: 'webseen', ep, sp } / { op: 'webdel', ep } -> {} */
import { playDay } from './agenda.js';   // 4.141
import { kvStore, ensureTables } from './store.js';
import { liveVersions, versionNotes } from './release.js';

const enc = new TextEncoder(), DAY = 864e5, KEEP = 120 * DAY, MAX_DEV = 8, MAX_ALL = 5000, ROUND = 10, MAX_WATCH = 150;
const HOSTS = /^(web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
const UA = { 'user-agent': 'Deckhand/4 (+https://deckhand.stefvandervelden.workers.dev)', accept: 'application/json' };
const b64u = (b)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const un64 = (s)=>Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), c=>c.charCodeAt(0));
const cat = (...a)=>{ const n = new Uint8Array(a.reduce((s, x)=>s + x.length, 0)); let i = 0; for(const x of a){ n.set(x, i); i += x.length; } return n; };

/* ---------- tables ---------- */
let ready = null;
function tables(db){
  if(!ready) ready = ensureTables(db).then(()=>db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS web_dev (id TEXT PRIMARY KEY, ep TEXT NOT NULL, p TEXT NOT NULL, a TEXT NOT NULL, pid TEXT NOT NULL DEFAULT '', tz TEXT, nl INTEGER NOT NULL DEFAULT 0, upd INTEGER NOT NULL DEFAULT 1, spe INTEGER NOT NULL DEFAULT 0, v TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL DEFAULT 0, dn INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0, nw INTEGER NOT NULL DEFAULT 0, sp INTEGER NOT NULL DEFAULT 0, w TEXT NOT NULL DEFAULT '', told TEXT NOT NULL DEFAULT '', pday TEXT NOT NULL DEFAULT '', t INTEGER NOT NULL)"),
    db.prepare('CREATE INDEX IF NOT EXISTS web_dev_pid ON web_dev (pid)'),
    db.prepare('CREATE TABLE IF NOT EXISTS web_news (seq INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT NOT NULL, id TEXT NOT NULL UNIQUE, d TEXT NOT NULL, t INTEGER NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS web_clk (id TEXT NOT NULL, pid TEXT NOT NULL, at INTEGER NOT NULL, m INTEGER NOT NULL, key TEXT NOT NULL, PRIMARY KEY (id, pid, m))'),
    db.prepare('CREATE TABLE IF NOT EXISTS push_told (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
  ])).catch(e=>{ ready = null; throw e; });
  return ready;
}
const told = async (db, k)=>((await db.prepare('SELECT v FROM push_told WHERE k = ?').bind(k).first()) || {}).v || '';
const tell = (db, k, v)=>db.prepare('INSERT INTO push_told (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').bind(k, String(v)).run();
/* true for one caller per period, whichever instance asks first */
async function claim(db, k, every){
  const now = Date.now(), r = await db.prepare('INSERT INTO push_told (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v WHERE CAST(push_told.v AS INTEGER) <= ?').bind('w:' + k, String(now), now - every).run();
  return !!(r.meta && r.meta.changes);
}

/* ---------- VAPID and the encryption ---------- */
let _vap = null; const _jwt = new Map();
async function vapid(db){
  if(_vap) return _vap;
  await tables(db);
  let v = await told(db, 'vapid');
  if(!v){
    const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    await db.prepare('INSERT INTO push_told (k, v) VALUES (?, ?) ON CONFLICT (k) DO NOTHING').bind('vapid', JSON.stringify(await crypto.subtle.exportKey('jwk', kp.privateKey))).run();
    v = await told(db, 'vapid');   // the one that was first
  }
  const j = JSON.parse(v), pub = b64u(cat(new Uint8Array([4]), un64(j.x), un64(j.y)));
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: j.x, y: j.y, d: j.d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  return (_vap = { pub, key });
}
async function jwtFor(env, origin){
  const h = _jwt.get(origin); if(h && h.until > Date.now()) return h.v;
  const v = await vapid(env.DB), exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const head = b64u(enc.encode('{"typ":"JWT","alg":"ES256"}')) + '.' + b64u(enc.encode(JSON.stringify({ aud: origin, exp, sub: env.URL || 'https://deckhand.stefvandervelden.workers.dev' })));
  const t = head + '.' + b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, v.key, enc.encode(head)));
  const auth = `vapid t=${t}, k=${v.pub}`;
  _jwt.set(origin, { v: auth, until: Date.now() + 10 * 36e5 }); return auth;
}
async function hkdf(salt, ikm, info, len){
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}
export async function sealFor(p256dh, auth, text){
  const ua = un64(p256dh), me = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const as = new Uint8Array(await crypto.subtle.exportKey('raw', me.publicKey)), salt = crypto.getRandomValues(new Uint8Array(16));
  const peer = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: peer }, me.privateKey, 256));
  const ikm = await hkdf(un64(auth), shared, cat(enc.encode('WebPush: info\0'), ua, as), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, 65]), as, body);   // record size 4096
}
const cutTo = (s, n)=>{ s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '\u2026' : s; };
/* '' when it went; a device that is gone is forgotten */
async function sendWeb(env, d, m, ttl){
  try{
    const u = new URL(d.ep), msg = JSON.stringify({ title: cutTo(m.title, 120), body: cutTo(m.body, 600), url: m.url, tag: m.tag || '', ...(m.image ? { image: m.image } : {}), ...(m.count ? { count: m.count } : {}) });
    const r = await fetch(d.ep, { method: 'POST', headers: { authorization: await jwtFor(env, u.origin), 'content-type': 'application/octet-stream', 'content-encoding': 'aes128gcm', ttl: String(ttl || 86400), urgency: 'high' }, body: await sealFor(d.p, d.a, msg), signal: AbortSignal.timeout(8000) });
    await r.body?.cancel();
    if(r.ok) return '';
    if(r.status === 404 || r.status === 410){ await env.DB.prepare('DELETE FROM web_dev WHERE id = ?').bind(d.id).run(); return 'gone'; }
    return String(r.status);
  }catch(e){ return 'net'; }
}

/* ---------- the clock on the wall over there ---------- */
function hourOf(tz, t = Date.now()){ try{ return +new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Europe/Amsterdam', hour: '2-digit', hourCycle: 'h23' }).format(t); }catch(e){ return 12; } }
const night = (d)=>{ const h = hourOf(d.tz); return h < 8 || h >= 22; };        // friends
const daytime = (d)=>{ const h = hourOf(d.tz); return h >= 9 && h < 21; };       // the rest

/* ---------- friends: the same words as the Android app ---------- */
const CATS = { new: ['\ud83c\udd95 Nieuw deck', '\ud83c\udd95 New deck'], upd: ['\u270f\ufe0f Deck aangepast', '\u270f\ufe0f Deck changed'], like: ['\ud83d\udc4d Like', '\ud83d\udc4d Like'], clk: ['\ud83d\udc4d Like', '\ud83d\udc4d Like'], cmt: ['\ud83d\udcac Reactie', '\ud83d\udcac Comment'], re: ['\ud83d\udcac Antwoord', '\ud83d\udcac Reply'],
  friend: ['\ud83d\udd17 Nieuwe vriend', '\ud83d\udd17 New friend'], freq: ['\ud83d\udd17 Vriendschapsverzoek', '\ud83d\udd17 Friend request'], gjoin: ['\ud83d\udc65 Speelgroep', '\ud83d\udc65 Playgroup'], ginv: ['\ud83d\udc65 Speelgroep', '\ud83d\udc65 Playgroup'], lend: ['\ud83d\udce6 Lening', '\ud83d\udce6 Loan'], trade: ['\ud83d\udd01 Ruilvoorstel', '\ud83d\udd01 Trade'],
  sug: ['\ud83d\udcdd Voorstel', '\ud83d\udcdd Suggestion'], sgn: ['\ud83d\udcdd Voorstel', '\ud83d\udcdd Suggestion'], chal: ['\u2694\ufe0f Uitdaging', '\u2694\ufe0f Challenge'], want: ['\u2b50 Wants', '\u2b50 Wants'], game: ['\ud83c\udfb2 Potje', '\ud83c\udfb2 Game'], draft: ['\ud83c\udccf Draft', '\ud83c\udccf Draft'], bnew: ['\ud83d\udcc1 Map', '\ud83d\udcc1 Binder'],
  play: ['\ud83d\udcc5 Speelafspraak', '\ud83d\udcc5 Game night'], playans: ['\ud83d\udcc5 Speelafspraak', '\ud83d\udcc5 Game night'], playoff: ['\ud83d\udcc5 Speelafspraak', '\ud83d\udcc5 Game night'],   // 4.141
  playmsg: ['\ud83d\udcac Speelavond', '\ud83d\udcac Game night'], playend: ['\ud83d\udcac Speelavond', '\ud83d\udcac Game night'] };   // 4.143: the chat of a game night
export function socialText(e, nl){
  const T = (a, b)=>nl ? a : b, k = e.k || '', who = String(e.name || '').trim() || T('Een vriend', 'A friend'), dn = String(e.dn || '').trim(), x = String(e.x || '').trim(), g = String(e.g || '').trim(), w = String(e.w || '').trim();
  const c = CATS[k === 'xans' ? e.kk : k], head = (c ? c[nl ? 0 : 1] : 'Deckhand') + ' \u00b7 ', q = '\u201c' + x + '\u201d', deck = dn || T('een deck', 'a deck');
  switch(k){
    case 'new': return [head + who, deck + (x ? ' \u00b7 ' + x : '')];
    case 'upd': return [head + who, T(`${who} paste ${deck} aan`, `${who} changed ${deck}`)];
    case 'like': return [head + deck, T(`${who} vindt je deck leuk`, `${who} liked your deck`)];
    case 'clk': return [head + who, T(`${who} vindt je reactie leuk`, `${who} liked your comment`)];
    case 'cmt': return [head + deck, x ? `${who}: ${q}` : T(`${who} reageerde op je deck`, `${who} commented on your deck`)];
    case 're': return [head + deck, x ? `${who}: ${q}` : T(`${who} antwoordt je`, `${who} replied to you`)];
    case 'friend': return [head + who, T(`${who} is nu je vriend`, `${who} is now your friend`)];
    case 'freq': return [head + who, T(`${who} wil vrienden worden`, `${who} wants to be friends`)];
    case 'gjoin': return [head + (e.gn || who), T(`${who} doet nu mee`, `${who} joined`)];
    case 'ginv': return [head + who, T(`${who} nodigt je uit voor ${e.gn || x || 'een speelgroep'}`, `${who} invites you to ${e.gn || x || 'a playgroup'}`)];
    case 'draft': return [head + who, T(`${who} nodigt je uit voor een draft`, `${who} invites you to a draft`)];
    case 'play': return [head + who, T(`${who} nodigt je uit om te spelen op ${playDay(e.d, 1)}, ${e.f || ''}`, `${who} invites you to play on ${playDay(e.d, 0)}, ${e.f || ''}`) + (e.host ? T(` \u00b7 bij ${who}`, ` \u00b7 at ${who}\u2019s`) : '')];   // 4.141
    case 'playans': { const m = String(e.m || '').trim(); return [head + who, (e.st === 'ok' ? T(`${who} doet mee op ${playDay(e.d, 1)}`, `${who} joins on ${playDay(e.d, 0)}`) : T(`${who} kan niet op ${playDay(e.d, 1)}`, `${who} cannot make it on ${playDay(e.d, 0)}`)) + (e.host ? T(' en kan hosten', ' and can host') : '') + (m ? ': ' + m : '')]; }
    case 'playmsg': return [head + (e.cn || playDay(e.d, nl)), `${who}: ${x}`];   // 4.143
    case 'playend': return [head + (e.cn || playDay(e.d, nl)), T('De chat sluit en wordt over een paar dagen gewist. Tik om hem te bewaren.', 'The chat is closing and is erased in a few days. Tap to keep a copy.')];
    case 'playoff': return [head + who, T(`${who} zegt de afspraak van ${playDay(e.d, 1)} af`, `${who} called off the game of ${playDay(e.d, 0)}`)];
    case 'bnew': return [head + who, T(`${who} deelt een map met je: ${dn || 'Map'}`, `${who} shares a binder with you: ${dn || 'Binder'}`)];
    case 'lend': return [head + who, T(`${who} leent je: ${x}`, `${who} lends you: ${x}`)];
    case 'trade': return [head + who, g || w ? T('Je krijgt: ', 'You get: ') + (g || '\u2013') + '\n' + T('Je geeft: ', 'You give: ') + (w || '\u2013') : T(`${who} stelt een ruil voor: ${x}`, `${who} proposes a trade: ${x}`)];
    case 'sug': case 'sgn': return [head + (dn || who), T(`${who} stelt voor: ${x}`, `${who} suggests: ${x}`)];
    case 'chal': return [head + who, T(`${who} daagt je uit: ${x}`, `${who} challenges you: ${x}`)];
    case 'want': return [head + who, T(`${who} heeft kaarten van je Wants: ${x}`, `${who} has cards from your Wants: ${x}`)];
    case 'game': return [head + who, T(`${who} logde een potje met je`, `${who} logged a game with you`) + (x ? T(' \u00b7 winnaar: ', ' \u00b7 winner: ') + x : '')];
    case 'xans': {
      const kn = { lend: T('lening', 'loan'), trade: T('ruilvoorstel', 'trade'), sug: T('voorstel', 'suggestion'), chal: T('uitdaging', 'challenge') }[e.kk] || T('voorstel', 'request'), de = /^(trade|sug)$/.test(e.kk) ? 'het ' : 'de ', xs = x ? ': ' + x : '';
      if(e.kk === 'chal' && e.st === 'done') return [head + T('beslist', 'decided'), T(`${x} wint de uitdaging`, `${x} wins the challenge`)];
      const t = e.st === 'ok' ? T(`${who} accepteerde je ${kn}`, `${who} accepted your ${kn}`) : e.st === 'no' ? T(`${who} wees je ${kn} af`, `${who} declined your ${kn}`) : e.st === 'back' ? T(`${who} heeft de lening als terug gemarkeerd`, `${who} marked the loan as returned`)
        : e.st === 'gone' ? T(`${who} maakte ${de}${kn} ongedaan`, `${who} undid the ${kn}`) : e.st === 'done' ? T(`${who} rondde ${de}${kn} af`, `${who} completed the ${kn}`) : T(`${who} reageerde op je ${kn}`, `${who} answered your ${kn}`);
      return [head + who, t + xs];
    }
  }
  return [who, x || dn || 'Deckhand'];
}
/* a tap opens the same place as a tap in the app's own list */
export function socialPath(e, me){
  const id = (v)=>String(v || '').replace(/[^A-Za-z0-9_-]/g, ''), k = id(e.k), owner = id(e.owner), deck = id(e.deck), from = id(e.from);
  let who = k === 'like' || k === 'cmt' ? 'me' : k === 're' || k === 'sgn' ? owner : from; if(who && who === me) who = 'me';
  const q = ['social=' + k];
  if(deck) q.push('sd=' + deck, 'sp=' + (who === 'me' ? 'me' : who.replace(/[^0-9a-f]/g, '')));
  if(owner) q.push('so=' + owner); if(from) q.push('sf=' + from);
  if(id(e.gid)) q.push('sg=' + id(e.gid)); if(id(e.xid)) q.push('sx=' + id(e.xid)); if(id(e.kk)) q.push('sk=' + id(e.kk)); if(+e.ed === 1) q.push('se=1');
  return './?' + q.join('&');
}
/* what is new for this device since the last notice; now: also at night, for a draft */
async function socialTo(env, d, now){
  const db = env.DB, box = await kvStore(db, 'prof').get('pn:' + d.pid, { type: 'json' }); if(!box) return 0;
  const rs = box.rs || { s: 0, r: [] };   // 4.165: read on another device already: no notice
  const all = (box.ev || []).filter(e=>e && e.n > d.n && e.k !== 'msg' && !(e.k === 'draft' && e.n <= d.dn) && !(e.n <= (+rs.s || 0) || (rs.r || []).includes(e.n))), dark = night(d);
  const ev = dark ? (now ? all.filter(e=>e.k === 'draft') : []) : all;
  if(dark && !ev.length) return 0;   // stays due until the morning
  // at night an invitation for a draft goes out by itself; the rest keeps waiting
  const seq = box.seq || 0, w = dark ? await db.prepare('UPDATE web_dev SET dn = ?, due = ? WHERE id = ? AND dn = ?').bind(seq, all.length > ev.length ? 1 : 0, d.id, d.dn).run()
    : await db.prepare('UPDATE web_dev SET n = ?, dn = ?, due = 0 WHERE id = ? AND n = ?').bind(seq, seq, d.id, d.n).run();
  if(!ev.length || !(w.meta && w.meta.changes)) return 0;   // another round was first
  const show = ev.slice(-5), rest = ev.length - show.length, nl = !!d.nl;
  if(rest) await sendWeb(env, d, { title: nl ? `\ud83d\udc65 ${rest} eerdere meldingen van vrienden` : `\ud83d\udc65 ${rest} earlier notices from friends`, body: nl ? 'Tik om ze te lezen.' : 'Tap to read them.', url: './?social=news', tag: 'soc-rest' });
  for(const e of show){ const t = socialText(e, nl); if(await sendWeb(env, d, { title: t[0], body: t[1], url: socialPath(e, d.pid), tag: 'soc-' + e.n, count: ev.length }, 7200 * 12) === 'gone') break; }
  return show.length + (rest ? 1 : 0);
}
/* called with the queue of push.js, after the answer went out */
export async function webFlush(env, jobs){
  const soc = new Map(jobs.filter(x=>x.k === 'soc').map(x=>[x.pid, x.now])); if(!soc.size) return;
  await tables(env.DB);
  // all of them are due; the first ones go at once, the rest in the next round
  const r = await env.DB.prepare('UPDATE web_dev SET due = 1 WHERE pid IN (SELECT value FROM json_each(?)) RETURNING *').bind(JSON.stringify([...soc.keys()])).all(); let n = 0;
  for(const d of r.results || []) if(n < ROUND && (!night(d) || soc.get(d.pid))) n += await socialTo(env, d, soc.get(d.pid)) ? 1 : 0;
}
export async function webForget(db, pid){ await tables(db); await db.batch([db.prepare('DELETE FROM web_dev WHERE pid = ?').bind(pid), db.prepare('DELETE FROM web_clk WHERE pid = ?').bind(pid)]); }
export async function webTest(env, pid){
  await tables(env.DB); const l = (await env.DB.prepare('SELECT * FROM web_dev WHERE pid = ?').bind(pid).all()).results || []; let sent = 0, why = '';
  for(const d of l){ const r = await sendWeb(env, d, { title: 'Deckhand', body: d.nl ? 'Je testmelding. Meldingen werken.' : 'Your test notice. Notices work.', url: './', tag: 'test' }, 300); if(r) why = r; else sent++; }
  return { devices: l.length, sent, why };
}

/* ---------- the clock of a draft ---------- */
/* pids: everyone at the table who said yes; ends in this server's time, 0 = no clock */
export async function webClock(db, id, key, ends, pids, only){
  await tables(db);
  const l = only ? [db.prepare('DELETE FROM web_clk WHERE id = ? AND pid = ?').bind(id, only)] : [db.prepare('DELETE FROM web_clk WHERE id = ?').bind(id)], now = Date.now(), who = JSON.stringify(pids.slice(0, 40));
  if(ends > now) for(const m of [5, 1, 0]){
    const at = Math.round(ends - m * 60000); if(at < now + 20000) continue;
    l.push(db.prepare('INSERT OR REPLACE INTO web_clk (id, pid, at, m, key) SELECT DISTINCT ?, pid, ?, ?, ? FROM web_dev WHERE pid IN (SELECT value FROM json_each(?))').bind(id, at, m, key, who));
  }
  await db.batch(l);
}
async function clocks(env){
  const now = Date.now(), r = await env.DB.prepare('DELETE FROM web_clk WHERE at <= ? RETURNING *').bind(now + 1500).all();
  for(const c of r.results || []){
    if(now - c.at > (c.m ? 90000 : 600000)) continue;   // too late to be of use
    const l = (await env.DB.prepare('SELECT * FROM web_dev WHERE pid = ?').bind(c.pid).all()).results || [], round = /^r/.test(c.key);
    for(const d of l){
      const T = (a, b)=>d.nl ? a : b, what = round ? T('Ronde ', 'Round ') + c.key.slice(1) : T('Deckbouwen', 'Deckbuilding');
      await sendWeb(env, d, c.m ? { title: `\u23f1\ufe0f ${what}: ` + T(`nog ${c.m} ${c.m === 1 ? 'minuut' : 'minuten'}`, `${c.m} ${c.m === 1 ? 'minute' : 'minutes'} left`), body: T('Tik om de draft te openen.', 'Tap to open the draft.'), url: './?social=clock', tag: 'clock' }
        : { title: `\u23f0 ${what}: ` + T('tijd!', 'time!'), body: round ? T('Maak deze beurt af, dan nog 5 beurten.', 'Finish this turn, then 5 more.') : T('Decks klaar.', 'Decks down.'), url: './?social=clock', tag: 'clock' }, 300);
    }
  }
}

/* ---------- a new version ---------- */
const newer = (a, b)=>{ const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for(let i = 0; i < 2; i++){ const d = (x[i] || 0) - (y[i] || 0); if(d) return d; } return 0; };
async function versions(env){
  const v = await liveVersions(env); if(!v.all.v && !v.maker.v) return 0;
  const r = await env.DB.prepare(`SELECT * FROM (SELECT d.*, EXISTS (SELECT 1 FROM kv WHERE ns = 'maker' AND k = 'p:' || d.pid) AS mk FROM web_dev d WHERE d.upd = 1) WHERE v <> CASE WHEN mk THEN ? ELSE ? END ORDER BY random() LIMIT ${ROUND}`).bind(v.maker.v, v.all.v).all();
  let n = 0;
  for(const d of r.results || []){
    const to = d.mk ? v.maker : v.all, up = to.v && newer(to.v, d.v) > 0; if(up && d.v && !daytime(d)) continue;   // tomorrow then
    await env.DB.prepare('UPDATE web_dev SET v = ? WHERE id = ?').bind(to.v, d.id).run();
    if(!up || !d.v) continue;
    const nt = (await versionNotes(env, to)) || {}, l = (d.nl ? nt.nl : nt.en) || [];
    await sendWeb(env, d, { title: 'Deckhand ' + to.v, body: l.slice(0, 3).map(x=>'\u2022 ' + x).join('\n') || (d.nl ? 'Open de app om te zien wat er nieuw is.' : 'Open the app to see what changed.'), url: './?go=changelog', tag: 'ver' }); n++;
  }
  return n;
}

/* ---------- spoilers, new sets, bans: looked up once here, told to everyone ---------- */
const today = (d = 0)=>new Date(Date.now() + d * DAY).toISOString().slice(0, 10);
const scry = (q, order)=>fetch('https://api.scryfall.com/cards/search?unique=cards&order=' + order + '&q=' + encodeURIComponent(q), { headers: UA, signal: AbortSignal.timeout(12000) });
const NAME_RE = /"object":"card","id":"([0-9a-f-]{36})"[\s\S]{0,900}?"name":"((?:[^"\\]|\\.)*)"/g;
const cardsIn = (t)=>[...t.matchAll(NAME_RE)].map(m=>{ let n = m[2]; try{ n = JSON.parse('"' + n + '"'); }catch(e){} return { id: m[1], n: n.split(' // ')[0] }; });
const addNews = (db, k, l)=>db.prepare("INSERT OR IGNORE INTO web_news (k, id, d, t) SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), ? FROM json_each(?)").bind(k, Date.now(), JSON.stringify(l.map(x=>[x[0], JSON.stringify(x[1])]))).run();
export async function lookSpoilers(env){
  const r = await scry(`date>${today()} -is:digital not:reprint -layout:token -layout:double_faced_token -layout:art_series -layout:emblem`, 'spoiled');
  if(!r.ok && r.status !== 404) return; const l = r.ok ? cardsIn(await r.text()) : [], db = env.DB, first = !(await told(db, 'w:spok'));
  if(!l.length) return;
  const have = new Set(((await db.prepare("SELECT id FROM web_news WHERE k IN ('sp', 'sq')").all()).results || []).map(x=>x.id)), fresh = l.filter(c=>!have.has(c.id));
  // the very first look, and a set that arrives all at once, are no news: they are only written down
  if(fresh.length) await addNews(db, first || fresh.length > 60 ? 'sq' : 'sp', fresh.reverse().map(c=>[c.id, { n: c.n }]));
  if(first) await tell(db, 'w:spok', 1);
  await db.prepare('DELETE FROM web_news WHERE t < ?').bind(Date.now() - 200 * DAY).run();
}
const KINDS = new Set(['expansion', 'commander', 'masters', 'draft_innovation', 'core']);
export async function lookSets(env){
  const r = await fetch('https://api.scryfall.com/sets', { headers: UA, signal: AbortSignal.timeout(12000) }); if(!r.ok) return;
  // the newest come first: a part of the list is enough
  let t = await r.text(); if(t.length > 130000){ t = t.slice(0, 130000); t = t.slice(0, t.lastIndexOf(',{"object":"set"')) + ']}'; }
  let l; try{ l = JSON.parse(t).data; }catch(e){ return; }
  const db = env.DB, first = !(await told(db, 'w:setok')), a = today(), b = today(45);
  const up = (l || []).filter(s=>!s.digital && KINDS.has(s.set_type) && s.released_at > a && s.released_at <= b);
  if(up.length) await addNews(db, first ? 'sq' : 'set', up.map(s=>['set:' + s.code, { n: s.name }]));
  if(first) await tell(db, 'w:setok', 1);
}
export async function lookBans(env){
  const db = env.DB, out = {};
  for(const [k, q] of [['bans', 'banned:commander'], ['gc', 'is:gamechanger']]){
    const r = await scry(q, 'name'); if(!r.ok) continue; const t = await r.text(); if(/"has_more":true/.test(t.slice(0, 300))) continue;
    const now = [...new Set(cardsIn(t).map(c=>c.n))].sort(); if(now.length < 20) continue;
    const was = await told(db, 'w:' + k); await tell(db, 'w:' + k, JSON.stringify(now)); if(!was) continue;
    const old = JSON.parse(was), i = now.filter(n=>!old.includes(n)), o = old.filter(n=>!now.includes(n)); if(o.length > 15 && o.length > old.length / 2) continue;
    if(i.length) out[k + 'In'] = i; if(o.length) out[k + 'Out'] = o;
  }
  if(Object.keys(out).length) await addNews(db, 'ban', [['ban:' + Date.now(), out]]);
}
function banText(d, nl){
  const L = (a, l)=>l && l.length ? a + ' ' + l.slice(0, 5).join(', ') + (l.length > 5 ? ' \u2026' : '') : '';
  return [L(nl ? '\ud83d\udeab Verboden:' : '\ud83d\udeab Banned:', d.bansIn), L(nl ? '\u2705 Niet meer verboden:' : '\u2705 Unbanned:', d.bansOut), L(nl ? '\u26a1 Nieuwe Game Changers:' : '\u26a1 New Game Changers:', d.gcIn), L(nl ? '\u2796 Geen Game Changer meer:' : '\u2796 No longer Game Changers:', d.gcOut)].filter(Boolean).join('\n');
}
async function news(env){
  const db = env.DB, top = +((await db.prepare("SELECT MAX(seq) AS m FROM web_news WHERE k <> 'sq'").first()) || {}).m || 0; if(!top) return 0;
  const r = await db.prepare('SELECT * FROM web_dev WHERE nw < ? OR (spe > 0 AND sp < ?) ORDER BY random() LIMIT ' + ROUND).bind(top, top).all(); if(!(r.results || []).length) return 0;
  const l = ((await db.prepare("SELECT seq, k, id, d FROM web_news WHERE k <> 'sq' ORDER BY seq DESC LIMIT 300").all()).results || []).map(x=>({ seq: x.seq, k: x.k, id: x.id, d: JSON.parse(x.d) }));
  let n = 0;
  for(const d of r.results){
    if(!daytime(d)) continue;
    const nl = !!d.nl, T = (a, b)=>nl ? a : b, sp = d.spe > 0 ? l.filter(x=>x.k === 'sp' && x.seq > d.sp) : [], set = l.filter(x=>x.k === 'set' && x.seq > d.nw), ban = l.filter(x=>x.k === 'ban' && x.seq > d.nw), go = sp.length >= d.spe && sp.length > 0;
    if(d.nw < top || go) await db.prepare('UPDATE web_dev SET nw = ?, sp = ? WHERE id = ?').bind(top, go || !d.spe || !sp.length ? top : d.sp, d.id).run();
    if(set.length && d.spe){ await sendWeb(env, d, { title: T('\ud83d\udd2e Nieuwe Magic-set gespot', '\ud83d\udd2e A new Magic set is up'), body: set.slice(0, 3).map(x=>x.d.n).join(', '), url: './?go=spoilers', tag: 'set' }); n++; }
    if(ban.length && d.upd){ await sendWeb(env, d, { title: T('\ud83d\udcdc Commander: bans en Game Changers', '\ud83d\udcdc Commander: bans and Game Changers'), body: banText(ban[0].d, nl), url: './?go=bans', tag: 'ban' }); n++; }
    if(go){
      const c = sp[0], im = /^[0-9a-f]{8}-/.test(c.id) ? `https://cards.scryfall.io/art_crop/front/${c.id[0]}/${c.id[1]}/${c.id}.jpg` : '';
      await sendWeb(env, d, { title: sp.length === 1 ? T('\ud83d\udd2e Nieuwe spoiler', '\ud83d\udd2e New spoiler') : T(`\ud83d\udd2e ${sp.length} nieuwe spoilers`, `\ud83d\udd2e ${sp.length} new spoilers`), body: sp.slice(0, 4).map(x=>x.d.n).join(', ') + (sp.length > 4 ? ' \u2026' : ''), url: './?go=spoilers', tag: 'spoil', image: im }); n++;
    }
  }
  return n;
}

/* ---------- price limits of Wants, once a day ---------- */
/* the file is sorted by name: halve it instead of reading it all */
export function priceIn(t, name){
  const k = String(name).toLowerCase(); let a = 0, b = t.length;
  while(a < b){
    const m = (a + b) >> 1, i = t.lastIndexOf('\n', m - 1) + 1, j = t.indexOf('\n', m), e = j < 0 ? t.length : j, tab = t.indexOf('\t', i), n = t.slice(i, tab);
    if(n === k){ const v = parseFloat(t.slice(tab + 1, e)); return isNaN(v) ? null : v; }
    if(n < k) a = e + 1; else b = i;
  }
  return null;
}
async function prices(env){
  const day = today(), r = await env.DB.prepare("SELECT * FROM web_dev WHERE w <> '' AND pday <> ? ORDER BY random() LIMIT 20").bind(day).all(), l = (r.results || []).filter(daytime); if(!l.length) return;
  const f = await fetch('https://raw.githubusercontent.com/stefvdv/Deckhand/data/prices-slim.tsv.gz', { cf: { cacheTtl: 3600 }, signal: AbortSignal.timeout(12000) }); if(!f.ok || !f.body) return;
  const t = await new Response(f.body.pipeThrough(new DecompressionStream('gzip'))).text(); if(t.length < 100000) return;   // a thin file is a broken file
  for(const d of l){
    let w = [], was = []; try{ w = JSON.parse(d.w); }catch(e){} try{ was = JSON.parse(d.told || '[]'); }catch(e){}
    const under = w.map(([n, max])=>({ n, max, v: priceIn(t, n) })).filter(x=>x.v != null && x.v <= x.max), hits = under.filter(x=>!was.includes(x.n));
    await env.DB.prepare('UPDATE web_dev SET pday = ?, told = ? WHERE id = ?').bind(day, JSON.stringify(under.map(x=>x.n)), d.id).run();   // back over the limit = may be told again
    if(!hits.length) continue;
    const eur = (v)=>'\u20ac' + (d.nl ? v.toFixed(2).replace('.', ',') : v.toFixed(2)), T = (a, b)=>d.nl ? a : b;
    await sendWeb(env, d, { title: hits.length === 1 ? T('\ud83d\udcb0 Gezochte kaart onder je grens', '\ud83d\udcb0 A wanted card is under your limit') : T(`\ud83d\udcb0 ${hits.length} gezochte kaarten onder je grens`, `\ud83d\udcb0 ${hits.length} wanted cards under your limit`),
      body: hits.slice(0, 4).map(x=>`${x.n}: ${eur(x.v)} (${T('grens', 'limit')} ${eur(x.max)})`).join('\n') + (hits.length > 4 ? '\n' + T(`en nog ${hits.length - 4}`, `and ${hits.length - 4} more`) : ''), url: './?go=wants', tag: 'price' });
  }
}

/* ---------- 4.141: the server's own clock ----------
   A cron trigger calls this every minute, so nothing waits any more for
   someone to use Deckhand. The clock of a draft is exact to the second: what
   falls inside this minute is sent at its own moment. */
export async function webCron(env){
  if(!env.DB) return; const t0 = Date.now(), nap = (ms)=>new Promise(r=>setTimeout(r, ms));
  await webTick(env).catch(e=>console.log('web tick', String(e && (e.message || e.name) || e)));
  for(let i = 0; i < 8; i++){
    const nx = await env.DB.prepare('SELECT MIN(at) AS a FROM web_clk WHERE at <= ?').bind(t0 + 57000).first();
    if(!nx || !nx.a) break;
    const w = nx.a - 1000 - Date.now(); if(w > 0) await nap(Math.min(w, 58000));
    _clkAt = Date.now(); await clocks(env);
  }
}
/* ---------- a round ---------- */
let _tickAt = 0, _clkAt = 0;
export async function webTick(env, force){
  if(!env.DB) return; const now = Date.now();
  await tables(env.DB);
  if(force || now - _clkAt > 9000){ _clkAt = now; await clocks(env); }
  if(!force && now - _tickAt < 58000) return; _tickAt = now;
  if(!(await env.DB.prepare('SELECT 1 AS x FROM web_dev LIMIT 1').first()) || !(await claim(env.DB, 'tick', force ? 0 : 50000))) return;
  const due = (await env.DB.prepare('SELECT * FROM web_dev WHERE due = 1 ORDER BY random() LIMIT ' + ROUND).all()).results || []; let n = 0;
  for(const d of due) if(d.pid && !night(d)) n += await socialTo(env, d);
  if(n) return;
  if(await versions(env)) return;
  if(await news(env)) return;
  // the bigger jobs: one a round
  const sub = (await env.DB.prepare('SELECT MAX(spe) AS s, MAX(upd) AS u FROM web_dev').first()) || {};
  if(sub.s > 0 && await claim(env.DB, 'sp', 45 * 60000)) return lookSpoilers(env);
  if(sub.s > 0 && await claim(env.DB, 'set', 20 * 36e5)) return lookSets(env);
  if(sub.u > 0 && await claim(env.DB, 'fmt', 20 * 36e5)) return lookBans(env);
  if(await claim(env.DB, 'price', 10 * 60000)) return prices(env);
}
export function webKick(env, ctx){
  if(!env.DB || !ctx || !ctx.waitUntil || (Date.now() - _clkAt < 9000 && Date.now() - _tickAt < 58000)) return;
  ctx.waitUntil(webTick(env).catch(e=>console.log('web push', String(e && (e.message || e.name) || e))));
}

/* ---------- the app's own calls ---------- */
export async function onWebPush(b, env, json, who){
  const db = env.DB; await tables(db);
  if(b.op === 'wkey') return json({ ok: true, key: (await vapid(db)).pub });
  const ep = String((b.sub && b.sub.endpoint) || b.ep || ''); let host = ''; try{ const u = new URL(ep); if(u.protocol === 'https:' && !u.port && !u.username) host = u.hostname; }catch(e){}
  if(!HOSTS.test(host) || ep.length > 1000) return json({ ok: false, error: 'ep' }, 400);
  const id = b64u(await crypto.subtle.digest('SHA-256', enc.encode(ep))).slice(0, 24);
  if(b.op === 'webdel'){ await db.prepare('DELETE FROM web_dev WHERE id = ?').bind(id).run(); return json({ ok: true }); }
  const top = +((await db.prepare('SELECT MAX(seq) AS m FROM web_news').first()) || {}).m || 0;
  if(b.op === 'webseen'){ await db.prepare('UPDATE web_dev SET sp = ? WHERE id = ?').bind(top, id).run(); return json({ ok: true }); }   // the Spoilers page was open
  const k = (b.sub && b.sub.keys) || {}, p = String(k.p256dh || '').replace(/=+$/, ''), a = String(k.auth || '').replace(/=+$/, '');
  if(!/^[A-Za-z0-9_-]{87}$/.test(p) || !/^[A-Za-z0-9_-]{22}$/.test(a)) return json({ ok: false, error: 'keys' }, 400);
  const pid = (who && who.pid) || '', was = await db.prepare('SELECT * FROM web_dev WHERE id = ?').bind(id).first();
  if(!was && +((await db.prepare('SELECT COUNT(*) AS c FROM web_dev').first()) || {}).c >= MAX_ALL) return json({ ok: false, error: 'full' }, 409);
  const w = (Array.isArray(b.w) ? b.w : []).slice(0, MAX_WATCH).filter(x=>Array.isArray(x) && typeof x[0] === 'string' && x[0] && +x[1] > 0).map(x=>[x[0].slice(0, 150), Math.round(+x[1] * 100) / 100]);
  const box = pid ? (await kvStore(db, 'prof').get('pn:' + pid, { type: 'json' })) || {} : {};
  const d = { id, ep, p, a, pid, tz: /^[A-Za-z0-9_+\/-]{2,40}$/.test(String(b.tz || '')) ? b.tz : '', nl: b.nl ? 1 : 0, upd: b.upd ? 1 : 0, spe: [0, 1, 5, 10].includes(+b.spe) ? +b.spe : 0, v: /^\d{1,3}\.\d{1,4}$/.test(String(b.v || '')) ? b.v : '', w: w.length ? JSON.stringify(w) : '' };
  // the app is open now: what came in before this is seen
  await db.prepare(`INSERT INTO web_dev (id, ep, p, a, pid, tz, nl, upd, spe, v, n, due, nw, sp, w, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET p = excluded.p, a = excluded.a, pid = excluded.pid, tz = excluded.tz, nl = excluded.nl, upd = excluded.upd, spe = excluded.spe, v = excluded.v, n = excluded.n, due = 0, w = excluded.w, pday = CASE WHEN web_dev.w = excluded.w THEN web_dev.pday ELSE '' END, t = excluded.t`)
    .bind(id, ep, p, a, pid, d.tz, d.nl, d.upd, d.spe, d.v, box.seq || 0, top, top, d.w, Date.now()).run();
  await db.prepare('DELETE FROM web_dev WHERE t < ?').bind(Date.now() - KEEP).run();
  if(pid) await db.prepare('DELETE FROM web_dev WHERE pid = ? AND id NOT IN (SELECT id FROM web_dev WHERE pid = ? ORDER BY t DESC LIMIT ?)').bind(pid, pid, MAX_DEV).run();
  if(!b.hi) return json({ ok: true });
  const r = await sendWeb(env, d, { title: d.nl ? 'Meldingen staan aan' : 'Notices are on', body: d.nl ? 'Zo ziet een melding van Deckhand eruit.' : 'This is what a Deckhand notice looks like.', url: './', tag: 'hi' }, 300);
  return json({ ok: true, sent: !r, why: r });
}
