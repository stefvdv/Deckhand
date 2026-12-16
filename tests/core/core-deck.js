/* Kern: een deck openen, een kaart toevoegen, de teller klopt meteen, terug gaat terug. */
require('./_base')(async (p, ok)=>{
  await p.evaluate(()=>openDeck('core')); await p.waitForTimeout(900);
  ok('deck opent', await p.evaluate(()=>state.screen === 'decklist' && state.activeDeckId === 'core'), await p.evaluate(()=>state.screen));
  const n0 = await p.evaluate(()=>getDeck('core').cards.length);
  const added = await p.evaluate(()=>{ const d = getDeck('core'); return addCardToDeckValidated(d, __mk('Core Extra', 500), ()=>refreshDecklistBox(d)) ? 1 : 0; });
  await p.waitForTimeout(600);
  ok('kaart toegevoegd', added === 1 && await p.evaluate(()=>getDeck('core').cards.some(c=>c.name === 'Core Extra')));
  ok('aantal klopt', await p.evaluate(()=>getDeck('core').cards.length) === n0 + 1);
  ok('kaart meteen zichtbaar', await p.evaluate(()=>document.body.innerHTML.includes('Core Extra')));
  await p.goBack().catch(()=>{}); await p.waitForTimeout(900);
  ok('terug sluit het deck', await p.evaluate(()=>state.screen !== 'decklist'), await p.evaluate(()=>state.screen));
});
