/* Deckhand share gate — Netlify Functions 2.0 (ESM).

   "Share the app" needs the maker's yes EVERY time (2.62): one yes = one share.
   1. the app asks { action:'claim', device }: an allowed request is used up
      by this call -> { status:'ok' }; otherwise the current status:
      none | pending | no | used | owner
   2. to share it sends { action:'request', device, name, to }: a record is
      kept (Netlify Blobs) and the maker gets an e-mail through the site's Netlify
      Form "share-request", with a link to allow and one to refuse. The
      secret in those links is made HERE, so the asker cannot allow it themselves.
   3. the link opens a small page with a button; only that button (a POST)
      changes anything, so a mail scanner that opens links allows nothing.
   the maker's own devices are exempt: { action:'owner', device, key } with the
   key from the Netlify variable SHARE_OWNER_KEY marks the device as the maker's.

   2.69: Deckhand is by invitation. A yes now hands out a personal invite
   code (8 characters, works on 2 devices -- a browser and the app on it --
   for 14 days). The maker's devices get one with { action:'invite' }.
   { action:'redeem', code, device } lets a new device in. { action:'peek' }
   tells the asker the decision without using it up.

   Guards: one open request per device, SHARE_PER_DEVICE (default 3) requests
   per device per day, SHARE_DAILY (default 30) for the whole app per day,
   5 owner-key tries per device per day, size limits on what comes in. */
import crypto from 'node:crypto';

const today = ()=>new Date().toISOString().slice(0, 10);
const cleanDev = (v)=>String(v || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);
const cleanTxt = (v, n)=>String(v || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const esc = (s)=>String(s).replace(/[&<>"']/g, c=>({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sameKey = (a, b)=>{
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
};

const INV_A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', INV_USES = 2, INV_DAYS = 14;
function newInviteCode(){ let c = ''; for(let i = 0; i < 8; i++) c += INV_A[crypto.randomInt(32)]; return c; }
const cleanCode = (v)=>String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
async function mintInvite(st, from, name, to, now){
  let code = newInviteCode();
  for(let i = 0; i < 3 && await st.get('inv:' + code, { type: 'json' }); i++) code = newInviteCode();
  await st.setJSON('inv:' + code, { from, name: name || '', to: to || '', t: now, uses: [] });
  return code;
}

/* Testable core. deps = { store: {get(key,{type}), setJSON(key,val)}, site,
   notify(fields) -> Promise<bool>, now, daily, perDevice, ownerKey } */
export async function handleJson(body, deps){
  const st = deps.store;
  const device = cleanDev(body && body.device);
  if(device.length < 6) return { status: 400, json: { ok: false, error: 'device' } };
  const key = 'dev:' + device;
  const rec = (await st.get(key, { type: 'json' })) || {};
  const action = body && body.action;
  const now = deps.now || Date.now();
  const day = today();

  if(action === 'owner'){
    const tries = rec.ownerDay === day ? (rec.ownerTries || 0) : 0;
    if(tries >= 5) return { status: 429, json: { ok: false, error: 'tries' } };
    if(!deps.ownerKey || !sameKey(String(body.key || '').trim(), deps.ownerKey)){
      await st.setJSON(key, Object.assign({}, rec, { ownerDay: day, ownerTries: tries + 1 }));
      return { status: 403, json: { ok: false, error: 'key' } };
    }
    await st.setJSON(key, Object.assign({}, rec, { owner: true, status: 'owner' }));
    return { status: 200, json: { ok: true, status: 'owner' } };
  }
  if(action === 'redeem'){
    const code = cleanCode(body && body.code);
    const tries = rec.redeemDay === day ? (rec.redeemTries || 0) : 0;
    if(tries >= 10) return { status: 429, json: { ok: false, error: 'tries' } };
    const inv = code.length === 8 ? await st.get('inv:' + code, { type: 'json' }) : null;
    const fail = async (error)=>{ await st.setJSON(key, Object.assign({}, rec, { redeemDay: day, redeemTries: tries + 1 })); return { status: 200, json: { ok: false, error } }; };
    if(!inv) return fail('code');
    const uses = inv.uses || [];
    if(uses.indexOf(device) > -1) return { status: 200, json: { ok: true } };
    if(now - (inv.t || 0) > INV_DAYS * 86400000) return fail('old');
    if(uses.length >= INV_USES) return fail('used');
    await st.setJSON('inv:' + code, Object.assign({}, inv, { uses: uses.concat([device]), last: now }));
    await st.setJSON(key, Object.assign({}, rec, { invitedBy: code, invitedAt: now }));
    return { status: 200, json: { ok: true } };
  }
  if(action === 'peek'){
    // what the maker decided, without using it up (the app tells the asker)
    return { status: 200, json: { ok: true, status: rec.owner ? 'owner' : (rec.status || 'none'), why: rec.why || '' } };
  }
  if(rec.owner){
    if(action !== 'invite') return { status: 200, json: { ok: true, status: 'owner' } };
    const n = rec.invDay === day ? (rec.invN || 0) : 0;
    if(n >= 50) return { status: 429, json: { ok: false, error: 'busy' } };
    const invite = await mintInvite(st, device, 'maker', cleanTxt(body && body.to, 80), now);
    await st.setJSON(key, Object.assign({}, rec, { invDay: day, invN: n + 1 }));
    return { status: 200, json: { ok: true, status: 'owner', invite } };
  }

  if(action === 'claim' || action === 'status'){
    // one yes = one share: handing out 'ok' uses it up
    if(rec.status === 'ok'){
      const invite = await mintInvite(st, device, rec.name, rec.to, now);
      await st.setJSON(key, Object.assign({}, rec, { status: 'used', shares: (rec.shares || 0) + 1, usedAt: now, invite }));
      return { status: 200, json: { ok: true, status: 'ok', invite, why: rec.why || '' } };
    }
    return { status: 200, json: { ok: true, status: rec.status || 'none', why: rec.why || '' } };
  }
  if(action !== 'request') return { status: 400, json: { ok: false, error: 'action' } };
  if(rec.status === 'pending') return { status: 200, json: { ok: true, status: 'pending' } };
  if(rec.status === 'ok') return { status: 200, json: { ok: true, status: 'ok' } };
  const name = cleanTxt(body && body.name, 60), to = cleanTxt(body && body.to, 80), note = cleanTxt(body && body.note, 240);
  if(name.length < 2) return { status: 400, json: { ok: false, error: 'name' } };
  const mine = rec.reqDay === day ? (rec.reqN || 0) : 0;
  if(mine >= (+deps.perDevice || 3)) return { status: 429, json: { ok: false, error: 'device-limit' } };
  const dayKey = 'day:' + day;
  const n = ((await st.get(dayKey, { type: 'json' })) || {}).n || 0;
  if(n >= (+deps.daily || 30)) return { status: 429, json: { ok: false, error: 'busy' } };
  const token = crypto.randomBytes(18).toString('hex');
  await st.setJSON(key, Object.assign({}, rec, { status: 'pending', name, to, note, why: '', t: now, token, reqDay: day, reqN: mine + 1 }));
  await st.setJSON('tok:' + token, { device });
  await st.setJSON(dayKey, { n: n + 1 });
  const link = (a)=>deps.site.replace(/\/$/, '') + '/.netlify/functions/share-gate?t=' + token + '&a=' + a;
  const before = rec.shares || 0;
  const sent = await deps.notify({
    name,
    message: `${name} wil Deckhand delen${to ? ' met ' + to : ''}.${note ? ' ' + note : ''} Eerder gedeeld vanaf dit toestel: ${before}x.`,
    allow: link('ok'),
    refuse: link('no'),
    context: (body && body.lang === 'en' ? 'en' : 'nl') + ' · ' + new Date(now).toISOString() + ' · toestel ' + device.slice(0, 8)
  });
  return { status: 200, json: { ok: true, status: 'pending', mailed: !!sent } };
}

/* The page behind the mail links: GET shows it, POST does it. */
export async function handlePage(method, t, a, deps, why){
  const token = String(t || '').replace(/[^a-f0-9]/g, '').slice(0, 64);
  const act = a === 'ok' ? 'ok' : 'no';
  const page = (msg, form)=>`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deckhand delen</title>
<style>body{font-family:system-ui,sans-serif;background:#16120c;color:#efe6d2;margin:0;padding:32px 18px;}main{max-width:420px;margin:auto;}h1{color:#d9b24c;font-size:22px;}button{font-size:17px;padding:12px 18px;border-radius:10px;border:0;background:#d9b24c;color:#16120c;font-weight:700;width:100%;}textarea{width:100%;box-sizing:border-box;font:16px system-ui,sans-serif;background:#241d13;color:#efe6d2;border:1px solid #5a4a2a;border-radius:10px;padding:10px;margin:0 0 12px;min-height:76px;}label{display:block;font-size:14px;color:#bfae8a;margin:0 0 6px;}p{line-height:1.5;}</style></head>
<body><main><h1>Deckhand</h1>${msg}${form || ''}</main></body></html>`;
  const tok = token ? await deps.store.get('tok:' + token, { type: 'json' }) : null;
  const rec = tok && tok.device ? await deps.store.get('dev:' + tok.device, { type: 'json' }) : null;
  // each mail answers its own request only; a newer request has a newer link
  if(!rec || rec.token !== token) return { status: 404, html: page('<p>Deze link is niet (meer) geldig.</p>') };
  const who = esc(rec.name || '?') + (rec.to ? ' (met ' + esc(rec.to) + ')' : '');
  const reason = cleanTxt(why, 300);   // 2.86: the asker sees the maker's reason
  if(rec.status !== 'pending' && rec.status !== 'ok') return { status: 200, html: page(`<p>Deze aanvraag van <b>${who}</b> is al afgehandeld${rec.status === 'used' ? ': er is mee gedeeld' : rec.status === 'no' ? ': geweigerd' : ''}.</p>`) };
  if(method === 'POST'){
    rec.status = act;
    rec.why = reason;
    rec.decided = Date.now();
    await deps.store.setJSON('dev:' + tok.device, rec);
    return { status: 200, html: page(act === 'ok'
      ? `<p><b>${who}</b> mag Deckhand nu <b>één keer</b> delen.</p>${reason ? `<p>Reden: ${esc(reason)}</p>` : ''}`
      : `<p>Geweigerd: <b>${who}</b> deelt Deckhand deze keer niet.</p>${reason ? `<p>Reden: ${esc(reason)}</p>` : ''}`) };
  }
  return { status: 200, html: page(`<p><b>${who}</b> wil Deckhand delen.${rec.note ? ' ' + esc(rec.note) : ''}</p>`,
    `<form method="POST"><input type="hidden" name="t" value="${esc(token)}"><input type="hidden" name="a" value="${act}"><label for="why">Reden (optioneel, de aanvrager ziet dit)</label><textarea id="why" name="why" maxlength="300"></textarea><button type="submit">${act === 'ok' ? 'Toestaan (één keer)' : 'Weigeren'}</button></form>`) };
}

/* the maker's e-mail: a submission to the site's Netlify Form "share-request"
   (index.html holds the hidden form, so Netlify knows its fields). */
async function notifyByForm(site, fields){
  try{
    const body = new URLSearchParams(Object.assign({ 'form-name': 'share-request' }, fields)).toString();
    const r = await fetch(site.replace(/\/$/, '') + '/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    return r.ok;
  }catch(e){ return false; }
}

export default async (req) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' };
  if(req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const { getStore } = await import('@netlify/blobs');
  const site = process.env.URL || 'https://deckhandcompanion.netlify.app';
  const deps = { store: getStore('share-gate'), site, notify: (f)=>notifyByForm(site, f),
    daily: process.env.SHARE_DAILY, perDevice: process.env.SHARE_PER_DEVICE, ownerKey: process.env.SHARE_OWNER_KEY || '' };
  const url = new URL(req.url);
  const isForm = /x-www-form-urlencoded/.test(req.headers.get('content-type') || '');
  if(req.method === 'GET' || isForm){
    let t = url.searchParams.get('t'), a = url.searchParams.get('a');
    let why = '';
    if(isForm){ const f = new URLSearchParams(await req.text()); t = f.get('t') || t; a = f.get('a') || a; why = f.get('why') || ''; }
    const r = await handlePage(req.method, t, a, deps, why);
    return new Response(r.html, { status: r.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  if(req.method !== 'POST') return new Response('POST', { status: 405, headers: cors });
  let body = {};
  try{ body = await req.json(); }catch(e){ return Response.json({ ok: false, error: 'json' }, { status: 400, headers: cors }); }
  const r = await handleJson(body, deps);
  return Response.json(r.json, { status: r.status, headers: cors });
};
