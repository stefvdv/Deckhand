/* Deckhand 4.147: the play calendar for who has no Deckhand, step 4.
   A player passes on their own link, /g/play-<key>. Whoever opens it gives a
   name and can then, without an account:
     - answer the game nights the player opened to the link (join / cannot),
     - say on which days they can play, next to the days the player can,
     - read the results of the nights they joined,
     - go on to a free Deckhand account, with the player as a first friend.
   The page asks /api/play (profiles.js -> agenda.js); the browser keeps the
   guest's secret, per link. Read from the foot up, like the app. */
import { PLAY_KEY } from './agenda.js';
import { nonce, jsOut, pageHeaders, secNote, acctNote } from './secure.js';   // 4.151

const FLAB = { commander: 'Commander', admiral: 'Admiral', paupercommander: 'Pauper Commander', predh: 'PreDH', duel: 'Duel Commander', standard: 'Standard', pauper: 'Pauper', modern: 'Modern', legacy: 'Legacy', vintage: 'Vintage', premodern: 'Premodern', pioneer: 'Pioneer', draft: 'Draft', sealed: 'Sealed', cube: 'Cube', brawl: 'Brawl', oathbreaker: 'Oathbreaker' };

export function playPage(req, key){
  const nl = /(^|,)\s*nl\b/i.test(req.headers.get('accept-language') || ''), T = (a, b)=>nl ? a : b, ok = PLAY_KEY.test(key);
  const W = { loc: nl ? 'nl-NL' : 'en-GB', with: T('Magic spelen met', 'Play Magic with'), hi: T('Hoi', 'Hi'), who: T('Hoe heet je?', 'What is your name?'), whoSub: T('Dan kun je meedoen en zeggen wanneer je kan.', 'Then you can join and say when you can play.'), go: T('Verder', 'Continue'), name: T('Je naam', 'Your name'),
    nights: T('Speelavonden', 'Game nights'), at: T('Bij', 'At'), inn: T('Doen mee', 'In'), you: T('jij', 'you'), You: T('Jij', 'You'), join: T('Doe mee', 'Join'), isin: T('Je doet mee', 'You are in'), no: T('Kan niet', 'Cannot'), isno: T('Je kan niet', 'You cannot'), note: T('Bericht erbij (mag leeg)', 'A message (optional)'), offd: T('Deze speelavond is afgezegd.', 'This game night was called off.'),
    res: T('Uitslagen', 'Results'), wins: T('wint', 'wins'), nowin: T('Geen winnaar', 'No winner'),
    days: T('Wanneer kan jij?', 'When can you play?'), too: T('Ik kan ook', 'Me too'), del: T('Haal weg', 'Remove'), noon: T('Middag', 'Afternoon'), eve: T('Avond', 'Evening'), ican: T('Ik kan', 'I can'), from: T('Van', 'From'), to: T('Tot', 'Until'), date: T('Dag', 'Day'), pick: T('Kies eerst een dag.', 'Pick a day first.'), same: T('Van en tot zijn gelijk.', 'From and until are the same.'), none: T('Nog geen dagen. Kies hieronder wanneer jij kan.', 'No days yet. Choose below when you can.'),
    app: T('Wil je de Deckhand-app?', 'Want the Deckhand app?'), appSub: T('Decks, je collectie, een life counter en deze agenda. Gratis.', 'Decks, your collection, a life counter and this calendar. Free.'), acct: T('Vraag een account aan', 'Get an account'), acctWhy: acctNote(nl),
    ren: T('Wijzig naam', 'Change name'), bye: T('Verwijder mijn gegevens', 'Delete my data'), sure: T('Tik nog eens om alles te wissen', 'Tap again to delete everything'), byed: T('Je gegevens zijn gewist.', 'Your data has been deleted.'), again: T('Opnieuw meedoen', 'Join again'),
    gone: T('Deze link werkt niet meer.', 'This link no longer works.'), off: T('Geen verbinding. Probeer het zo nog eens.', 'No connection. Try again in a moment.'), limit: T('Te vaak geprobeerd. Probeer het later nog eens.', 'Too many tries. Try again later.'), full: T('Dit zit vol.', 'This is full.'), past: T('Deze speelavond is al voorbij.', 'This game night is over.'), saved: T('Bewaard', 'Saved') };
  const N = nonce();
  const html = `<!doctype html><html lang="${nl ? 'nl' : 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><title>Deckhand ${T('speelagenda', 'play calendar')}</title>
<meta property="og:title" content="${T('Speel je mee?', 'Want to play?')}"><meta property="og:description" content="${T('Zeg wanneer je kan en doe mee met een speelavond. Zonder app.', 'Say when you can and join a game night. No app needed.')}">
<style>*{box-sizing:border-box}body{margin:0;height:100dvh;background:#0f1b26;color:#e6edf3;font:16px/1.45 system-ui,sans-serif}main{height:100%;overflow-y:auto;display:flex;flex-direction:column-reverse;gap:12px;padding:16px 14px calc(16px + env(safe-area-inset-bottom));max-width:560px;margin:0 auto}
main>:last-child{margin-top:auto}section{flex:none;background:#162736;border:1px solid #2a4054;border-radius:14px;padding:14px}h1{flex:none;font:600 25px/1.3 Georgia,serif;margin:0;text-align:center;color:#d9b25f;overflow-wrap:anywhere}h2{font-size:14px;margin:0 0 8px;color:#a9bac9;font-weight:600}h3{font-size:18px;margin:0;overflow-wrap:anywhere}.sub{flex:none;color:#a9bac9;text-align:center;margin:0}
button,a.b{font:600 16px system-ui,sans-serif;color:#e6edf3;background:#20384c;border:1px solid #365169;border-radius:11px;padding:11px 12px;cursor:pointer;min-height:46px;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;text-align:center}button.on,a.on{background:#d9b25f;border-color:#d9b25f;color:#241a04}button.sel{border-color:#d9b25f;color:#d9b25f}button.t{background:none;border:none;color:#a9bac9;font-weight:500;min-height:40px;padding:6px 10px}button:disabled{opacity:.6}
input{font:16px system-ui,sans-serif;color:#e6edf3;background:#0f1b26;border:1px solid #365169;border-radius:11px;padding:10px 12px;min-height:46px;width:100%;min-width:0;color-scheme:dark}label{display:block;font-size:12.5px;color:#a9bac9;min-width:0}
.g{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}.g3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:8px}.add{display:grid;grid-template-columns:1.5fr 1fr 1fr;gap:8px;margin-top:12px;padding-top:12px;border-top:1px solid #2a4054}.add input{padding:10px 8px}.add input[type=time]::-webkit-calendar-picker-indicator{display:none}.nm{display:grid;grid-template-columns:1fr auto;gap:8px}
.nts{flex:none;display:flex;flex-direction:column-reverse;gap:12px}.when{margin:2px 0 0;color:#d9b25f;font-weight:600}.note{margin:8px 0 0;font-style:italic;overflow-wrap:anywhere}.who{margin:8px 0 0;color:#a9bac9;overflow-wrap:anywhere}.n.off{opacity:.7}.n input{margin-top:10px}.res{margin-top:12px;padding-top:10px;border-top:1px solid #2a4054}
.row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid #2a4054;min-height:54px}.row:first-of-type{border-top:none}.row>span{min-width:0}.row b{display:block;overflow-wrap:anywhere}.row small{display:block;color:#a9bac9;overflow-wrap:anywhere}.row small.me{color:#d9b25f}.row i{font-style:normal;color:#a9bac9;white-space:nowrap}.row button{flex:none}.row .x{width:46px;padding:0;font-size:22px}
.acc b{display:block}.acc small{display:block;color:#a9bac9}.acc a{display:flex;margin-top:10px}.lk{flex:none;display:flex;justify-content:center;flex-wrap:wrap;gap:4px}.msg{text-align:center;color:#a9bac9;padding:30px 0}
#t{position:fixed;left:50%;top:calc(16px + env(safe-area-inset-top));transform:translateX(-50%);max-width:92vw;background:#20384c;border:2px solid #d9b25f;border-radius:20px;padding:10px 18px;font-weight:600;text-align:center}#t[hidden]{display:none}body{display:flex;flex-direction:column}main{flex:1 1 auto;height:auto;min-height:0;width:100%}</style></head><body>${secNote(nl)}<main id="m"><p class="msg">…</p></main><div id="t" role="status" hidden></div>
<script nonce="${N}">(()=>{const K=${jsOut(ok ? key : '')},W=${jsOut(W)},F=${jsOut(FLAB)},LS='dhplay:'+K,$=document.getElementById('m');let S={},V=null,sure=0,ren=0,first=1;const D={d:'',f:'19:00',t:'23:00'},M={};
try{S=JSON.parse(localStorage.getItem(LS)||'{}')||{}}catch(x){}const keep=()=>{try{localStorage.setItem(LS,JSON.stringify(S))}catch(x){}};
const e=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';'),pad=n=>String(n).padStart(2,'0'),today=()=>{const x=new Date();return x.getFullYear()+'-'+pad(x.getMonth()+1)+'-'+pad(x.getDate())},cap=s=>String(s).replace(/^./,c=>c.toUpperCase());
const day=(d,long)=>{try{return new Date(d+'T12:00:00').toLocaleDateString(W.loc,long?{weekday:'long',day:'numeric',month:'long'}:{weekday:'short',day:'numeric',month:'short'})}catch(x){return d}};
const fm=l=>(l||[]).map(k=>F[k]||k.charAt(0).toUpperCase()+k.slice(1)).join(', ');
const call=async b=>{try{const r=await fetch('/api/play',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.assign({key:K,tok:S.tok||''},b))});return await r.json()}catch(x){return null}};
const msg=(t,more)=>{$.innerHTML=(more||'')+'<p class="msg">'+t+'</p>'},say=m=>{const b=document.getElementById('t');b.textContent=m;b.hidden=false;clearTimeout(say.h);say.h=setTimeout(()=>{b.hidden=true},3500)};
const night=(s,t,me)=>{const wh=[s.host?W.at+' '+e(s.host):'',e(fm(s.fmt))].filter(Boolean).join(' \\u00b7 '),inn=s.yes.map(e).concat(s.st==='ok'?[W.you]:[]);
return '<section class="n'+(s.off?' off':'')+'"><h3>'+e(s.cn||cap(day(s.d,1)))+'</h3><p class="when">'+(s.cn?e(cap(day(s.d)))+' \\u00b7 ':'')+s.f+'\\u2013'+s.t+(wh?' \\u00b7 '+wh:'')+'</p>'+(s.note?'<p class="note">\\u201c'+e(s.note)+'\\u201d</p>':'')+'<p class="who">'+W.inn+': '+inn.join(', ')+'</p>'
+(s.res?'<div class="res"><h2>'+W.res+'</h2>'+s.res.map(r=>{const w=r.pl.find(p=>p.w);return '<div class="row"><span><b>'+(w?e(w.n)+' '+W.wins:W.nowin)+'</b><small>'+e(r.pl.map(p=>p.n+(p.d?' ('+p.d+')':'')).join(', '))+'</small></span>'+(r.min?'<i>'+r.min+' min</i>':'')+'</div>'}).join('')+'</div>':'')
+(s.off?'<p class="who">'+W.offd+'</p>':s.d<t||!me?'':'<input data-m="'+s.id+'" maxlength="300" autocomplete="off" placeholder="'+W.note+'" value="'+e(M[s.id]!=null?M[s.id]:s.msg)+'"><div class="g"><button data-ans="'+s.id+'" data-ok="0"'+(s.st==='no'?' class="sel"':'')+'>'+(s.st==='no'?W.isno:W.no)+'</button><button data-ans="'+s.id+'" data-ok="1" class="'+(s.st==='ok'?'sel':'on')+'">'+(s.st==='ok'?W.isin:W.join)+'</button></div>')+'</section>'};
const draw=()=>{const j=V;if(!j)return;const t=today(),me=ren?null:j.me,top=$.scrollTop;if(!D.d||D.d<t)D.d='';
const ns=j.ses.filter(s=>s.d>=t||s.st==='ok').sort((a,b)=>a.d<b.d?-1:a.d>b.d?1:a.f<b.f?-1:1),all={};
j.days.forEach(x=>{if(x.d>=t)(all[x.d]=all[x.d]||{}).o=x});j.mine.forEach(x=>{if(x.d>=t)(all[x.d]=all[x.d]||{}).m=x});
const rows=Object.keys(all).sort().map(d=>{const a=all[d];return '<div class="row"><span><b>'+e(cap(day(d)))+'</b>'+(a.o?'<small>'+e(j.by)+' '+a.o.f+'\\u2013'+a.o.t+(a.o.fmt.length?' \\u00b7 '+e(fm(a.o.fmt)):'')+'</small>':'')+(a.m?'<small class="me">'+W.You+' '+a.m.f+'\\u2013'+a.m.t+'</small>':'')+'</span>'+(!me?'':a.m?'<button class="x" data-del="'+d+'" aria-label="'+W.del+'">\\u00d7</button>':'<button data-too="'+d+'">'+W.too+'</button>')+'</div>'}).join('');
const nights=ns.length?'<div class="nts">'+ns.map(s=>night(s,t,me)).join('')+'</div>':'';
const days=rows||me?'<section><h2>'+(me?W.days:e(j.by))+'</h2>'+(rows||'<p class="who" style="margin:0">'+W.none+'</p>')+(me?'<div class="add"><label>'+W.date+'<input type="date" id="ad" min="'+t+'" value="'+D.d+'"></label><label>'+W.from+'<input type="time" id="af" value="'+D.f+'"></label><label>'+W.to+'<input type="time" id="at" value="'+D.t+'"></label></div><div class="g3"><button data-pre="13:00,17:30">'+W.noon+'</button><button data-pre="19:00,23:00">'+W.eve+'</button><button class="on" data-add="1">'+W.ican+'</button></div>':'')+'</section>':'';
const acc='<section class="acc"><b>'+W.app+'</b><small>'+W.appSub+'</small><a class="b on" href="/d/'+e(j.pid)+'">'+W.acct+'</a>'+W.acctWhy+'</section>';
const ask='<section><h2>'+W.who+'</h2><div class="nm"><input id="nn" maxlength="30" autocomplete="given-name" placeholder="'+W.name+'" value="'+e((j.me&&j.me.n)||S.n||'')+'"><button class="on" data-hello="1">'+W.go+'</button></div></section>';
$.innerHTML=me?nights+days+acc+'<div class="lk"><button class="t" data-ren="1">'+W.ren+'</button><button class="t" data-bye="1">'+(sure?W.sure:W.bye)+'</button></div><p class="sub">'+W.hi+' '+e(me.n)+'</p><h1>'+W.with+' '+e(j.by)+'</h1>'
:ask+nights+days+acc+'<p class="sub">'+W.whoSub+'</p><h1>'+W.with+' '+e(j.by)+'</h1>';
$.scrollTop=first?0:top;first=0};
const take=(j,quiet)=>{if(!j){if(!quiet)say(W.off);return false}if(j.bye){S={};keep();V=null;msg(W.byed,'<button class="on" data-again="1">'+W.again+'</button>');return false}
if(!j.ok){if(j.error==='gone'){V=null;msg(W.gone);return false}if(j.error==='who'){S.tok='';keep();load();return false}if(!quiet)say(j.error==='limit'?W.limit:j.error==='full'?W.full:j.error==='off'?W.offd:j.error==='past'?W.past:W.off);return false}
if(j.tok){S.tok=j.tok;keep()}if(j.me){S.n=j.me.n;keep()}V=j;draw();return true};
const load=async quiet=>{const j=await call({op:'get'});if(!j&&!V&&!quiet)return msg(W.off);take(j,quiet||!!V)};
const act=async(b,body,done)=>{b.disabled=true;const j=await call(body);if(take(j)&&done)done();else if(b.isConnected)b.disabled=false};
$.addEventListener('input',x=>{const i=x.target;if(i.id==='ad')D.d=i.value;else if(i.id==='af')D.f=i.value||D.f;else if(i.id==='at')D.t=i.value||D.t;else if(i.dataset.m)M[i.dataset.m]=i.value});
$.addEventListener('keydown',x=>{if(x.key==='Enter'&&x.target.id==='nn'){x.preventDefault();$.querySelector('[data-hello]').click()}});
$.addEventListener('click',x=>{const b=x.target.closest('button');if(!b||b.disabled)return;const d=b.dataset;if(!d.bye&&sure){sure=0}
if(d.again){first=1;load();return}
if(d.hello){const n=document.getElementById('nn').value.trim();if(!n){document.getElementById('nn').focus();return}ren=0;act(b,{op:'hello',n});return}
if(d.ren){ren=1;draw();const i=document.getElementById('nn');if(i)i.focus();return}
if(d.bye){if(!sure){sure=1;b.textContent=W.sure;return}sure=0;act(b,{op:'bye'});return}
if(d.ans){const id=d.ans,ok=d.ok==='1',s=V.ses.find(y=>y.id===id);act(b,{op:'ans',id,ok:ok?1:0,msg:(M[id]!=null?M[id]:(s&&s.msg)||'').trim()},()=>{delete M[id];say(ok?W.isin:W.isno)});return}
if(d.too){const o=V.days.find(y=>y.d===d.too);if(o)act(b,{op:'set',days:[o.d],f:o.f,t:o.t},()=>say(W.saved));return}
if(d.del){act(b,{op:'del',days:[d.del]});return}
if(d.pre){const p=d.pre.split(',');D.f=p[0];D.t=p[1];document.getElementById('af').value=D.f;document.getElementById('at').value=D.t;return}
if(d.add){if(!D.d){say(W.pick);const i=document.getElementById('ad');if(i){i.focus();try{i.showPicker()}catch(z){}}return}if(D.f===D.t){say(W.same);return}const dd=D.d;act(b,{op:'set',days:[dd],f:D.f,t:D.t},()=>{D.d='';draw();say(W.saved)});return}});
const idle=()=>!document.hidden&&K&&V&&!sure&&!ren&&!/^(INPUT|SELECT)$/.test((document.activeElement||{}).tagName||'');
if(K)load();else msg(W.gone);document.addEventListener('visibilitychange',()=>{if(idle())load(1)});setInterval(()=>{if(idle())load(1)},60000)})()</script></body></html>`;
  return new Response(req.method === 'HEAD' ? null : html, { headers: pageHeaders(N, { 'cache-control': 'no-store' }) });
}
