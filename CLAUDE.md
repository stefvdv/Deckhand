# Deckhand — werkafspraken voor Claude

Deckhand is een MTG-deckbuilder. Het is een PWA die vooral bestaat uit `index.html` (alle app-code in één bestand) en `sw.js` (de service worker), met daarnaast `version.json`, de servercode in `worker/` (Cloudflare Worker; die gebruikt ook `netlify/functions/judge.mjs` voor de AI-judge) en de Android-app in `deckhand-android.zip`.

- **Live zetten:** elke push naar `main` gaat via Cloudflare meteen live (deckhand.stefvandervelden.workers.dev). Het oude Netlify-adres stuurt door naar dit adres.
- **Testen:** de maker test alleen op Android (Fairphone) en soms op een pc. Zijn screenshots en video's zijn de waarheid.
- **Taal:** schrijf aan de maker in kort, gewoon Nederlands, zonder vakjargon. De maker is geen programmeur.

---

## 1. PUSHEN — de belangrijkste regel

**Wat de maker vraagt, bouw je en push je meteen naar `main`. Je vraagt niet eerst om goedkeuring.**

Zo gaat elke update:

1. De maker vraagt iets: een bug, een wens of een screenshot.
2. Je bouwt het. Daarbij hoort ook de versieverhoging (zie §3) en `node deckhand-check.js`, met als uitslag **"Alles GOED"**. Bij een "FOUT" push je niet: eerst repareren.
3. Pushen:
   - `git fetch`, en controleer dat `origin/main` niet veranderd is sinds je begon. Is hij wel veranderd, stop dan en vertel het de maker. Overschrijf nooit zijn werk.
   - Daarna één commit met de bestanden (normaal: `index.html`, `sw.js`, `version.json`) en een gewone `git push` naar `main`. Commitbericht bijvoorbeeld `Deckhand 1.74 — <korte samenvatting>`.
4. Je bericht aan de maker zegt kort dat het gepusht is, met de commit-link, en bevat:
   - wat er veranderd is, in gewone taal;
   - de bottom-up check (§5);
   - de changelog-bullets in EN en NL.
   Geen uitleg over de pushregels en geen vraag om goedkeuring. Cloudflare zet het daarna binnen een paar minuten live.
5. Na de push draait op GitHub automatisch de controle (`check.yml`). Wacht tot die klaar is en meld in je bericht dat hij groen is. Is hij rood: repareren en opnieuw pushen.

Dit doe je nooit:
- force-pushen of de geschiedenis herschrijven;
- branches of bestanden verwijderen;
- andere bestanden aanraken dan de drie hierboven zonder de maker z’n akkoord (ook `CLAUDE.md`, `deckhand-check.js` en `netlify/`). Uitzondering: `worker/` (de servercode) en `deckhand-android.zip` (de Android-app) mag je aanpassen als een wens daarom vraagt. Noem het dan in je bericht aan de maker;
- iets doen zonder dat de maker erom vraagt;
- geplande taken maken zonder dat de maker erom vraagt.

Eén release per antwoord: één versieverhoging, ook als er meerdere fixes in zitten.

---

## 2. Wijzigingen maken

- **Edits via Python-patches** met string-vervanging. Elke vervanging krijgt eerst `assert s.count(anker) == 1`; vervang nooit blind.
- Patch-scripts horen niet in de repo. Zet ze in een tijdelijke map buiten de repo en gebruik paden ten opzichte van de repo-root.
- Lees altijd de **huidige** `index.html` in de repo. Werk nooit vanuit een herinnerde versie. Kijk eerst naar `APP_VERSION`.
- Voordat je iets in een bestaande container zet: lees eerst de CSS van díe container (flex-richting, scrollgedrag). Leid dat nooit af uit code in de buurt.
- Meet in de browser (Playwright, 412px breed) in plaats van te redeneren over cascade of volgorde. De sandbox kan Scryfall en EDHREC meestal niet bereiken; test dan met mocks.

---

## 3. Versie en changelog (elke release)

- **Versievorm `major.minor`** (1.73 → 1.74; een grote update gaat naar 2.0). Een derde getal bestaat niet.
- **In lockstep:**
  - `APP_VERSION = 'X.Y'` in index.html;
  - `const VERSION = 'admiral-vX.Y'` in sw.js;
  - `"version": "X.Y"` in version.json.
- **`APP_DATE`** wordt de datum van vandaag (JJJJ-MM-DD).
- **Changelog, cumulatief:**
  1. Zet de vorige `CHANGELOG_NOTES` als nieuw item **bovenaan** `CHANGELOG_HISTORY`: `{ v: '<vorige>', d: '<datum>', en: [...], nl: [...] }`.
  2. Schrijf de nieuwe `CHANGELOG_NOTES` in EN en NL.
  3. Elke bullet heeft **maximaal 40 tekens** en noemt alleen wat de speler merkt. Geen uitleg en geen techniek; de uitleg hoort in je bericht aan de maker.
- **`version.json`** bevat dezelfde notities als `CHANGELOG_NOTES`:
  `{ "version": "X.Y", "date": "JJJJ-MM-DD", "notes": { "en": [...], "nl": [...] } }`.
  Het bestand wordt meegecommit. Stuur de maker nooit een .json-bestand om te downloaden; zijn telefoon blijft daarop hangen.
- **Rondleiding (`tourSteps()`) en Over Deckhand (`aboutHtml()`):** alleen aanpassen bij een echt nieuwe, grote feature, altijd in EN én NL. Haal wel een zin weg die niet meer klopt.

---

## 4. Vaste regels van de app

- **Naam en e-mailadres van de maker** staan nergens in de repository: niet in de code, niet in teksten en niet in commits. Feedback gaat via de server (`MAIL_TO` is een geheim bij Cloudflare). De check controleert dit voor de app.
- **Opslag.** Het voorvoegsel `admiral_app:` is onaantastbaar. Bestaande sleutels hernoem je nooit.
- **Scryfall.** De wachtrij is strikt serieel (`sfFetch`, ongeveer 80 ms tussen verzoeken, een hoge en een lage prioriteit). Voer nooit twee lanen tegelijk in. Alle POSTs naar `/cards/collection` gaan via `postWithTimeout` (6 s).
- **Eén app, veel formats.** Elk deck heeft een format; legaliteit gaat per kaart via Scryfall. Alleen Admiral heeft een eigen banlijst en regels (format.txt).
- **Similar = Budget.** Budget Alternatives is Similar cards met een prijsgrens. Een wijziging aan Similar geldt ook voor Budget (`SIM_POINTS`), tenzij de maker iets anders zegt.
- **Kleurenwet.**
  - Per kleurencombinatie zijn er zeven kleuren: main, main licht, main donker, sub, sub licht, sub donker en goud (vlak).
  - Gebruik geen nieuwe kleuren. Geen donker op donker en geen licht op licht.
  - Pas altijd de tekst of het icoon aan, nooit de achtergrond.
- **APK.** De Android-app komt uit `deckhand-android.zip`, en een GitHub-actie bouwt `Deckhand.apk`. Bij een nieuwe APK is de volgorde: eerst de zip, dan wachten tot de build groen is, en pas daarna index.html met `APK_LATEST`.

---

## 5. Bottom-up — controleer dit bij ELKE nieuwe of verplaatste UI

De hele app is onderaan verankerd:
- de navigatiebalk staat onderaan;
- pagina's openen aan de voet;
- inhoud scrolt omhoog;
- filterpanelen zijn drop-up sheets;
- de volgorde van secties is omgedraaid.

Controleer alle vier, en **schrijf de controle in je bericht aan de maker**:

1. **Markup-volgorde.** In een `column-reverse`-container staat wat als eerste in de DOM staat aan de VOET. De belangrijkste inhoud schrijf je dus als eerste.
2. **JS-invoeging.** `appendChild` op een omgedraaide container komt visueel BOVENAAN terecht. Om aan de voet te komen gebruik je `insertBefore(el, parent.firstChild)`. Controleer altijd eerst de flex-richting.
3. **Viewport.** Een paneel, pagina of menu dat opengaat, laat de ONDERKANT zien (`scrollToPageFoot()` of iets vergelijkbaars).
4. **Spacers en kopieën.** Een onzichtbare spacer of ghost-element met een bestaande class erft die marges, bijvoorbeeld `margin-top:auto`. Geef ze expliciete marges.

---

## 6. Controleren vóór je pusht

```
node deckhand-check.js
```

Dit script controleert:
- `node --check` op het app-script in index.html en op sw.js;
- de versies in lockstep, plus de vorm `major.minor`;
- dat er geen e-mailadres van de maker in de app staat;
- de changelog: max 40 tekens per bullet, EN en NL, version.json gelijk aan `CHANGELOG_NOTES`, de historie bijgewerkt;
- de browsertests (Playwright, telefoonformaat, offline), elk met de uitslag n/n.

Bij **elke "FOUT": niet pushen.** Eerst repareren.

Kunnen de browsertests niet draaien omdat Playwright of Chromium ontbreekt? Probeer dan:
```
npm i --no-save playwright && npx playwright install chromium
```
Lukt dat ook niet, zeg het de maker dan eerlijk en vraag of hij toch wil pushen.

---

## 7. Vaste afspraken uit eerdere gesprekken

- **Consistent blijven.** Vraagt de maker een verandering (bijv. aantal kaartkolommen, een live-lijst met prijs, pijltjes in een lijst), kijk dan zelf of dezelfde verandering op vergelijkbare plekken hoort. Doe het waar het duidelijk hetzelfde is, en stel de twijfelgevallen voor in je bericht. De maker wil dit niet zelf hoeven vragen.
- **Servercode en Android-app** (`worker/`, `deckhand-android.zip`): mogen aangepast worden, zie §1. Bij een nieuwe Android-app geldt de APK-volgorde uit §4.
- **Scanner, bindervel (3x3):** draait op de basis van versie 4.28, de laatste die bij de maker werkte. Bouw voorzichtig verder vanaf daar. Gedraaide kaarten (split, fuse) worden met de hand toegevoegd; de app leest geen gedraaide beelden meer (vanaf Android-app 2.5).
- **AI-judge:** Gemini en Groq zijn weg; alleen Claude.
- **Pc-versie:** overal 6 kaarten per rij (op een smaller scherm minder, nooit kleinere kaarten). Tabbladen (Similar, Recommendations, Add a card enz.) openen van rechts. Rechtsklik op een lege plek = terug; rechtsklik sluit eerst wat open staat. Dubbelklik of de muis ingedrukt houden = lang indrukken.
- **Live-lijsten** (elke lijst die meezoekt terwijl je typt): de prijs rechts naast elke naam; bij 2 of minder treffers de kaart zelf, met prijs; op de pc pijltjes, Enter en Escape.
- **Uitleg in de app:** liever een i-knopje dan lange teksten. Houd teksten kort.
- **Makerspaneel:** alles wat verborgen is of alleen voor de maker bedoeld, komt in het makerspaneel. Het paneel hoort bij de maker z’n profiel (ook op zijn gesynchroniseerde pc).
- **Opslag:** de meeste gegevens in de grote opslag (IndexedDB); in de kleine opslag (localStorage) alleen wat echt nodig is.
- **Scryfall zo weinig mogelijk:** eerst de kaartendatabase op het toestel. Wat niet verandert (tegelplaatjes, legaliteit van oude sets) één keer ophalen of hooguit één keer per week, en onthouden.
- **Admiral:** een kaart is legaal als er ooit een printing in Standard of de voorganger (Type 2) zat, ook als de gebruikte printing een latere herdruk is. In Admiral bestaan geen Game Changers: toon daar nergens dat teken.
- **Meldingen** (in de app en push): zeggen per soort waar ze over gaan, en een tik opent de juiste plek in de app.
- **Definities** (door de maker bevestigd; houd je eraan bij alles wat je bouwt):
  - **In gebruik:** een exemplaar dat in een main deck zit, de commander meegerekend. Maybeboard en sideboard tellen niet.
  - **Want:** een kaart die vaker in de main decks zit dan in de collectie, welke printing ook. Bij de Wants-map (lang indrukken) kiest de speler of alle decks meetellen of alleen decks met een ster.
  - **Gebruikt collectie:** een schakelaar op een deck of zijn map, standaard uit. Staat hij ergens aan, dan tellen alleen decks waar hij aan staat mee voor In gebruik, Wants, de tekens op kaarten, de verkooplijst en wat een vriend als vrij ziet. Staat hij nergens aan, dan telt elk deck mee. In de code: `deckHoldsCopies()`.
  - **Over:** wat je hebt, min wat in gebruik, beloofd of uitgeleend is. Alleen dat komt op de verkooplijst.
  - **Beloofd:** een exemplaar in een verstuurd of geaccepteerd ruilverzoek.
  - **Bewaard deck van een ander:** telt niet mee voor Wants en niet als in gebruik.
  - **Prijs:** de laagste prijs van de kaart, tenzij een printing gekozen is (dan die) of de kaart in de collectie zit (dan de printing die je hebt). In de code: `defEur()`.
  - **Nieuw scherm:** twee kolommen op de telefoon, iconen in plaats van tekst, uitleg achter een i-knopje.
- **Testscripts** die je tijdens het werk maakt, staan alleen in een tijdelijke map en verdwijnen met de sessie. De vaste tests staan in `tests/core/` en in `deckhand-check.js`.

---

## 8. Over deze werkwijze

- De projectdocumenten in claude.ai (project "A&C MTG") zijn de uitgebreide achtergrond. Dit bestand vat de regels samen voor Claude Code-sessies.
- Ook dit bestand en `deckhand-check.js` komen online, omdat ze in de repo-root staan. Er staat niets geheims in.
