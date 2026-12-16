/* Kern: de playtester (deckhand-playtest.js, los bestand) laadt en deelt 7 kaarten. */
require('./_base')(async (p, ok)=>{
  ok('los bestand geladen', await p.evaluate(()=>typeof openPlaytest === 'function'));
  await p.evaluate(()=>openPlaytest(getDeck('core'))); await p.waitForTimeout(800);
  ok('playtester opent met 7 kaarten', await p.evaluate(()=>document.querySelectorAll('#ptOverlay .pt-hand > *').length === 7), await p.evaluate(()=>document.querySelectorAll('#ptOverlay .pt-hand > *').length));
  await p.goBack().catch(()=>{}); await p.waitForTimeout(600);
  ok('terug sluit de playtester', await p.evaluate(()=>!document.getElementById('ptOverlay')));
});
