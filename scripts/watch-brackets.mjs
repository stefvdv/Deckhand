/* Deckhand 3.38: a weekly look at Wizards of the Coast's Commander pages.
   The bracket limits (how many Game Changers, which fast mana) are written
   in articles, not in data a program can read, so the app does not follow
   them by itself. This robot only NOTICES a change: it keeps a fingerprint
   of every sentence about brackets / Game Changers on the Commander format
   page and the list of bracket articles in the news, and when either moves
   it stamps changedAt in brackets-watch.json. The maker panel then says
   "check the brackets"; the maker adjusts the limits there, live.
   Usage: node scripts/watch-brackets.mjs data/brackets-watch.json */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const OUT = process.argv[2] || 'data/brackets-watch.json';
const PAGES = [
  { id: 'format', url: 'https://magic.wizards.com/en/formats/commander', kind: 'text' },
  { id: 'news', url: 'https://magic.wizards.com/en/news', kind: 'links' },
  { id: 'announcements', url: 'https://magic.wizards.com/en/news/announcements', kind: 'links' }
];
const UA = 'Deckhand-bracket-watch/1.0 (+github.com/stefvdv/Deckhand)';
const sha = (s)=>createHash('sha256').update(s).digest('hex').slice(0, 16);

export function bracketSentences(html){
  const text = String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'")
    .replace(/\s+/g, ' ');
  return [...new Set(text.split(/(?<=[.!?])\s+/).map(s=>s.trim())
    .filter(s=>s.length > 20 && s.length < 600 && /bracket|game changer/i.test(s)))].sort();
}
export function bracketLinks(html){
  const out = new Set();
  for(const m of String(html || '').matchAll(/href="([^"]+)"/gi)){
    const h = m[1];
    if(/bracket|game-changer/i.test(h)) out.add(h.replace(/^https?:\/\/magic\.wizards\.com/, '').split('#')[0]);
  }
  return [...out].sort();
}

async function main(){
  let prev = {}; try{ prev = JSON.parse(readFileSync(OUT, 'utf8')); }catch(e){}
  const prevPages = Object.fromEntries((prev.pages || []).map(p=>[p.id, p]));
  const pages = [], changes = [];
  for(const p of PAGES){
    let html = '';
    try{
      const r = await fetch(p.url, { headers: { 'user-agent': UA, 'accept': 'text/html' } });
      if(!r.ok) throw new Error('http ' + r.status);
      html = await r.text();
    }catch(e){ console.log(`${p.id}: not reached (${e.message}) -- kept as it was`); if(prevPages[p.id]) pages.push(Object.assign({}, prevPages[p.id], { ok: false })); continue; }
    const items = p.kind === 'text' ? bracketSentences(html) : bracketLinks(html);
    const hash = sha(items.join('\n'));
    const was = prevPages[p.id];
    console.log(`${p.id}: ${items.length} ${p.kind === 'text' ? 'sentences' : 'links'} about brackets, fingerprint ${hash}${was ? (was.hash === hash ? ' (same)' : ' (CHANGED, was ' + was.hash + ')') : ' (first look)'}`);
    if(p.kind === 'links' && items.length) console.log('  ' + items.slice(0, 12).join('\n  '));
    const entry = { id: p.id, url: p.url, ok: true, hash, n: items.length };
    if(p.kind === 'links') entry.links = items.slice(0, 60);
    if(was && was.hash && was.hash !== hash && items.length){
      const fresh = p.kind === 'links' ? items.filter(x=>!(was.links || []).includes(x)) : [];
      changes.push({ id: p.id, url: p.url, fresh: fresh.slice(0, 10) });
    }
    pages.push(entry);
  }
  const now = new Date().toISOString();
  const out = { checkedAt: now, changedAt: changes.length ? now : (prev.changedAt || null), changes: changes.length ? changes : (prev.changes || []), pages };
  writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
  console.log(changes.length ? `Changed: ${changes.map(c=>c.id).join(', ')}` : 'No change.');
}
if(import.meta.url === `file://${process.argv[1]}`) main().catch(e=>{ console.error(e); process.exit(1); });
