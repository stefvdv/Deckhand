/* Kern: een plakte lijst wordt kaarten; wat niet bestaat, blijft over en wordt gemeld. Scryfall is nagemaakt. */
const mk = (n, i)=>({ object: 'card', id: 'imp-' + i + '-0000-0000-0000-000000000000', oracle_id: 'oi' + i, name: n, type_line: 'Creature — Elf', cmc: 2, mana_cost: '{1}{G}', colors: ['G'], color_identity: ['G'],
  legalities: { commander: 'legal' }, games: ['paper'], set: 'tst', set_name: 'Test Set', collector_number: String(i), rarity: 'common', prices: { eur: '0.10' }, image_uris: { small: 'x.png', normal: 'x.png' } });
const KNOWN = ['Llanowar Elves', 'Elvish Mystic', 'Fyndhorn Elves'];
require('./_base')(async (p, ok)=>{
  const res = await p.evaluate(async ()=>{ const t0 = Date.now(); const r = await namesToLegalCards(['Llanowar Elves', 'Elvish Mystic', 'Fyndhorn Elves', 'Bestaat Niet']); return { names: (r.cards || r || []).map ? (r.cards || r).map(c=>c.name) : r, ms: Date.now() - t0, left: r && r.unresolved };  });
  const names = Array.isArray(res.names) ? res.names : [];
  ok('drie echte kaarten gevonden', KNOWN.every(n=>names.includes(n)), res);
  ok('verzonnen naam niet', !names.includes('Bestaat Niet'), names);
  ok('verzonnen naam gemeld als niet gevonden', JSON.stringify(res.left || []).includes('Bestaat Niet'), res.left);
}, { route: async (u, r)=>{
  if(/api\.scryfall\.com\/cards\/collection/.test(u) && r.request().method() === 'POST'){
    const ids = (JSON.parse(r.request().postData() || '{}').identifiers || []).map(x=>x.name);
    const data = [], not_found = [];
    ids.forEach((n, i)=>{ if(KNOWN.includes(n)) data.push(mk(n, KNOWN.indexOf(n))); else not_found.push({ name: n }); });
    await r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ object: 'list', data, not_found }) });
    return true;
  }
  return false;
}});
