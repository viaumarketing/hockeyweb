'use strict';
// Recaps written by Claude (claude.js): plain HTTPS to the Anthropic Messages API, tried here against a
// stand-in for the API. What is sent, how the answer is read, and what the league office is told when
// Claude can't write a recap (the site writes it then).
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const app = require('../server');
const db = require('../src/db');
const games = require('../src/lib/games');
const recap = require('../src/lib/recap');
const claude = require('../src/lib/claude');
const { setSettings, currentSeason } = require('../src/lib/settings');

// ---------- the stand-in API: it answers from a list, and keeps every request ----------
const KEY = 'sk-test-not-a-real-key-0123456789';
const calls = [];
let answers = [];
const failure = (status, type, extra = {}) => ({ status, body: { type: 'error', error: { type, message: 'from the stand-in', ...extra } } });
const message = (text, stop = 'end_turn') => ({
  status: 200,
  body: { id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-example', content: [{ type: 'text', text }], stop_reason: stop, usage: { input_tokens: 900, output_tokens: 300 } },
});
const STORY = 'The Stonebridge Stallions held off the Ironwood Miners in a close game at home on Saturday night.\n\nThe home side never trailed.';
const story = (o = {}) => message(JSON.stringify({ title: 'Stallions hold off the Miners in a tight one.', summary: 'The Stallions won it late.', story: STORY, ...o }));
const MODELS = { status: 200, body: { data: [{ id: 'claude-sonnet-example', type: 'model' }, { id: 'claude-opus-example', type: 'model' }, { id: 'claude-opus-older', type: 'model' }], has_more: false } };
const ask = queue => { calls.length = 0; answers = queue; };

let api, server, base;
const cookies = {};
test.before(async () => {
  api = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      calls.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      const a = answers.shift() || failure(418, 'unexpected_request');
      res.writeHead(a.status, { 'content-type': 'application/json', ...(a.headers || {}) });
      res.end(JSON.stringify(a.body));
    });
  });
  await new Promise(r => api.listen(0, '127.0.0.1', r));
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${api.address().port}/`;
  process.env.ANTHROPIC_API_KEY = KEY;
  delete process.env.RECAP_MODEL;
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'email=admin%40example.com&password=admin123' });
  cookies.admin = (r.headers.getSetCookie().find(c => c.startsWith('hw_sid=')) || '').split(';')[0];
  assert.ok(cookies.admin);
});
test.after(() => {
  server.closeAllConnections(); server.close();
  api.closeAllConnections(); api.close();
});
const office = (path, body) => fetch(base + path, { method: 'POST', redirect: 'manual', headers: { Origin: base, Cookie: cookies.admin, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
const page = async path => { const r = await fetch(base + path, { headers: { Cookie: cookies.admin } }); assert.equal(r.status, 200, path); return r.text(); };
async function flash(r) {
  assert.equal(r.status, 302);
  const f = (r.headers.getSetCookie().find(c => c.startsWith('hw_flash=')) || '').split(';')[0];
  return (await fetch(base + r.headers.get('location'), { headers: { Cookie: `${cookies.admin}; ${f}` } })).text();
}

// the facts of a game the demo league played, and the site's own recap of them
const season = currentSeason();
const played = db.get("SELECT id FROM games WHERE season_id = ? AND status = 'final' AND game_type = 'regular' ORDER BY date DESC, id DESC LIMIT 1", season.id);
const f = recap.facts(played.id), site = recap.write(f);

test('Claude writes the story: what is sent, and the answer made plain paragraphs', async () => {
  ask([MODELS, story({
    title: 'Stallions hold off Miners.',
    story: '## Late heroics\n\nThe Stallions [won](https://example.com/x) 3-2 over the Miners on Saturday night, scoring twice in the third.\n\n- Their goalie made 30 saves.\n\n1. The win was their fourth straight.',
  })]);
  const out = await claude.recap(f, site);
  assert.equal(out.title, 'Stallions hold off Miners', 'no full stop at the end of a headline');
  assert.equal(out.summary, 'The Stallions won it late.');
  assert.equal(out.body, 'Late heroics\n\nThe Stallions won 3-2 over the Miners on Saturday night, scoring twice in the third.\n\n'
    + `Their goalie made 30 saves.\n\nThe win was their fourth straight.\n\n${site.tail}`, 'no headings, lists or links; the site adds the stars and the scoring');

  assert.deepEqual(calls.map(c => `${c.method} ${c.url}`), ['GET /v1/models?limit=100', 'POST /v1/messages']);
  for (const c of calls) {
    assert.equal(c.headers['x-api-key'], KEY);
    assert.equal(c.headers['anthropic-version'], '2026-10-21');
  }
  const m = calls[1];
  assert.equal(m.headers['content-type'], 'application/json');
  assert.equal(m.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  assert.equal(m.body.model, 'claude-opus-example', 'the newest Claude Opus model the key can use');
  assert.equal(m.body.fallbacks, 'default', 'a declined request is tried again on the model Anthropic recommends');
  assert.equal(m.body.max_tokens, 16000);
  assert.equal(m.body.output_config.format.type, 'json_schema');
  assert.deepEqual(m.body.output_config.format.schema.required, ['title', 'summary', 'story']);
  assert.match(m.body.system, /Use only the facts given\. Never invent quotes/);
  assert.equal(m.body.messages.length, 1);
  assert.equal(m.body.messages[0].role, 'user');
  assert.ok(m.body.messages[0].content.includes(JSON.stringify(f)), 'the facts of the game, as JSON');
  assert.ok(m.body.messages[0].content.includes(`Headline: ${site.title}\nSummary: ${site.summary}\n\n${site.story}`), "and the site's own recap");
});

test('the model: looked up once, or the one RECAP_MODEL names', async () => {
  ask([story()]);
  await claude.recap(f, site);
  assert.deepEqual(calls.map(c => c.url), ['/v1/messages'], 'already known');
  claude._reset();
  ask([{ status: 200, body: { data: [{ id: 'claude-sonnet-example' }, { id: 'claude-haiku-example' }] } }, story()]);
  await claude.recap(f, site);
  assert.equal(calls[1].body.model, 'claude-sonnet-example', 'no Claude Opus model for this key: the newest listed');
  process.env.RECAP_MODEL = 'claude-model-of-choice';
  ask([story()]);
  await claude.recap(f, site);
  assert.deepEqual([calls.length, calls[0].body.model], [1, 'claude-model-of-choice']);
  claude._reset();
  ask([{ status: 200, body: { data: [] } }]);
  delete process.env.RECAP_MODEL;
  await assert.rejects(claude.recap(f, site), /^Error: no Claude model is available to this key$/);
  process.env.RECAP_MODEL = 'claude-opus-example';   // from here on
});

test('an account that takes no fallbacks is asked again without them', async () => {
  ask([failure(400, 'invalid_request_error'), story()]);
  assert.equal((await claude.recap(f, site)).summary, 'The Stallions won it late.');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.fallbacks, 'default');
  assert.equal('fallbacks' in calls[1].body, false);
  assert.equal(calls[1].headers['anthropic-beta'], undefined);
});

test('what goes wrong is told in plain words, and the busy service is tried again', async () => {
  const fails = async (queue, re, n) => {
    ask(queue);
    await assert.rejects(claude.recap(f, site), e => { assert.match(e.message, re); assert.ok(!e.message.includes(KEY), 'never the key'); return true; });
    assert.equal(calls.length, n, String(re));
  };
  await fails([message(JSON.stringify({ title: '', summary: '', story: '' }), 'refusal')], /^Claude declined to write it$/, 1);
  await fails([message('{"title": "Cut off', 'max_tokens')], /^Claude ran out of room$/, 1);
  await fails([message('Here is your recap: a fine game was played.')], /^Claude's answer couldn't be read$/, 1);
  await fails([story({ story: 'Too short.' })], /^Claude's answer was too short$/, 1);
  await fails([failure(401, 'authentication_error')], /^the Anthropic API key was refused$/, 1);
  await fails([failure(403, 'permission_error')], /^the Anthropic API key isn't allowed to use Claude for this$/, 1);
  await fails([failure(404, 'not_found_error')], /^the Claude model wasn't found for this key$/, 1);
  await fails([failure(402, 'billing_error')], /^the Anthropic account is out of credit or over its spending limit$/, 1);
  await fails([failure(429, 'rate_limit_error', { details: { error_code: 'enforced_spend_limit_reached' } })], /out of credit or over its spending limit$/, 1);
  await fails([failure(400, 'invalid_request_error'), failure(400, 'invalid_request_error')], /^the Anthropic service said no \(400\)$/, 2);
  // busy or rate limited: tried again after as long as the service asks, twice at most
  const busy = (status = 529) => ({ ...failure(status, status === 529 ? 'overloaded_error' : 'rate_limit_error'), headers: { 'retry-after': '0.01' } });
  await fails([busy(), busy(), busy()], /^the Anthropic service is busy$/, 3);
  await fails([busy(), busy(), busy(429)], /^the Anthropic account is over its rate limit$/, 3);
  ask([busy(), busy(429), story()]);
  assert.equal((await claude.recap(f, site)).summary, 'The Stallions won it late.');
  assert.equal(calls.length, 3);
});

test('without a key nothing is sent', async () => {
  delete process.env.ANTHROPIC_API_KEY;
  try {
    assert.deepEqual(claude.ready(), { ok: false, why: 'Claude needs an Anthropic API key: add it as the ANTHROPIC_API_KEY variable on the server.' });
    ask([]);
    await assert.rejects(claude.recap(f, site), /^Error: there is no Anthropic API key$/);
    assert.equal(calls.length, 0);
  } finally {
    process.env.ANTHROPIC_API_KEY = KEY;
  }
  assert.deepEqual(claude.ready(), { ok: true, why: '' });
});

test("a game goes final: Claude writes the recap; when Claude can't, the site does and says why", async () => {
  setSettings({ recaps: 'publish', recap_writer: 'claude' });
  const g = db.get("SELECT * FROM games WHERE season_id = ? AND status = 'scheduled' AND game_type = 'regular' ORDER BY date DESC, id DESC LIMIT 1", season.id);
  const skater = tid => db.get("SELECT r.player_id AS id FROM roster r JOIN players p ON p.id = r.player_id WHERE r.season_id = ? AND r.team_id = ? AND r.status NOT IN ('released', 'traded') AND p.position != 'G' ORDER BY r.player_id LIMIT 1", season.id, tid).id;
  games.startGame(g.id);
  games.addEvent(g.id, { type: 'goal', team_id: g.home_team_id, period: 2, elapsed: 400, player_id: skater(g.home_team_id), strength: 'EV' });
  games.finalize(g.id, 'REG');
  ask([story()]);
  await recap.settled();
  const row = () => db.get('SELECT * FROM recaps WHERE game_id = ?', g.id);
  const n = db.get('SELECT * FROM news WHERE id = ?', row().news_id);
  assert.deepEqual([row().writer, row().note], ['claude', null]);
  assert.equal(n.title, 'Stallions hold off the Miners in a tight one');
  assert.ok(n.body.startsWith(`${STORY}\n\n`));
  assert.match(n.body, /## Scoring\n\n\*\*First period\*\*\n\nNo scoring\.\n\n\*\*Second period\*\*/, "the scoring is the site's own");
  assert.equal(n.published, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, 'claude-opus-example');
  assert.ok(calls[0].body.messages[0].content.includes(`"id":${g.id},`), 'about this game');
  assert.match(await page(`/admin/games/${g.id}`), /Written by Claude\./);

  ask([failure(401, 'authentication_error')]);
  const msg = await flash(await office(`/admin/games/${g.id}/recap`, { action: 'write' }));
  assert.match(msg, /Recap written again from the game sheet\. Claude couldn(?:'|&#39;)t write it \(the Anthropic API key was refused\), so the site wrote it\./);
  assert.deepEqual([row().writer, row().note], ['template', 'the Anthropic API key was refused']);
  assert.notEqual(db.get('SELECT title FROM news WHERE id = ?', row().news_id).title, n.title);
  setSettings({ recap_writer: 'template' });
});
