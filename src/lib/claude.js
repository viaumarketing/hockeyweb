'use strict';
// Claude writes the game recaps when the league asks for it (Settings on the News page) and the
// server has an Anthropic API key: the ANTHROPIC_API_KEY variable. Plain HTTPS to the Messages API,
// no package to install. Claude writes the headline, the summary and the story; the three stars, the
// next games and the scoring summary under it stay the site's own, straight from the game sheet.
//
// The model: RECAP_MODEL if the server sets it, otherwise the newest Claude Opus model the key can
// use (the Models API lists the newest first).
const BASE = () => String(process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');
const KEY = () => String(process.env.ANTHROPIC_API_KEY || '').trim();
const VERSION = '2026-10-21';
const FALLBACK = 'server-side-fallback-2026-07-01';   // a declined request is tried again on the model Anthropic recommends

function ready() {
  return KEY() ? { ok: true, why: '' } : { ok: false, why: 'Claude needs an Anthropic API key: add it as the ANTHROPIC_API_KEY variable on the server.' };
}

// What went wrong, in words for the league office (never the key, never the raw answer)
function fail(msg, status) { const e = new Error(msg); e.status = status || 0; return e; }
function explain(status, body) {
  const code = body && body.error && body.error.details && body.error.details.error_code;
  if (status === 401) return 'the Anthropic API key was refused';
  if (status === 402 || code === 'enforced_spend_limit_reached') return 'the Anthropic account is out of credit or over its spending limit';
  if (status === 403) return "the Anthropic API key isn't allowed to use Claude for this";
  if (status === 404) return "the Claude model wasn't found for this key";
  if (status === 429) return 'the Anthropic account is over its rate limit';
  if (status === 413) return 'the game sheet was too long to send';
  if (status >= 500) return 'the Anthropic service is busy';
  return `the Anthropic service said no (${status})`;
}
const RETRY = new Set([408, 429, 500, 502, 503, 504, 529]);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(path, { method = 'GET', body = null, beta = null, timeout = 120000 } = {}) {
  const headers = { 'x-api-key': KEY(), 'anthropic-version': VERSION };
  if (body) headers['content-type'] = 'application/json';
  if (beta) headers['anthropic-beta'] = beta;
  for (let attempt = 0; ; attempt++) {
    let res, data = null;
    try {
      res = await fetch(`${BASE()}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
      data = await res.json().catch(() => null);
    } catch (e) {
      if (attempt < 2) { await sleep(2000 * (attempt + 1)); continue; }
      throw fail(e && e.name === 'TimeoutError' ? 'Claude took too long to answer' : "the Anthropic service couldn't be reached");
    }
    if (res.ok && data) return data;
    // busy or rate limited: wait as long as the service asks (within reason), at most twice
    if (RETRY.has(res.status) && attempt < 2 && !(data && data.error && data.error.details && data.error.details.error_code === 'enforced_spend_limit_reached')) {
      const after = Number(res.headers.get('retry-after'));
      await sleep(Math.min(30000, Number.isFinite(after) && after > 0 ? after * 1000 : 3000 * (attempt + 1) ** 2));
      continue;
    }
    throw fail(res.ok ? "Claude's answer couldn't be read" : explain(res.status, data), res.status);
  }
}

// The model to write with, looked up once a day
let picked = null;
async function model() {
  if (process.env.RECAP_MODEL) return String(process.env.RECAP_MODEL).trim();
  if (picked && Date.now() - picked.at < 86400000) return picked.id;
  const list = await call('/v1/models?limit=100', { timeout: 20000 });
  const ids = (list.data || []).map(m => m && m.id).filter(id => typeof id === 'string');
  const id = ids.find(x => /^claude-opus-/.test(x)) || ids[0];
  if (!id) throw fail('no Claude model is available to this key');
  picked = { id, at: Date.now() };
  return id;
}

const SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'The headline, at most 80 characters' },
    summary: { type: 'string', description: 'One or two sentences for the news list and link previews, at most 250 characters' },
    story: { type: 'string', description: 'The story: 3 to 5 short paragraphs separated by blank lines' },
  },
  required: ['title', 'summary', 'story'],
  additionalProperties: false,
};

const SYSTEM = `You write game recaps for a hockey league's website, in the style of a wire-service sports story: plain, accurate, past tense, short paragraphs.

You get the facts of one game as JSON, and a recap the website wrote from them with fixed sentences. Write a better story from the same facts.

Rules:
- Use only the facts given. Never invent quotes, injuries, crowd reactions, streaks, rivalries or anything else not in the facts. If a fact isn't there, leave it out.
- Refer to players by name: full name the first time, last name after. Don't use he, she, him or her for a player.
- Name teams the way the facts do: the city and the team name the first time, the team name after.
- Scores like 4-2, with the winner's score first. Times like 4:12 into the second period.
- The story is plain text paragraphs separated by blank lines: no headings, no lists, no links, no markdown. 120 to 220 words.
- The website adds the three stars, the next games and the scoring summary under your story, so don't list them; you may mention who stood out.
- The milestones are what players reached in the game: a career total (a first goal, a 100th point, counting the games on the website) or a big night (a hat trick). A career milestone is worth a sentence.
- The headline: at most 80 characters, no final period. The summary: one or two sentences, at most 250 characters.`;

// facts: recap.facts(); site: the site's own recap of them ({ title, summary, story, tail })
async function recap(facts, site) {
  if (!KEY()) throw fail('there is no Anthropic API key');
  const body = {
    model: await model(),
    max_tokens: 16000,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{
      role: 'user',
      content: `The game, as JSON:\n${JSON.stringify(facts)}\n\nThe website's own recap:\nHeadline: ${site.title}\nSummary: ${site.summary}\n\n${site.story}`,
    }],
  };
  let msg;
  try {
    msg = await call('/v1/messages', { method: 'POST', body: { ...body, fallbacks: 'default' }, beta: FALLBACK });
  } catch (e) {
    // a model or an account that doesn't take fallbacks: once more without them
    if (e.status !== 400) throw e;
    msg = await call('/v1/messages', { method: 'POST', body });
  }
  if (msg.stop_reason === 'refusal') throw fail('Claude declined to write it');
  if (msg.stop_reason === 'max_tokens') throw fail('Claude ran out of room');
  const text = (msg.content || []).filter(b => b && b.type === 'text').map(b => b.text).join('');
  let out;
  try { out = JSON.parse(text); } catch { throw fail("Claude's answer couldn't be read"); }
  const clean = v => String(typeof v === 'string' ? v : '').replace(/\r\n?/g, '\n').trim();
  const title = clean(out.title).replace(/\.$/, ''), summary = clean(out.summary);
  // paragraphs only: markdown headings, lists and links are taken out
  const story = clean(out.story).split(/\n{2,}/).map(p => p.replace(/^\s*(#+|[-*]|\d+[.)])\s+/gm, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').trim()).filter(Boolean).join('\n\n');
  if (title.length < 8 || story.length < 80) throw fail("Claude's answer was too short");
  return { title: title.slice(0, 120), summary: summary.slice(0, 300) || site.summary, body: `${story}\n\n${site.tail}` };
}

module.exports = { ready, recap, model, _reset: () => { picked = null; } };
