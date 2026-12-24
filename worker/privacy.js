/* Deckhand 4.77: the privacy statement, at /api/privacy (?l=nl or ?l=en).
   Google asks for it before anyone may sign in with a Google account. Keep it
   true: what the server stores is in accounts.js, sync.js, profiles.js,
   decks.js, wants.js, errors.js, maker.js, mail.js and the AI judge. */
const DATE = { nl: '25 december 2026', en: '25 December 2026' };
const T = {
  nl: { title: 'Privacy bij Deckhand', other: 'Read this in English', back: 'Naar Deckhand', date: 'Bijgewerkt op ',
    lead: 'Deckhand is een gratis hobby-app om Magic-decks te bouwen. Er is geen reclame, en je gegevens worden niet verkocht of gebruikt om je te volgen.',
    parts: [
      ['Zonder account', ['Je decks, collectie en instellingen staan op je eigen toestel.', 'Eén keer per dag meldt de app een willekeurig toestelnummer, om te tellen hoeveel mensen Deckhand gebruiken.', 'Gaat er iets fout in de app, dan stuurt hij de foutmelding, de appversie en het soort toestel. Geen naam en geen decks.']],
      ['Inloggen met Google', ['Google geeft Deckhand je naam, je e-mailadres en een vast nummer voor jouw account. Deckhand vraagt niets anders: geen toegang tot je mail, contacten, Drive of agenda.', 'Die drie gegevens dienen alleen om je te herkennen als je inlogt, en je naam om je aan je vrienden te laten zien. Je vrienden zien nooit je e-mailadres.', 'Deckhand krijgt je Google-wachtwoord nooit te zien.']],
      ['Wat er bij je account hoort', ['Een kopie van je decks, collectie, mappen, tags en instellingen, zodat al je toestellen gelijk blijven.', 'Je profiel, vrienden, speelgroepen, likes, reacties en ruilvoorstellen.', 'Wat je zelf op Openbaar zet of met een link deelt, is te zien voor wie je code of link heeft.']],
      ['Wie de gegevens verwerkt', ['Cloudflare bewaart alles en draait de site.', 'Google regelt het inloggen.', 'Resend verstuurt de mail als je feedback stuurt of een uitnodiging aanvraagt.', 'Anthropic beantwoordt vragen aan de AI-judge. Je naam en account gaan niet mee. Antwoorden worden bewaard, zodat dezelfde vraag niet twee keer hoeft.', 'Kaartgegevens komen van Scryfall, EDHREC, Commander Spellbook en jsDelivr. Die zien je internetadres, zoals elke website.', 'Aan anderen worden je gegevens niet gegeven.']],
      ['Bewaren en verwijderen', ['Je gegevens blijven staan zolang je account bestaat.', 'In Extra’s → Account → Account verwijderen wis je je account, profiel, vrienden en de kopie van je decks en collectie meteen.', 'Decks die je los met een link deelde, haal je weg met Stop met delen. Reacties die je bij anderen schreef, blijven staan.', 'Je kunt Deckhand ook intrekken bij Google, op myaccount.google.com/connections.', 'Om misbruik tegen te gaan telt de site per dag hoe vaak een internetadres iets opvraagt. Daarvan wordt alleen een onherkenbare code bewaard.']],
      ['Vragen', ['Stuur een bericht via Over Deckhand → Stuur feedback in de app. Je kunt ook vragen wat er van je bewaard wordt, of om het te laten aanpassen of wissen.', 'De code is openbaar: github.com/stefvdv/Deckhand.']]
    ] },
  en: { title: 'Privacy at Deckhand', other: 'Lees dit in het Nederlands', back: 'To Deckhand', date: 'Updated on ',
    lead: 'Deckhand is a free hobby app for building Magic decks. There are no ads, and your data is not sold or used to track you.',
    parts: [
      ['Without an account', ['Your decks, collection and settings live on your own device.', 'Once a day the app reports a random device number, to count how many people use Deckhand.', 'When something goes wrong in the app, it sends the error message, the app version and the kind of device. No name and no decks.']],
      ['Signing in with Google', ['Google gives Deckhand your name, your email address and a fixed number for your account. Deckhand asks for nothing else: no access to your mail, contacts, Drive or calendar.', 'Those three are only used to recognise you when you sign in, and your name to show you to your friends. Your friends never see your email address.', 'Deckhand never sees your Google password.']],
      ['What belongs to your account', ['A copy of your decks, collection, binders, tags and settings, so all your devices stay the same.', 'Your profile, friends, playgroups, likes, comments and trade offers.', 'What you set to Public or share with a link can be seen by whoever has your code or link.']],
      ['Who handles the data', ['Cloudflare stores everything and runs the site.', 'Google takes care of signing in.', 'Resend sends the mail when you send feedback or ask for an invite.', 'Anthropic answers questions to the AI judge. Your name and account are not sent along. Answers are kept, so the same question need not be asked twice.', 'Card data comes from Scryfall, EDHREC, Commander Spellbook and jsDelivr. They see your internet address, as every website does.', 'Your data is not given to anyone else.']],
      ['Keeping and deleting', ['Your data stays for as long as your account exists.', 'Extras → Account → Delete account wipes your account, profile, friends and the copy of your decks and collection at once.', 'Decks you shared separately with a link are removed with Stop sharing. Comments you wrote on other people’s decks stay.', 'You can also withdraw Deckhand’s access at Google, at myaccount.google.com/connections.', 'To prevent abuse the site counts per day how often an internet address asks for something. Only an unrecognisable code of it is kept.']],
      ['Questions', ['Send a message through About Deckhand → Send feedback in the app. You can also ask what is kept about you, or to have it changed or deleted.', 'The code is public: github.com/stefvdv/Deckhand.']]
    ] }
};
export function privacyPage(req){
  if(req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405 });
  const q = new URL(req.url).searchParams.get('l');
  const l = q === 'nl' || q === 'en' ? q : /^nl/i.test(req.headers.get('accept-language') || '') ? 'nl' : 'en', t = T[l];
  const html = `<!doctype html><html lang="${l}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t.title}</title>
<style>body{margin:0;background:#0f1b26;color:#e6edf3;font:17px/1.6 system-ui,sans-serif}main{max-width:42rem;margin:0 auto;padding:32px 20px 64px}h1{font-size:28px;line-height:1.25;margin:0 0 12px}h2{font-size:19px;margin:28px 0 6px}ul{margin:0;padding-left:20px}li{margin:6px 0}a{color:inherit}.d{opacity:.75;font-size:15px}nav{display:flex;gap:20px;flex-wrap:wrap;margin-top:32px}nav a{padding:8px 0}</style></head>
<body><main><h1>${t.title}</h1><p>${t.lead}</p>${t.parts.map(([h, li])=>`<h2>${h}</h2><ul>${li.map(x=>`<li>${x}</li>`).join('')}</ul>`).join('')}
<p class="d">${t.date}${DATE[l]}.</p><nav><a href="/">${t.back}</a><a href="?l=${l === 'nl' ? 'en' : 'nl'}">${t.other}</a></nav></main></body></html>`;
  return new Response(req.method === 'HEAD' ? null : html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300', vary: 'accept-language',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" } });
}
