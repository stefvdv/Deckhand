/* Deckhand share gate (2.61) — Netlify Functions 2.0 (ESM).

   "Share the app" only works on a device Stef allowed. The flow:
   1. the app asks { action:'status', device } -> { status: none|pending|ok|no }
   2. without permission it sends { action:'request', device, name }:
      a record is kept (Netlify Blobs) and Stef gets an e-mail through the
      site's Netlify Form "share-request", with a link to allow and one to
      refuse. The secret in those links is made HERE, so the person asking
      never sees it and cannot allow themselves.
   3. the link opens a small page with a button; only that button (a POST)
      changes anything, so a mail scanner that opens links allows nothing.
   The refuse link keeps working later: it takes permission away again.

   Guards: one request per device per day, SHARE_DAILY (default 30) requests
   for the whole app per day, size limits on what comes in. */
import crypto from 'node:crypto';

const today = ()=>new Date().toISOString().slice(0, 10);
const cleanDev = (v)=>String(v || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);
const cleanName = (v)=>String(v || '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
const esc = (s)=>String(s).replace(/[&<>"']/g, c=>({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* Testable core. deps = { store: {get(key,{type}), setJSON(key,val)}, site, notify(fields) -> Promise<bool>, now } */
export async function handleJson(body, deps){
  const st = deps.store;
  const device = cleanDev(body && body.device);
  if(device.length < 6) return { status: 400, json: { ok: false, error: 'device' } };
  const key = 'dev:' + device;
  const rec = (await st.get(key, { type: 'json' })) || null;
  const action = body && body.action;
  if(action === 'status') return { status: 200, json: { ok: true, status: rec ? rec.status : 'none' } };
  if(action !== 'request') return { status: 400, json: { ok: false, error: 'action' } };
  if(rec && rec.status === 'ok') return { status: 200, json: { ok: true, status: 'ok' } };
  // refused stays refused: no new mail; Stef can still allow from the old one
  if(rec && rec.status === 'no') return { status: 200, json: { ok: true, status: 'no' } };
  const name = cleanName(body && body.name);
  if(name.length < 2) return { status: 400, json: { ok: false, error: 'name' } };
  const now = deps.now || Date.now();
  if(rec && rec.t && now - rec.t < 24 * 3600 * 1000) return { status: 200, json: { ok: true, status: rec.status, again: true } };
  const dayKey = 'day:' + today();
  const n = ((await st.get(dayKey, { type: 'json' })) || {}).n || 0;
  if(n >= (+deps.daily || 30)) return { status: 429, json: { ok: false, error: 'busy' } };
  const token = crypto.randomBytes(18).toString('hex');
  await st.setJSON(key, { status: 'pending', name, t: now, token });
  await st.setJSON('tok:' + token, { device });
  await st.setJSON(dayKey, { n: n + 1 });
  const link = (a)=>deps.site.replace(/\/$/, '') + '/.netlify/functions/share-gate?t=' + token + '&a=' + a;
  const sent = await deps.notify({
    name,
    message: `${name} wil Deckhand delen. / ${name} wants to share Deckhand.`,
    allow: link('ok'),
    refuse: link('no'),
    context: (body && body.lang === 'en' ? 'en' : 'nl') + ' · ' + new Date(now).toISOString()
  });
  return { status: 200, json: { ok: true, status: 'pending', mailed: !!sent } };
}

/* The page behind the mail links: GET shows it, POST does it. */
export async function handlePage(method, t, a, deps){
  const token = String(t || '').replace(/[^a-f0-9]/g, '').slice(0, 64);
  const act = a === 'ok' ? 'ok' : 'no';
  const page = (msg, form)=>`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Deckhand delen</title>
<style>body{font-family:system-ui,sans-serif;background:#16120c;color:#efe6d2;margin:0;padding:32px 18px;}main{max-width:420px;margin:auto;}h1{color:#d9b24c;font-size:22px;}button{font-size:17px;padding:12px 18px;border-radius:10px;border:0;background:#d9b24c;color:#16120c;font-weight:700;width:100%;}p{line-height:1.5;}</style></head>
<body><main><h1>Deckhand</h1>${msg}${form || ''}</main></body></html>`;
  const tok = token ? await deps.store.get('tok:' + token, { type: 'json' }) : null;
  const rec = tok && tok.device ? await deps.store.get('dev:' + tok.device, { type: 'json' }) : null;
  if(!rec) return { status: 404, html: page('<p>Deze link is niet (meer) geldig.</p>') };
  const who = esc(rec.name || '?');
  if(method === 'POST'){
    rec.status = act;
    rec.decided = Date.now();
    await deps.store.setJSON('dev:' + tok.device, rec);
    return { status: 200, html: page(act === 'ok'
      ? `<p><b>${who}</b> mag Deckhand nu delen.</p><p>Later toch niet? Open de link "Weigeren" uit dezelfde mail.</p>`
      : `<p><b>${who}</b> mag Deckhand niet (meer) delen.</p>`) };
  }
  const now = rec.status === 'ok' ? 'mag nu delen' : rec.status === 'no' ? 'mag nu niet delen' : 'wacht op jouw antwoord';
  return { status: 200, html: page(`<p><b>${who}</b> ${now}.</p>`,
    `<form method="POST"><input type="hidden" name="t" value="${esc(token)}"><input type="hidden" name="a" value="${act}"><button type="submit">${act === 'ok' ? 'Toestaan' : 'Weigeren'}</button></form>`) };
}

/* Stef's e-mail: a submission to the site's Netlify Form "share-request"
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
  const deps = { store: getStore('share-gate'), site, notify: (f)=>notifyByForm(site, f), daily: process.env.SHARE_DAILY };
  const url = new URL(req.url);
  const isForm = /x-www-form-urlencoded/.test(req.headers.get('content-type') || '');
  if(req.method === 'GET' || isForm){
    let t = url.searchParams.get('t'), a = url.searchParams.get('a');
    if(isForm){ const f = new URLSearchParams(await req.text()); t = f.get('t') || t; a = f.get('a') || a; }
    const r = await handlePage(req.method, t, a, deps);
    return new Response(r.html, { status: r.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  if(req.method !== 'POST') return new Response('POST', { status: 405, headers: cors });
  let body = {};
  try{ body = await req.json(); }catch(e){ return Response.json({ ok: false, error: 'json' }, { status: 400, headers: cors }); }
  const r = await handleJson(body, deps);
  return Response.json(r.json, { status: r.status, headers: cors });
};
