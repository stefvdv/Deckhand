/* Kern: de life counter opent, levens gaan omlaag en omhoog, opnieuw beginnen zet terug. */
require('./_base')(async (p, ok)=>{
  // a real tap, like a player: the browser only keeps back steps made after a touch
  const tab = await p.$$('[data-page="life"]'); let tapped = false;
  for(const t of tab){ if(await t.isVisible()){ await t.click(); tapped = true; break; } }
  if(!tapped) await p.evaluate(()=>openLifeOverlay());
  await p.waitForTimeout(900);
  ok('life counter open', await p.evaluate(()=>!!state.lifeOpen && document.querySelectorAll('.life-cell').length >= 2));
  const start = await p.evaluate(()=>ensureLifePlayers()[0].life);   // (the start sheet may be up: levels change underneath all the same)
  await p.evaluate(()=>{ adjustLifeField(0, 'life', -3); adjustLifeField(1, 'life', 2); });
  await p.waitForTimeout(400);
  const v = await p.evaluate(()=>ensureLifePlayers().slice(0, 2).map(x=>x.life));
  ok('levens veranderen', v[0] === start - 3 && v[1] === start + 2, { start, v });
  // first back closes the start sheet (players, starting life) if it is up, the next one the counter
  if(await p.evaluate(()=>!!state.modal)){ await p.goBack().catch(()=>{}); await p.waitForTimeout(600);
    ok('eerst terug sluit het startvenster', await p.evaluate(()=>!state.modal && state.lifeOpen)); }
  await p.goBack().catch(()=>{}); await p.waitForTimeout(700);
  ok('terug sluit de life counter', await p.evaluate(()=>!state.lifeOpen));
  await p.evaluate(()=>{ openLifeOverlay(); doRestartLife(); }); await p.waitForTimeout(700);
  ok('opnieuw beginnen zet terug', await p.evaluate((s)=>ensureLifePlayers().every(x=>x.life === s), start));
});
