/* Kern: andere versie kiezen werkt zonder Scryfall, uit de lijst op de telefoon. */
require('./_base')(async (p, ok)=>{
  await p.evaluate(async ()=>{
    const txt = '@tst\tTest Set\n@old\tOld Set\ncore card 0\tcccccccc-0000-0000-0000-000000000000,tst,0,20200101,0.10,,c,n;aaaaaaaa-0000-0000-0000-000000000001,old,5,19990101,2.50,,r,nf\n' + 'x'.repeat(2000);
    await bulkKvSet('prints', txt); await bulkKvSet('printsMeta', { sha: 'core', t: Date.now() }); _lp = null; _lpLoadP = null;
    getDeck('core').cards[0].id = 'cccccccc-0000-0000-0000-000000000000';
    openDeck('core');
  });
  await p.waitForTimeout(700);
  await p.evaluate(()=>{ const d = getDeck('core'); openPrintingPicker(d, d.cards[0], 'main', 0); });
  await p.waitForSelector('#ppList .ta-tile', { timeout: 6000 }).catch(()=>{});
  const n = await p.evaluate(()=>document.querySelectorAll('#ppList .ta-tile').length);
  ok('twee versies zonder internet', n === 2, n);
  const i = await p.evaluate(()=>[...document.querySelectorAll('#ppList .pp-wrap')].findIndex(w=>/Old Set|OLD/.test(w.innerText)));
  await p.click(`#ppList .pp-wrap:nth-child(${i + 1}) .ta-tile`);
  await p.waitForTimeout(900);
  ok('gekozen versie staat in het deck', await p.evaluate(()=>getDeck('core').cards.some(c=>c.name === 'Core Card 0' && c.set === 'old')));
  ok('venster dicht', await p.evaluate(()=>!document.getElementById('printOverlay')));
});
