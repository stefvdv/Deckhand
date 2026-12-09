/* Deckhand rules judge (1.33) — Netlify Functions 2.0 (ESM).

   The app sends: the question, the cards tagged with @ (oracle text and
   official rulings, from the phone's own card database) and the Comprehensive
   Rules that its local search found for the question. This function asks a
   free AI service to answer from THAT material only, and returns
     { ok, answer, reasoning, cites: ["603.2", ...], confident, provider, cached }.

   2.59: Claude Sonnet first (ANTHROPIC_API_KEY, paid per question, a few
   cents), then the free ones as reserve: Google Gemini (GEMINI_API_KEY),
   Groq (GROQ_API_KEY), Cerebras (CEREBRAS_API_KEY) -- each only when its key
   is set. When all of them fail the app falls back to its own rule search.

   Guards, because a public endpoint is a free AI for anyone who finds it:
   - size limits on everything that comes in;
   - JUDGE_DAILY (default 20) questions per device per day, and
     JUDGE_GLOBAL (default 800) for the whole app per day (Netlify Blobs);
   - the same question about the same cards comes from the cache, free.
   The rules text and system prompt live HERE, so a caller cannot change
   the instructions. */
import crypto from 'node:crypto';

const MAX_Q = 500, MAX_CARDS = 5, MAX_RULES = 40, MAX_RULE_CHARS = 18000, MAX_CARD_CHARS = 2500;

const GROQ_MODELS = ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile'];
// 1.16: Google Gemini first (GEMINI_API_KEY, free in Google AI Studio). Its
// own models in turn; GEMINI_MODEL (comma-separated) overrides the list.
export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-2.5-flash'];
const listOf = (v)=>String(v || '').split(',').map(x=>x.trim()).filter(Boolean);
const CEREBRAS_MODELS = ['gpt-oss-120b', 'llama-3.3-70b'];
// 2.59: Claude first. CLAUDE_MODEL overrides the model, CLAUDE_EFFORT the depth.
const CLAUDE_MODEL = 'claude-sonnet-5-5';
const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    answer: { type: 'string' },
    reasoning: { type: 'string' },
    cites: { type: 'array', items: { type: 'string' } },
    confident: { type: 'boolean' }
  },
  required: ['answer', 'reasoning', 'cites', 'confident'],
  additionalProperties: false
};

/* One question to Claude. Gives the JSON text, or throws with .status set. */
async function claudeChat(client, model, effort, sys, user){
  const msg = await client.messages.create({
    model, max_tokens: 16000,
    system: sys,
    messages: [{ role: 'user', content: user }],
    output_config: { effort, format: { type: 'json_schema', schema: REPLY_SCHEMA } }
  });
  // a declined request is not an answer: the free reserve takes over
  if(msg.stop_reason === 'refusal'){ const e = new Error('refusal'); e.status = 0; throw e; }
  return msg.content.filter(b=>b.type === 'text').map(b=>b.text).join('');
}

async function claudeClient(key){
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  // no retries and a firm wait, so the free reserve still gets its turn
  return new Anthropic({ apiKey: key, maxRetries: 0, timeout: 25000 });
}

export function systemPrompt(lang){
  const nl = lang === 'nl';
  return [
    'You are a certified Magic: The Gathering rules judge answering a player at the table.',
    'Use ONLY the Comprehensive Rules excerpts and card texts/rulings given in the user message. Do not rely on memory of other rules or cards.',
    'Card texts are the official Oracle text. Official rulings for a card outrank your own reading.',
    'Read every card text word for word. Words such as card, token, permanent, spell, creature and player have exact rules meanings (for example 108.2: a token is not a card). A trigger only happens when the event matches its wording exactly.',
    'Work it out in order: 1) what each card text says exactly, 2) what event happens in the question, 3) whether that event matches the wording, 4) the result.',
    'If the question names a card whose text is not given, say that you need that card and do not guess what it does.',
    'Cite the rule numbers you rely on (for example 603.2 or 702.19b). Only cite numbers that appear in the excerpts.',
    'If the excerpts do not settle the question, say so plainly, give your best reading and set "confident" to false.',
    nl ? 'Write the answer and reasoning in Dutch. Keep card names, rule numbers and quoted rule text in English.'
       : 'Write in English.',
    'Reply with ONE JSON object and nothing else:',
    '{"answer": "one or two sentences, starting with Yes, No, or the direct outcome",',
    ' "reasoning": "a short explanation, at most 150 words, quoting the key rule words",',
    ' "cites": ["rule numbers used"], "confident": true}'
  ].join('\n');
}

export function clean(body){
  const q = String(body && body.q || '').trim().slice(0, MAX_Q);
  const lang = body && body.lang === 'nl' ? 'nl' : 'en';
  const cards = (Array.isArray(body && body.cards) ? body.cards : []).slice(0, MAX_CARDS).map(c=>({
    name: String(c && c.name || '').slice(0, 150),
    type: String(c && c.type || '').slice(0, 150),
    oracle: String(c && c.oracle || '').slice(0, 1500),
    rulings: (Array.isArray(c && c.rulings) ? c.rulings : []).slice(0, 12).map(r=>String(r || '').slice(0, 400))
  })).filter(c=>c.name);
  let room = MAX_RULE_CHARS;
  const rules = [];
  for(const r of (Array.isArray(body && body.rules) ? body.rules : []).slice(0, MAX_RULES)){
    const n = String(r && r.n || '').trim(), t = String(r && r.t || '').trim();
    if(!/^\d{3}(\.\d+[a-z]?)?$/.test(n) || !t) continue;
    if(t.length > room) break;
    room -= t.length;
    rules.push({ n, t });
  }
  return { q, lang, cards, rules };
}

export function userMessage(c){
  let cardTxt = c.cards.map(k=>{
    let s = `${k.name}${k.type ? ' — ' + k.type : ''}\n${k.oracle}`;
    if(k.rulings.length) s += '\nOfficial rulings:\n' + k.rulings.map(r=>'- ' + r).join('\n');
    return s;
  }).join('\n\n');
  if(cardTxt.length > MAX_CARD_CHARS * MAX_CARDS) cardTxt = cardTxt.slice(0, MAX_CARD_CHARS * MAX_CARDS);
  return [
    'QUESTION:', c.q, '',
    'CARDS:', cardTxt || '(none tagged)', '',
    'COMPREHENSIVE RULES EXCERPTS:', c.rules.map(r=>r.n + ' ' + r.t).join('\n')
  ].join('\n');
}

/* The model's reply -> our shape. Tolerates prose around the JSON. */
export function parseReply(text){
  let o = null;
  try{ o = JSON.parse(text); }catch(e){
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if(m){ try{ o = JSON.parse(m[0]); }catch(e2){ o = null; } }
  }
  if(!o || typeof o.answer !== 'string' || !o.answer.trim()) return null;
  const cites = Array.from(new Set((Array.isArray(o.cites) ? o.cites : [])
    .map(x=>String(x).trim().replace(/^(CR|rule)\s*/i, '').replace(/\.$/, ''))
    .filter(x=>/^\d{3}(\.\d+[a-z]?)?$/.test(x)))).slice(0, 12);
  return { answer: o.answer.trim().slice(0, 600), reasoning: String(o.reasoning || '').trim().slice(0, 2000), cites, confident: o.confident !== false };
}

async function chat(fetchImpl, url, key, model, sys, user, jsonMode = true){
  const gem = /^gemini/.test(model);
  // Gemini thinks before it answers and counts that in max_tokens: more room
  const req = { model, temperature: 0.1, max_tokens: gem ? 6000 : 1200,
    messages: [{ role: 'system', content: sys }, { role: 'user', content: user }] };
  if(jsonMode){
    req.response_format = { type: 'json_object' };
    if(gem) req.reasoning_effort = 'medium';
  }
  // one slow model must not eat the whole wait: give up on it after 28 s
  const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  const tm = ctl ? setTimeout(()=>{ try{ ctl.abort(); }catch(e){} }, 28000) : null;
  let res;
  try{
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify(req), signal: ctl ? ctl.signal : undefined
    });
  }finally{ if(tm) clearTimeout(tm); }
  // a model that does not do JSON mode: once more without it (the prompt asks for JSON anyway)
  if(res.status === 400 && jsonMode) return chat(fetchImpl, url, key, model, sys, user, false);
  if(!res.ok){ const e = new Error('http ' + res.status); e.status = res.status; throw e; }
  const j = await res.json();
  return j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content || '';
}

/* Each provider, each model in turn, until one answers in shape. */
export async function askProviders(env, fetchImpl, sys, user, mkClaude = claudeClient){
  let last = 'down';
  if(env.ANTHROPIC_API_KEY){
    const model = env.CLAUDE_MODEL || CLAUDE_MODEL;
    try{
      const client = await mkClaude(env.ANTHROPIC_API_KEY);
      const out = parseReply(await claudeChat(client, model, env.CLAUDE_EFFORT || 'medium', sys, user));
      if(out) return Object.assign(out, { provider: 'claude', model });
      last = 'shape';
    }catch(e){
      last = e && e.status === 429 ? 'quota' : 'down';
      try{ console.log('judge: claude failed', e && (e.status || ''), e && e.message); }catch(e2){}
    }
  }
  const lanes = [];
  if(env.GEMINI_API_KEY) lanes.push({ name: 'gemini', url: GEMINI_URL, key: env.GEMINI_API_KEY, models: env.GEMINI_MODEL ? listOf(env.GEMINI_MODEL) : GEMINI_MODELS });
  if(env.GROQ_API_KEY) lanes.push({ name: 'groq', url: 'https://api.groq.com/openai/v1/chat/completions', key: env.GROQ_API_KEY, models: env.GROQ_MODEL ? [env.GROQ_MODEL] : GROQ_MODELS });
  if(env.CEREBRAS_API_KEY) lanes.push({ name: 'cerebras', url: 'https://api.cerebras.ai/v1/chat/completions', key: env.CEREBRAS_API_KEY, models: env.CEREBRAS_MODEL ? [env.CEREBRAS_MODEL] : CEREBRAS_MODELS });
  if(!lanes.length) return { error: env.ANTHROPIC_API_KEY ? last : 'nokey' };
  for(const ln of lanes) for(const m of ln.models){
    try{
      const out = parseReply(await chat(fetchImpl, ln.url, ln.key, m, sys, user));
      if(out) return Object.assign(out, { provider: ln.name, model: m });
      last = 'shape';
    }catch(e){
      last = e && e.status === 429 ? 'quota' : 'down';
      try{ console.log('judge:', ln.name, m, 'failed', e && (e.status || ''), e && e.message); }catch(e2){}
      // Groq's 429 holds for all its models today: next provider. Gemini
      // counts per model, so its next model still has room.
      if(e && e.status === 429 && ln.name !== 'gemini') break;
    }
  }
  return { error: last };
}

const today = ()=>new Date().toISOString().slice(0, 10);
const sha = (s)=>crypto.createHash('sha256').update(s).digest('hex');

/* Testable core: deps = { env, fetch, store(name) -> {get(key,{type}), setJSON(key,val)} | null, ip } */
export async function handle(body, deps){
  const env = deps.env || {};
  const c = clean(body);
  if(c.q.length < 4) return { status: 400, json: { ok: false, error: 'empty' } };
  const dev = sha(String(body && body.device || '') + '|' + (deps.ip || '')).slice(0, 24);
  const cacheKey = sha(JSON.stringify(['v2', c.lang, c.q.toLowerCase().replace(/\s+/g, ' '), c.cards.map(k=>k.name.toLowerCase()).sort()]));
  const cache = deps.store ? deps.store('judge-cache') : null;
  const count = deps.store ? deps.store('judge-count') : null;
  // 1. asked before: free and instant
  try{
    const hit = cache && await cache.get(cacheKey, { type: 'json' });
    if(hit && hit.answer) return { status: 200, json: Object.assign({ ok: true, cached: true }, hit) };
  }catch(e){}
  // 2. limits
  const day = today(), perDev = +env.JUDGE_DAILY || 20, all = +env.JUDGE_GLOBAL || 800;
  let devN = 0, allN = 0;
  try{
    if(count){
      devN = ((await count.get('d|' + day + '|' + dev, { type: 'json' })) || {}).n || 0;
      allN = ((await count.get('g|' + day, { type: 'json' })) || {}).n || 0;
    }
  }catch(e){}
  if(devN >= perDev) return { status: 429, json: { ok: false, error: 'limit', limit: perDev } };
  if(allN >= all) return { status: 429, json: { ok: false, error: 'quota' } };
  // 3. ask
  const out = await askProviders(env, deps.fetch, systemPrompt(c.lang), userMessage(c));
  if(out.error) return { status: out.error === 'nokey' ? 503 : 502, json: { ok: false, error: out.error } };
  try{
    if(count){
      await count.setJSON('d|' + day + '|' + dev, { n: devN + 1 });
      await count.setJSON('g|' + day, { n: allN + 1 });
    }
    // only answers the AI is sure of are kept for the next player
    if(cache && out.confident) await cache.setJSON(cacheKey, { answer: out.answer, reasoning: out.reasoning, cites: out.cites, confident: out.confident, provider: out.provider, model: out.model, t: Date.now() });
  }catch(e){}
  return { status: 200, json: Object.assign({ ok: true, cached: false, left: Math.max(0, perDev - devN - 1) }, out) };
}

export default async (req, context) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST,OPTIONS', 'access-control-allow-headers': 'content-type' };
  if(req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if(req.method !== 'POST') return new Response('POST', { status: 405, headers: cors });
  let body = {};
  try{ body = await req.json(); }catch(e){ return Response.json({ ok: false, error: 'json' }, { status: 400, headers: cors }); }
  let storeFn = null;
  try{ const { getStore } = await import('@netlify/blobs'); storeFn = (n)=>getStore(n); }catch(e){ storeFn = null; }
  const ip = (context && context.ip) || req.headers.get('x-nf-client-connection-ip') || '';
  const r = await handle(body, { env: process.env, fetch: globalThis.fetch, store: storeFn, ip });
  return Response.json(r.json, { status: r.status, headers: cors });
};
