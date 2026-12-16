/* Deckhand core tests: shared start-up. Run by deckhand-check.js (and so by
   the GitHub check on every push). Each test file exports nothing; it prints
   GOED / FOUT lines and "n/m" at the end, like the embedded tests. No line
   to the internet: Scryfall, EDHREC and the rest are cut off, so a test
   only passes when the app works on its own. */
const { chromium } = require(process.env.DH_PW || 'playwright');
module.exports = async function(fn, o){
  o = o || {};
  const R = []; const ok = (n, c, i)=>{ R.push(!!c); console.log((c ? 'GOED ' : 'FOUT ') + n + (i !== undefined ? '  ' + JSON.stringify(i).slice(0, 400) : '')); };
  const b = await chromium.launch(process.env.DH_CHROME ? { executablePath: process.env.DH_CHROME } : {});
  try{
    const c = await b.newContext(o.desk ? { viewport: { width: 1500, height: 900 }, serviceWorkers: 'block' } : { viewport: { width: 412, height: 860 }, serviceWorkers: 'block', hasTouch: true, isMobile: true });
    await c.route(/^https?:\/\/(?!127\.0\.0\.1)/, r=>r.abort());
    if(o.route) await c.route(/^https?:\/\/(?!127\.0\.0\.1)/, async r=>{ if(!(await o.route(r.request().url(), r))) await r.fallback(); });   // a test's own stand-in for Scryfall
    await c.addInitScript(()=>{ try{ localStorage.setItem('admiral_app:welcomed', '1'); localStorage.setItem('admiral_app:lang', 'nl'); localStorage.setItem('admiral_app:seenVersion', '9.9'); localStorage.setItem('admiral_app:nameAsked', '1'); localStorage.setItem('admiral_app:lastBackup', String(Date.now())); }catch(e){} });
    const p = await c.newPage(); const errs = []; p.on('pageerror', e=>errs.push(e.message));
    await p.goto('http://127.0.0.1:' + (process.env.DH_PORT || '8077') + '/'); try{ await p.click('#tourSkip', { timeout: 2500 }); }catch(e){}
    await p.waitForTimeout(1200);
    await p.evaluate(async ()=>{
      document.getElementById('changelogScrim')?.remove();
      const mk = (n, i, extra)=>Object.assign({ id: 'c' + i, oracle_id: 'o' + i, name: n, type_line: 'Creature — Elf', cmc: 2, mana_cost: '{1}{G}', colors: ['G'], color_identity: ['G'],
        legalities: { commander: 'legal' }, set: 'tst', set_name: 'Test Set', collector_number: String(i), rarity: 'common', prices: { eur: '0.10' }, image_uris: { small: 'x.png', normal: 'x.png' } }, extra || {});
      const lead = mk('Core Leader', 999, { type_line: 'Legendary Creature — Elf' });
      const cards = []; for(let i = 0; i < 40; i++) cards.push(mk('Core Card ' + i, i));
      const d = { id: 'core', name: 'Kerndeck', format: 'commander', admiral: lead, cards, maybeboard: [], tags: {}, updatedAt: Date.now() };
      state.decksIndex.push(d); await persistDeck(d);
      window.__mk = mk;
    });
    await p.mouse.click(5, 300);
    await fn(p, ok, errs);
    ok('geen JS-fouten', !errs.length, errs);
  }catch(e){ ok('test liep vast: ' + String(e && e.message || e).slice(0, 300), false); }
  console.log(R.filter(Boolean).length + '/' + R.length);
  await b.close();
};
