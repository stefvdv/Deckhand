/* Mail to the maker from Cloudflare: through Resend (resend.com, free up to 3000
   mails a month). Two Cloudflare secrets: RESEND_API_KEY and MAIL_TO (the
   address the mails go to -- never written in the code). Without them the
   mail is not sent and the caller hears so. */
const b64 = (buf)=>{
  const u = new Uint8Array(buf); let s = '';
  for(let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
};
export async function sendMail(env, { subject, text, html, files, to, from }){
  to = to || env.MAIL_TO;   // 4.75: a sign-in code goes to the player (accounts.js)
  if(!env.RESEND_API_KEY || !to) return false;
  // 4.177: with a domain of our own, every mail leaves from it (a key for that domain alone cannot send from Resend's test address)
  const body = { from: from || env.MAIL_FROM || env.ACCOUNT_MAIL_FROM || 'Deckhand <onboarding@resend.dev>', to: [to], subject, text };
  if(html) body.html = html;
  if(files && files.length) body.attachments = await Promise.all(files.map(async f=>({ filename: f.name, content: b64(await f.arrayBuffer()) })));
  try{
    const r = await fetch('https://api.resend.com/emails', { method: 'POST',
      headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if(!r.ok) console.log('mail failed', r.status, (await r.text()).slice(0, 300));
    return r.ok;
  }catch(e){ console.log('mail failed', String(e)); return false; }
}
