'use strict';
// Video passes: fans buy a pass for one game, a month of every game (it renews) or the season, on
// the payment service's checkout page (Stripe, played here by a stand-in that answers on this
// machine) or the demo league's demo checkout; what each pass lets them watch; Stripe's notices;
// the fan's account page; and the league office's Passes & Sales page.
for (const k of ['STRIPE_SECRET_KEY', 'STRIPE_API_BASE', 'STRIPE_WEBHOOK_SECRET', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_TOKEN', 'CLOUDFLARE_API_BASE', 'DEMO_SIMULATOR', 'RAILWAY_PUBLIC_DOMAIN']) delete process.env[k];
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const app = require('../server');
const db = require('../src/db');
const passes = require('../src/lib/passes');
const video = require('../src/lib/video');
const fmt = require('../src/lib/format');
const { getSettings, setSettings } = require('../src/lib/settings');
const { getSecret } = require('../src/lib/secrets');

const DAY = 86400e3;
const nowS = () => Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------------------
// A stand-in for Stripe's API
// ---------------------------------------------------------------------------
const KEY = 'sk_test_51HockeyPassesTest00';
const sfs = {
  key: KEY, calls: [], customers: new Map(), sessions: new Map(), subs: new Map(), refunds: [], endpoints: new Map(), configs: new Set(),
  fail: null,   // (method, path) => [status, code, message, param]: refuse that call
};
const sid = p => `${p}_${crypto.randomBytes(8).toString('hex')}`;
// form fields as Stripe reads them: a[b][0][c] -> { a: { b: { 0: { c } } } }
function nest(flat) {
  const out = {};
  for (const [k, v] of Object.entries(flat)) {
    const parts = k.replace(/\]/g, '').split('[');
    let o = out;
    parts.forEach((p, i) => { if (i === parts.length - 1) o[p] = v; else o = (o[p] ||= {}); });
  }
  return out;
}
const stripeServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    const u = new URL(req.url, 'http://stripe.test');
    const flat = Object.fromEntries(new URLSearchParams(req.method === 'POST' ? raw : u.search));
    const body = nest(flat), p = u.pathname;
    sfs.calls.push({ method: req.method, path: p, flat, body, version: req.headers['stripe-version'], type: req.headers['content-type'] || null });
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const err = (status, code, message, param) => send(status, { error: { type: 'invalid_request_error', code, message, param } });
    if (req.headers.authorization !== `Bearer ${sfs.key}`) return send(401, { error: { type: 'invalid_request_error', message: 'Invalid API Key provided: sk_test_****Test' } });
    const f = sfs.fail && sfs.fail(req.method, p);
    if (f) return err(...f);
    let m;
    if (p === '/v1/customers' && req.method === 'POST') {
      const c = { id: sid('cus'), object: 'customer', email: body.email, name: body.name || null, metadata: body.metadata || {} };
      sfs.customers.set(c.id, c);
      return send(200, c);
    }
    if ((m = /^\/v1\/customers\/(cus_\w+)$/.exec(p))) {
      const c = sfs.customers.get(m[1]);
      if (!c) return err(404, 'resource_missing', `No such customer: '${m[1]}'`, 'id');
      if (req.method === 'POST') Object.assign(c, { email: body.email || c.email, name: body.name || c.name });
      return send(200, c);
    }
    if (p === '/v1/checkout/sessions' && req.method === 'POST') {
      if (body.customer && !sfs.customers.has(body.customer)) return err(400, 'resource_missing', `No such customer: '${body.customer}'`, 'customer');
      const id = sid('cs_test'), li = body.line_items[0];
      const s = {
        id, object: 'checkout.session', url: `https://checkout.stripe.test/c/pay/${id}`, status: 'open', payment_status: 'unpaid', mode: body.mode,
        customer: body.customer, client_reference_id: body.client_reference_id, metadata: body.metadata || {}, currency: li.price_data.currency,
        amount_total: Number(li.price_data.unit_amount) * Number(li.quantity), subscription: null, payment_intent: null,
        success_url: body.success_url, cancel_url: body.cancel_url,
      };
      sfs.sessions.set(id, { ...s, sent: flat });
      return send(200, s);
    }
    if ((m = /^\/v1\/checkout\/sessions\/(cs_\w+)$/.exec(p)) && req.method === 'GET') {
      const s = sfs.sessions.get(m[1]);
      if (!s) return err(404, 'resource_missing', `No such checkout.session: '${m[1]}'`, 'session');
      const { sent, ...out } = s;
      return send(200, out);
    }
    if ((m = /^\/v1\/subscriptions\/(sub_\w+)$/.exec(p))) {
      const s = sfs.subs.get(m[1]);
      if (!s) return err(404, 'resource_missing', `No such subscription: '${m[1]}'`, 'id');
      if (req.method === 'POST') {
        if ('cancel_at_period_end' in body) s.cancel_at_period_end = body.cancel_at_period_end === 'true';
        if ('cancel_at' in body) s.cancel_at = body.cancel_at === '' ? null : Number(body.cancel_at);
      }
      if (req.method === 'DELETE') Object.assign(s, { status: 'canceled', ended_at: nowS(), canceled_at: nowS() });
      return send(200, s);
    }
    if (p === '/v1/refunds' && req.method === 'POST') {
      if (sfs.refunds.some(r => r.payment_intent === body.payment_intent)) return err(400, 'charge_already_refunded', 'Charge ch_1 has already been refunded.');
      const r = { id: sid('re'), object: 'refund', payment_intent: body.payment_intent, status: 'succeeded', metadata: body.metadata || {} };
      sfs.refunds.push(r);
      return send(200, r);
    }
    if (p === '/v1/webhook_endpoints' && req.method === 'GET') return send(200, { object: 'list', data: [...sfs.endpoints.values()].map(({ secret, ...e }) => e), has_more: false });
    if (p === '/v1/webhook_endpoints' && req.method === 'POST') {
      const e = { id: sid('we'), object: 'webhook_endpoint', url: body.url, enabled_events: Object.values(body.enabled_events || {}), api_version: body.api_version, status: 'enabled', metadata: body.metadata || {}, secret: `whsec_${crypto.randomBytes(16).toString('hex')}` };
      sfs.endpoints.set(e.id, e);
      return send(200, e);
    }
    if ((m = /^\/v1\/webhook_endpoints\/(we_\w+)$/.exec(p)) && req.method === 'DELETE') {
      if (!sfs.endpoints.delete(m[1])) return err(404, 'resource_missing', 'No such webhook endpoint');
      return send(200, { id: m[1], deleted: true });
    }
    if (p === '/v1/billing_portal/configurations' && req.method === 'POST') {
      const id = sid('bpc');
      sfs.configs.add(id);
      return send(200, { id, object: 'billing_portal.configuration', features: body.features });
    }
    if (p === '/v1/billing_portal/sessions' && req.method === 'POST') {
      if (body.configuration && !sfs.configs.has(body.configuration)) return err(400, 'resource_missing', `No such configuration: '${body.configuration}'`, 'configuration');
      if (!sfs.customers.has(body.customer)) return err(400, 'resource_missing', `No such customer: '${body.customer}'`, 'customer');
      return send(200, { id: sid('bps'), url: `https://billing.stripe.test/p/session/${sid('x')}`, return_url: body.return_url, configuration: body.configuration || null });
    }
    err(404, null, `Unrecognized request URL (${req.method}: ${p})`);
  });
});
const callsTo = (method, path) => sfs.calls.filter(c => c.method === method && (path instanceof RegExp ? path.test(c.path) : c.path === path));

// The fan pays on Stripe's checkout page
function pay(id, { slow = false } = {}) {
  const s = sfs.sessions.get(id);
  s.status = 'complete';
  if (s.mode === 'payment') Object.assign(s, { payment_intent: sid('pi'), payment_status: slow ? 'unpaid' : 'paid' });
  else {
    const sub = {
      id: sid('sub'), object: 'subscription', status: 'active', customer: s.customer, cancel_at_period_end: false, cancel_at: null, ended_at: null, metadata: s.metadata,
      items: { object: 'list', data: [{ id: sid('si'), object: 'subscription_item', current_period_start: nowS(), current_period_end: nowS() + 30 * 86400 }] },
    };
    sfs.subs.set(sub.id, sub);
    Object.assign(s, { subscription: sub.id, payment_status: 'paid' });
  }
  return s;
}
const plain = s => { const { sent, ...o } = s; return o; };

let base, server, stripeBase;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  await new Promise(r => { stripeServer.listen(0, '127.0.0.1', r); });
  stripeBase = `http://127.0.0.1:${stripeServer.address().port}`;
});
test.after(() => {
  server.closeAllConnections(); server.close();
  stripeServer.closeAllConnections(); stripeServer.close();
});
const useStripe = () => { delete process.env.DEMO_SIMULATOR; Object.assign(process.env, { STRIPE_SECRET_KEY: KEY, STRIPE_API_BASE: stripeBase }); };

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
let addr = 0;
const nextAddr = () => { addr++; return `203.0.${113 + Math.floor(addr / 250)}.${1 + (addr % 250)}`; };
function request(path, { cookie, headers, ...opt } = {}) {
  return fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, 'X-Forwarded-For': nextAddr(), ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
}
const form = (path, body, opt = {}) => request(path, { method: 'POST', ...opt, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(opt.headers || {}) }, body: new URLSearchParams(body).toString() });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(name + '=')) || '').split(';')[0];
const flashOf = r => decodeURIComponent((cookieOf(r, 'hw_flash').split('=')[1] || '')).slice(1);
const page = async (path, cookie) => (await request(path, { cookie })).text();
const watchOf = html => (/<section class="watch[^"]*"[\s\S]*?<\/section>/.exec(html) || [''])[0];
const plays = async (g, cookie) => /<video src=|<iframe src=/.test(watchOf(await page(`/games/${g.id}`, cookie)));
async function login(email, password) {
  const r = await form('/login', { email, password });
  assert.equal(r.status, 302, `sign in as ${email}`);
  return cookieOf(r, 'hw_sid');
}
async function signupFan(email) {
  const r = await form('/signup', { email, password: 'watch-the-game-1' });
  assert.equal(r.status, 302, `sign up ${email}`);
  return cookieOf(r, 'hw_sid');
}
const sessions = {};
const as = async who => (sessions[who] ||= await login(...{ admin: ['admin@example.com', 'admin123'], manager: ['manager@example.com', 'team123'], scorer: ['scorekeeper@example.com', 'score123'] }[who]));
const userId = email => db.get('SELECT id FROM users WHERE email = ?', email).id;
const lastPass = () => db.get('SELECT * FROM passes ORDER BY id DESC LIMIT 1');
const passOf = id => db.get('SELECT * FROM passes WHERE id = ?', id);

// A notice from Stripe, signed as Stripe signs them
const sign = (body, { secret = getSecret('stripe.webhook').secret, time = nowS() } = {}) => `t=${time},v1=${crypto.createHmac('sha256', secret).update(`${time}.${body}`).digest('hex')}`;
function notice(type, object, opt = {}) {
  const body = JSON.stringify({ id: sid('evt'), object: 'event', type, api_version: passes.API_VERSION, created: nowS(), data: { object } });
  return fetch(`${base}/hooks/stripe`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(opt.sig === null ? {} : { 'Stripe-Signature': opt.sig || sign(body, opt) }) }, body });
}

// Start a checkout from the site, as the fan's buy button does: the session Stripe made
async function checkout(cookie, fields) {
  const r = await form('/passes/buy', fields, { cookie });
  assert.equal(r.status, 303, flashOf(r));
  const id = /\/c\/pay\/(cs_test_\w+)$/.exec(r.headers.get('location'))[1];
  return sfs.sessions.get(id);
}
// Stripe sends the fan back to the site
const comeBack = (s, cookie) => {
  const u = new URL(s.success_url.replace('{CHECKOUT_SESSION_ID}', s.id));
  return request(u.pathname + u.search, { cookie });
};

// ---------------------------------------------------------------------------
// The league
// ---------------------------------------------------------------------------
const tz = () => getSettings().timezone;
const today = () => fmt.todayISO(tz());
const teams = () => db.all('SELECT * FROM teams WHERE active = 1 ORDER BY id');
const current = () => db.get('SELECT * FROM seasons WHERE is_current = 1');
const previous = () => db.get('SELECT * FROM seasons WHERE is_current = 0 ORDER BY id DESC LIMIT 1');
// a finished game and its (sample) replay
let made = 0;
function replayGame(seasonId, daysAgo = 3) {
  const ts = teams(), i = made++ % (ts.length - 1);
  const id = db.insert('games', { season_id: seasonId, date: fmt.addDays(today(), -daysAgo), time: '19:00', home_team_id: ts[i].id, away_team_id: ts[i + 1].id, status: 'final', home_score: 3, away_score: 2, final_type: 'REG' });
  db.insert('videos', { provider: 'demo', video_id: `demo-game-${id}`, camera_id: ts[i].camera_id, game_id: id, matched: 'auto', status: 'ready', started_at: Date.now() - daysAgo * DAY, ready_at: Date.now(), created_at: Date.now() });
  return db.get('SELECT * FROM games WHERE id = ?', id);
}

// ---------------------------------------------------------------------------
// The pieces
// ---------------------------------------------------------------------------
test('what is sent to Stripe, prices, and how its notices are signed', () => {
  assert.deepEqual(passes.formFields({
    mode: 'payment', n: 499, on: true, off: false, skip: undefined, none: null, empty: '',
    line_items: [{ quantity: 1, price_data: { currency: 'cad', recurring: { interval: 'month' } } }], expand: ['a', 'b'], metadata: { pass: 'game' },
  }), [
    ['mode', 'payment'], ['n', '499'], ['on', 'true'], ['off', 'false'], ['empty', ''],
    ['line_items[0][quantity]', '1'], ['line_items[0][price_data][currency]', 'cad'], ['line_items[0][price_data][recurring][interval]', 'month'],
    ['expand[0]', 'a'], ['expand[1]', 'b'], ['metadata[pass]', 'game'],
  ]);
  // prices: typed in the office as dollars, kept as cents; Stripe's smallest charge is 50 cents
  assert.equal(passes.parsePrice('4.99'), 499);
  assert.equal(passes.parsePrice(' $14.5 '), 1450);
  assert.equal(passes.parsePrice('80'), 8000);
  assert.equal(passes.parsePrice('1,299.00'), 129900);
  assert.equal(passes.parsePrice(''), '');
  for (const bad of ['0.25', 'abc', '4.999', '-5', '1e3', '123456']) assert.equal(passes.parsePrice(bad), null, bad);
  assert.equal(passes.cents('499'), 499);
  for (const no of ['', null, '49', '4.5', 'x', '2000000']) assert.equal(passes.cents(no), null, String(no));
  assert.equal(passes.money(499, 'cad'), '$4.99');
  assert.equal(passes.money(7999, 'eur'), '€79.99');
  assert.equal(passes.money(1500, 'gbp'), '£15.00');

  // Stripe-Signature: t=<time>,v1=<HMAC-SHA256 of "<time>.<body>">; more than one v1 while a secret is rolled
  const secret = 'whsec_test_secret', body = '{"id":"evt_1"}', t = nowS();
  const mac = (time, s = secret, b = body) => crypto.createHmac('sha256', s).update(`${time}.${b}`).digest('hex');
  assert.ok(passes.verifySignature(body, `t=${t},v1=${mac(t)}`, secret));
  assert.ok(passes.verifySignature(body, `t=${t},v1=${mac(t, 'whsec_old')},v1=${mac(t)},v0=abc`, secret));
  assert.ok(passes.verifySignature(body, `t=${t - 299},v1=${mac(t - 299)}`, secret), 'five minutes late at most');
  assert.ok(!passes.verifySignature(body, `t=${t - 301},v1=${mac(t - 301)}`, secret), 'too old: sent again by someone else');
  assert.ok(!passes.verifySignature(body, `t=${t + 301},v1=${mac(t + 301)}`, secret));
  assert.ok(!passes.verifySignature(body + ' ', `t=${t},v1=${mac(t)}`, secret), 'the body changed');
  assert.ok(!passes.verifySignature(body, `t=${t},v1=${mac(t, 'whsec_other')}`, secret));
  assert.ok(!passes.verifySignature(body, `t=${t},v0=${mac(t)}`, secret), 'only v1 signatures count');
  assert.ok(!passes.verifySignature(body, `v1=${mac(t)}`, secret));
  assert.ok(!passes.verifySignature(body, `t=${t},v1=${mac(t).slice(2)}`, secret));
  assert.ok(!passes.verifySignature(body, '', secret));
  assert.ok(!passes.verifySignature(body, `t=${t},v1=${mac(t)}`, ''));
});

test('a month pass as its subscription says: renewing, cancelled at the end of the month, a failed renewal, ended', () => {
  const now = Date.now(), end = nowS() + 20 * 86400, start = nowS() - 10 * 86400;
  const sub = o => ({ id: 'sub_x', status: 'active', cancel_at_period_end: false, cancel_at: null, ended_at: null, items: { data: [{ current_period_start: start, current_period_end: end }] }, ...o });
  assert.deepEqual(passes.subFields(sub({}), now), { status: 'active', ends_at: end * 1000, renews: 1 });
  assert.deepEqual(passes.subFields(sub({ status: 'trialing' }), now), { status: 'active', ends_at: end * 1000, renews: 1 });
  assert.deepEqual(passes.subFields(sub({ cancel_at_period_end: true }), now), { status: 'active', ends_at: end * 1000, renews: 0 });
  assert.deepEqual(passes.subFields(sub({ cancel_at: end - 86400 }), now), { status: 'active', ends_at: (end - 86400) * 1000, renews: 0 });
  // this month's payment failed: Stripe tries again; the pass plays a day into the month it didn't pay for
  assert.deepEqual(passes.subFields(sub({ status: 'past_due' }), now), { status: 'past_due', ends_at: start * 1000, renews: 1 });
  assert.deepEqual(passes.subFields(sub({ status: 'incomplete' }), now), { status: 'pending', renews: 0 });
  for (const st of ['canceled', 'unpaid', 'incomplete_expired', 'paused']) assert.deepEqual(passes.subFields(sub({ status: st, ended_at: nowS() - 60 }), now), { status: 'ended', ends_at: (nowS() - 60) * 1000, renews: 0 }, st);
  assert.equal(passes.subFields(sub({ status: 'canceled' }), now).ends_at, now, 'ended now when Stripe says no time');
});

// ---------------------------------------------------------------------------
// Video free, or with an account: nothing to buy
// ---------------------------------------------------------------------------
test('while video is free, or free with an account, no pass is sold', async () => {
  assert.equal(video.access(), 'free');
  assert.match(await page('/passes'), /No pass needed[\s\S]*Every game is free to watch\./);
  setSettings({ video_access: 'account' });
  assert.match(await page('/passes'), /Every game is free to watch with a free account\./);
  const fan = await signupFan('no-pass@example.test');
  const r = await form('/passes/buy', { kind: 'month' }, { cookie: fan });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/passes');
  assert.equal(flashOf(r), 'Game video is free to watch: no pass needed.');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM passes').n, 0);
  // without an account: sign in first, then come back to the passes
  const anon = await form('/passes/buy', { kind: 'game', game: 5 });
  assert.equal(anon.status, 303);
  assert.equal(anon.headers.get('location'), `/login?next=${encodeURIComponent('/passes?game=5')}`);
});

// ---------------------------------------------------------------------------
// With a pass, through the demo league's demo checkout
// ---------------------------------------------------------------------------
test('with a pass: the game page offers the passes for that game, and the demo checkout sells one', async () => {
  process.env.DEMO_SIMULATOR = '1';
  setSettings({ video_access: 'paid' });
  const g = replayGame(current().id, 2), other = replayGame(current().id, 4);
  const season = current().name;

  // a visitor: what it costs, and signing in
  let w = watchOf(await page(`/games/${g.id}`));
  assert.match(w, /<b>Watch the replay with a pass<\/b>/);
  assert.ok(w.includes(`<span>This game $4.99 · Every game $14.99 a month · ${season} season $79.99</span>`), w);
  assert.match(w, new RegExp(`href="/login\\?next=${encodeURIComponent(`/games/${g.id}#watch`)}">Sign in<`));
  assert.ok(!/<video|<iframe|\/passes\/buy/.test(w));
  assert.match(w, /data-video-key="replay:n:-:/);
  // the video alone, as an open page loads it again: the same
  assert.match(await page(`/games/${g.id}/video`), /Watch the replay with a pass/);

  // a fan: a button for each pass
  const fan = await signupFan('demo-fan@example.test');
  w = watchOf(await page(`/games/${g.id}`, fan));
  assert.deepEqual([...w.matchAll(/<form method="post" action="\/passes\/buy"><input type="hidden" name="kind" value="(\w+)"><input type="hidden" name="game" value="(\d+)"><input type="hidden" name="back" value="([^"]+)">/g)].map(m => m.slice(1)),
    [['game', String(g.id), `/games/${g.id}#watch`], ['month', String(g.id), `/games/${g.id}#watch`], ['season', String(g.id), `/games/${g.id}#watch`]]);
  assert.ok(w.includes('>This game<small>$4.99</small></button>'));
  assert.ok(w.includes('>Every game<small>$14.99 a month</small></button>'));
  assert.ok(w.includes(`>The ${season} season<small>$79.99</small></button>`));

  // buying the game pass: the demo checkout, which charges nothing
  let r = await form('/passes/buy', { kind: 'game', game: g.id, back: `/games/${g.id}#watch` }, { cookie: fan });
  assert.equal(r.status, 303);
  const loc = r.headers.get('location');
  assert.equal(loc, `/passes/demo?kind=game&game=${g.id}&back=${encodeURIComponent(`/games/${g.id}#watch`)}`);
  const co = await page(loc, fan);
  assert.match(co, /<button class="btn btn-primary btn-block">Pay \$4\.99 \(demo\)<\/button>/);
  assert.match(co, /nothing is charged/);
  assert.match(co, /<dt>Game pass · \w+ at \w+, /);
  assert.equal((await request(loc)).status, 302, 'signed in only');
  r = await form('/passes/demo', { kind: 'game', game: g.id, back: `/games/${g.id}#watch` }, { cookie: fan });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/games/${g.id}#watch`);
  assert.equal(flashOf(r), 'Your game pass is active. This was the demo checkout: no card was charged.');
  const p = lastPass();
  assert.deepEqual({ kind: p.kind, game: p.game_id, season: p.season_id, status: p.status, source: p.source, amount: p.amount, currency: p.currency, user: p.user_id },
    { kind: 'game', game: g.id, season: g.season_id, status: 'active', source: 'demo', amount: 499, currency: 'cad', user: userId('demo-fan@example.test') });

  // that game plays for them, and only that one
  assert.ok(await plays(g, fan));
  assert.match(watchOf(await page(`/games/${g.id}`, fan)), /data-video-key="replay:y:video:/);
  assert.ok(!(await plays(other, fan)));
  assert.ok(!(await plays(g)), 'not for a visitor');
  r = await form('/passes/buy', { kind: 'game', game: g.id }, { cookie: fan });
  assert.equal(flashOf(r), 'You can already watch this game.');
  r = await form('/passes/demo', { kind: 'game', game: g.id }, { cookie: fan });
  assert.equal(flashOf(r), 'You can already watch this game.');
  assert.equal(db.get('SELECT COUNT(*) AS n FROM passes').n, 1);
  // a game that isn't streamed, or isn't a game
  for (const id of [999999, db.get("SELECT id FROM games WHERE status = 'cancelled' OR auto_cancelled = 1 LIMIT 1") ? db.get("SELECT id FROM games WHERE status = 'cancelled' OR auto_cancelled = 1 LIMIT 1").id : 999998]) {
    r = await form('/passes/buy', { kind: 'game', game: id }, { cookie: fan });
    assert.equal(flashOf(r), "That game isn't streamed here. Choose one on the Watch page.");
  }

  // league staff always watch, and are never sold a pass
  const scorer = await as('scorer');
  assert.ok(await plays(other, scorer));
  r = await form('/passes/buy', { kind: 'month' }, { cookie: scorer });
  assert.equal(flashOf(r), 'League staff can always watch: no pass needed.');

  // a game the office made free: any fan with an account
  db.update('games', other.id, { free_video: 1 });
  w = watchOf(await page(`/games/${other.id}`));
  assert.match(w, /<b>Sign in to watch the replay<\/b>\s*<span>This game is free to watch with an account\.<\/span>/);
  assert.match(w, /<span class="watch-tag watch-free">Free game<\/span>/);
  assert.ok(await plays(other, fan));
  assert.ok(await plays(other, await signupFan('free-only@example.test')));
  db.update('games', other.id, { free_video: 0 });
  assert.ok(!(await plays(other, fan)));
});

test('a month pass plays every game, a season pass the games of its season', async () => {
  const cur = replayGame(current().id, 5), old = replayGame(previous().id, 400);
  const monthly = await signupFan('monthly@example.test'), seasonal = await signupFan('seasonal@example.test');

  let r = await form('/passes/buy', { kind: 'month', game: cur.id, back: `/games/${cur.id}#watch` }, { cookie: monthly });
  assert.equal(r.headers.get('location'), `/passes/demo?kind=month&back=${encodeURIComponent(`/games/${cur.id}#watch`)}`, 'every game, not the one it was bought from');
  assert.match(await page(r.headers.get('location'), monthly), /Pay \$14\.99 a month \(demo\)/);
  r = await form('/passes/demo', { kind: 'month', game: cur.id, back: `/games/${cur.id}#watch` }, { cookie: monthly });
  assert.equal(flashOf(r), 'Your monthly pass is active. This was the demo checkout: no card was charged.');
  const m = lastPass();
  assert.equal(m.kind, 'month');
  assert.equal(m.game_id, null, 'every game, not the one it was bought from');
  assert.ok(Math.abs(m.ends_at - (Date.now() + 30 * DAY)) < 60e3);
  assert.equal(m.label, 'Monthly pass');
  assert.ok(await plays(cur, monthly));
  assert.ok(await plays(old, monthly), 'last season too');
  r = await form('/passes/buy', { kind: 'game', game: old.id }, { cookie: monthly });
  assert.equal(flashOf(r), 'You have a monthly pass: it lets you watch every game.');

  // the season pass isn't offered for last season's game
  const w = watchOf(await page(`/games/${old.id}`, seasonal));
  assert.deepEqual([...w.matchAll(/name="kind" value="(\w+)"/g)].map(x => x[1]), ['game', 'month']);
  r = await form('/passes/demo', { kind: 'season', back: '/watch' }, { cookie: seasonal });
  assert.equal(flashOf(r), 'Your season pass is active. This was the demo checkout: no card was charged.');
  const sp = lastPass();
  assert.equal(sp.season_id, current().id);
  assert.equal(sp.label, `Season pass · ${current().name}`);
  assert.ok(await plays(cur, seasonal));
  assert.ok(!(await plays(old, seasonal)));
  r = await form('/passes/buy', { kind: 'season' }, { cookie: seasonal });
  assert.equal(flashOf(r), `You already have the ${current().name} season pass.`);

  // a month pass that ran out: nothing more
  db.run('UPDATE passes SET ends_at = ? WHERE id = ?', Date.now() - passes.GRACE - 60e3, m.id);
  assert.ok(!(await plays(old, monthly)));
  db.run('UPDATE passes SET ends_at = ? WHERE id = ?', Date.now() - passes.GRACE + 60e3, m.id);
  assert.ok(await plays(old, monthly), 'a day past its month, while the renewal is on its way');
  db.run('UPDATE passes SET ends_at = ? WHERE id = ?', Date.now() + 30 * DAY, m.id);
});

test('the passes page, the Watch page and the account page', async () => {
  const g = replayGame(current().id, 6);
  // a visitor
  let html = await page(`/passes?game=${g.id}`);
  assert.match(html, /<h1>Video passes<\/h1>/);
  assert.match(html, /Demo site: checkout here is a demo/);
  assert.deepEqual([...html.matchAll(/<div class="pass-price">([^<]+)(?:<small>([^<]+)<\/small>)?<\/div>/g)].map(m => m[1] + (m[2] || '')), ['$4.99', '$14.99/month', '$79.99']);
  assert.equal((html.match(/>Sign in to buy</g) || []).length, 3);
  assert.match(html, /Prices in CAD\./);
  assert.ok(html.includes(`href="/login?next=${encodeURIComponent(`/passes?game=${g.id}`)}"`));
  // no game: the game pass is bought on a game's page
  html = await page('/passes');
  assert.match(html, /<h2>Game pass<\/h2>\s*<div class="pass-price">\$4\.99<\/div>[\s\S]*?href="\/watch">Choose a game</);
  // a game that isn't streamed
  assert.match(await page('/passes?game=999999'), /<h1>Video passes<\/h1>/);
  const off = db.get("SELECT id FROM games WHERE status = 'postponed' OR status = 'cancelled' LIMIT 1");
  if (off) assert.match(await page(`/passes?game=${off.id}`), /That game isn't streamed on this site\./);

  // a fan with a month pass: nothing more to buy
  const monthly = await login('monthly@example.test', 'watch-the-game-1');
  html = await page(`/passes?game=${g.id}`, monthly);
  assert.match(html, /✓ Your monthly pass lets you watch every game\./);
  assert.equal((html.match(/aria-disabled="true">Not needed</g) || []).length, 3);
  assert.match(html, /<h2>My passes<\/h2>[\s\S]*<b>Monthly pass<\/b><span class="small muted">Until /);
  const fan = await login('demo-fan@example.test', 'watch-the-game-1');
  html = await page(`/passes?game=${g.id}`, fan);
  assert.equal((html.match(/<form method="post" action="\/passes\/buy">/g) || []).length, 3);
  assert.ok(html.includes(`<input type="hidden" name="back" value="/games/${g.id}#watch">`));

  // the Watch page: what a pass costs, for those without one
  html = await page('/watch');
  assert.match(html, /<b>Watch every game with a video pass\.<\/b> Monthly: \$14\.99 a month · Season: \$79\.99\. Or get a pass for one game on its page\./);
  assert.match(html, /href="\/passes">See passes</);
  assert.ok(!/Watch every game with a video pass/.test(await page('/watch', monthly)));
  assert.ok(!/Watch every game with a video pass/.test(await page('/watch', await login('seasonal@example.test', 'watch-the-game-1'))));
  assert.match(await page('/watch', fan), /Watch every game with a video pass/, 'one game pass is not every game');
  db.update('games', g.id, { free_video: 1 });
  html = await page('/watch');
  assert.match(html, /Games marked “Free game” only need a free account\./);
  assert.match(html, new RegExp(`data-game="${g.id}">[\\s\\S]{0,1400}?<span class="vbadge free">Free game</span>`));
  db.update('games', g.id, { free_video: 0 });
  assert.equal((await request('/watch', { cookie: fan })).headers.get('cache-control'), 'private, no-store');

  // the account page
  html = await page('/account', fan);
  assert.match(html, /<div class="card" id="passes">\s*<div class="card-h"><h2>Video passes<\/h2><a class="more" href="\/passes">All passes →<\/a>/);
  assert.match(html, /<b><a href="\/games\/\d+#watch">Game pass · \w+ at \w+, [^<]+<\/a><\/b>\s*<span class="small muted">This game, live and its replay · Active · demo<\/span>/);
  assert.match(html, /href="\/passes">Get a pass</);
  assert.ok(!/Receipts and card/.test(html), "no payments: no billing page");
  html = await page('/account', monthly);
  assert.match(html, /Every game, live and replays · Until [A-Z][a-z]{2} \d+, \d{4} · demo/);
  assert.ok(!/Get a pass|Cancel renewal/.test(html), 'a demo month pass has nothing to renew');
  // a fan without a pass, while passes are on sale
  assert.match(await page('/account', await signupFan('window-shopper@example.test')), /Game video needs a pass\. Get one for a game, a month of every game, or the season\./);
});

// ---------------------------------------------------------------------------
// Stripe
// ---------------------------------------------------------------------------
test('connecting Stripe: the key is checked, Stripe is asked to send notices, and the billing page is set up', async () => {
  const admin = await as('admin');
  // without a key: the steps, and the demo checkout meanwhile
  let html = await page('/admin/passes', admin);
  assert.match(html, /<span class="badge badge-ppd">Demo checkout<\/span>/);
  assert.match(html, /STRIPE_SECRET_KEY/);
  let r = await form('/admin/passes/connect', {}, { cookie: admin });
  assert.match(flashOf(r), /^Add STRIPE_SECRET_KEY to the site's variables first/);
  assert.equal((await notice('checkout.session.completed', { id: 'cs_test_x' }, { secret: 'whsec_nope' })).status, 404, 'no notices before it is set up');

  // a publishable key by mistake
  useStripe();
  process.env.STRIPE_SECRET_KEY = 'pk_test_51HockeyPassesTest00';
  assert.match(await page('/admin/passes', admin), /STRIPE_SECRET_KEY holds the publishable key \(pk_…\)\. Use the secret key \(sk_…\)\./);
  r = await form('/admin/passes/connect', {}, { cookie: admin });
  assert.equal(flashOf(r), "Couldn't connect: STRIPE_SECRET_KEY holds the publishable key (pk_…). Use the secret key (sk_…).");
  assert.equal(passes.onSale(), false, 'nothing sold with a key that cannot work');
  // a key Stripe refuses
  process.env.STRIPE_SECRET_KEY = 'sk_test_51WrongKey';
  r = await form('/admin/passes/connect', {}, { cookie: admin });
  assert.equal(flashOf(r), "Couldn't connect: Stripe said: Invalid API Key provided: sk_test_****Test");
  assert.match(await page('/admin/passes', admin), /Last try: Stripe said: Invalid API Key provided/);

  process.env.STRIPE_SECRET_KEY = KEY;
  sfs.calls.length = 0;
  r = await form('/admin/passes/connect', {}, { cookie: admin });
  assert.equal(flashOf(r), "Stripe is connected in test mode: only Stripe's test cards work, and nothing is charged.");
  const eps = [...sfs.endpoints.values()];
  assert.equal(eps.length, 1);
  assert.equal(eps[0].url, `${base}/hooks/stripe`);
  assert.deepEqual(eps[0].enabled_events, passes.EVENTS);
  assert.equal(eps[0].api_version, '2026-11-18.endive');
  assert.deepEqual(getSecret('stripe.webhook'), { id: eps[0].id, secret: eps[0].secret, url: `${base}/hooks/stripe`, mode: 'test', at: getSecret('stripe.webhook').at });
  const cfg = callsTo('POST', '/v1/billing_portal/configurations')[0].flat;
  assert.equal(cfg['features[subscription_cancel][enabled]'], 'true');
  assert.equal(cfg['features[subscription_cancel][mode]'], 'at_period_end');
  assert.equal(cfg['features[payment_method_update][enabled]'], 'true');
  assert.equal(cfg['features[invoice_history][enabled]'], 'true');
  assert.ok(sfs.calls.every(c => c.version === '2026-11-18.endive'), 'every call asks for the API version the site reads');
  assert.ok(callsTo('POST', /./).every(c => c.type === 'application/x-www-form-urlencoded'));
  html = await page('/admin/passes', admin);
  assert.match(html, /✓ Stripe · test mode/);
  assert.ok(html.includes(`✓ Sent to <span style="overflow-wrap:anywhere">${base}/hooks/stripe</span>`));
  assert.match(html, /Connect again/);

  // again: the same notice address is kept
  r = await form('/admin/passes/connect', {}, { cookie: admin });
  assert.equal(sfs.endpoints.size, 1);
  assert.equal([...sfs.endpoints.keys()][0], eps[0].id);
  // the site moved: the old address goes, a new one comes
  setSettings({ site_url: 'https://league.example.test' });
  await form('/admin/passes/connect', {}, { cookie: admin });
  assert.deepEqual([...sfs.endpoints.values()].map(e => e.url), ['https://league.example.test/hooks/stripe']);
  // its secret lost (a new database): replaced, since Stripe only gives it once
  setSettings({ site_url: '' });
  await form('/admin/passes/connect', {}, { cookie: admin });
  const kept = [...sfs.endpoints.values()];
  assert.deepEqual(kept.map(e => e.url), [`${base}/hooks/stripe`]);
  require('../src/lib/secrets').setSecret('stripe.webhook', null);
  await form('/admin/passes/connect', {}, { cookie: admin });
  assert.equal(sfs.endpoints.size, 1);
  assert.notEqual([...sfs.endpoints.keys()][0], kept[0].id);
  assert.equal(getSecret('stripe.webhook').secret, [...sfs.endpoints.values()][0].secret);
  // Stripe refuses the address (it was removed at Stripe, say): payments still work without notices
  sfs.endpoints.clear();
  sfs.fail = (m, p) => (m === 'POST' && p === '/v1/webhook_endpoints' ? [400, 'url_invalid', 'Invalid URL: URL must be publicly accessible'] : null);
  r = await form('/admin/passes/connect', {}, { cookie: admin });
  sfs.fail = null;
  assert.match(flashOf(r), /but it won't send payment notices \(Stripe said: Invalid URL: URL must be publicly accessible\)\. Passes still start when fans come back from checkout/);
  assert.match(await page('/admin/passes', admin), /Not set: Stripe said: Invalid URL/);
  assert.equal(getSecret('stripe.webhook'), null, 'no secret for an address that is gone');
  await form('/admin/passes/connect', {}, { cookie: admin });
  assert.equal(getSecret('stripe.webhook').id, [...sfs.endpoints.keys()][0]);
});

test('buying a game pass on Stripe: checkout, coming back, and the notice, each once', async () => {
  const g = replayGame(current().id, 7);
  const email = 'card-fan@example.test', fan = await signupFan(email);
  sfs.calls.length = 0;
  const s = await checkout(fan, { kind: 'game', game: g.id, back: `/games/${g.id}#watch` });
  // a customer for the fan (their email gets the receipt), then the checkout
  const cus = callsTo('POST', '/v1/customers')[0];
  assert.equal(cus.flat.email, email);
  assert.equal(cus.flat['metadata[user_id]'], String(userId(email)));
  assert.equal(db.get('SELECT stripe_customer FROM users WHERE email = ?', email).stripe_customer, `test:${s.customer}`);
  const f = s.sent, uid = String(userId(email));
  assert.equal(f.mode, 'payment');
  assert.equal(f.customer, s.customer);
  assert.equal(f.client_reference_id, uid);
  assert.equal(f['line_items[0][quantity]'], '1');
  assert.equal(f['line_items[0][price_data][currency]'], 'cad');
  assert.equal(f['line_items[0][price_data][unit_amount]'], '499');
  const tm = new Map(teams().map(t => [t.id, t])), H = tm.get(g.home_team_id), A = tm.get(g.away_team_id);
  assert.equal(f['line_items[0][price_data][product_data][name]'], `Game pass: ${A.city} ${A.name} at ${H.city} ${H.name}`);
  assert.match(f['line_items[0][price_data][product_data][description]'], /Watch it live and its replay on the .+ website\./);
  assert.equal(f['line_items[0][price_data][recurring][interval]'], undefined);
  assert.deepEqual([f['metadata[pass]'], f['metadata[user_id]'], f['metadata[game_id]'], f['metadata[season_id]']], ['game', uid, String(g.id), undefined]);
  assert.equal(f['payment_intent_data[metadata][pass]'], 'game');
  assert.equal(f['payment_intent_data[metadata][game_id]'], String(g.id));
  assert.equal(f['subscription_data[metadata][pass]'], undefined);
  assert.equal(f.allow_promotion_codes, 'true');
  assert.equal(f.success_url, `${base}/passes/done?session_id={CHECKOUT_SESSION_ID}&back=${encodeURIComponent(`/games/${g.id}#watch`)}`);
  assert.equal(f.cancel_url, `${base}/games/${g.id}#watch`);
  assert.equal(f.ui_mode, undefined, "Stripe's own page");

  // back before paying (a closed tab, a declined card): nothing yet
  let r = await comeBack(s, fan);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/games/${g.id}#watch`);
  assert.match(flashOf(r), /^Thanks! We're confirming your payment/);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM passes WHERE checkout_id = ?', s.id).n, 0);
  assert.ok(!(await plays(g, fan)));

  // paid: the pass starts as the fan comes back
  pay(s.id);
  r = await comeBack(s, fan);
  assert.equal(flashOf(r), 'Thanks! Your game pass is active. Enjoy the game!');
  const p = db.get('SELECT * FROM passes WHERE checkout_id = ?', s.id);
  assert.deepEqual({ kind: p.kind, game: p.game_id, status: p.status, source: p.source, amount: p.amount, currency: p.currency, payment: p.payment_id, user: p.user_id },
    { kind: 'game', game: g.id, status: 'active', source: 'stripe', amount: 499, currency: 'cad', payment: sfs.sessions.get(s.id).payment_intent, user: Number(uid) });
  assert.ok(await plays(g, fan));
  // coming back again, and Stripe's notice: the same pass
  await comeBack(s, fan);
  assert.equal((await notice('checkout.session.completed', plain(sfs.sessions.get(s.id)))).status, 200);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM passes WHERE checkout_id = ?', s.id).n, 1);

  // the same customer next time, kept up to date
  db.run("UPDATE users SET name = 'Card Fan' WHERE id = ?", Number(uid));
  sfs.calls.length = 0;
  const s2 = await checkout(fan, { kind: 'season' });
  assert.equal(s2.customer, s.customer);
  assert.equal(callsTo('POST', '/v1/customers').length, 0);
  assert.equal(callsTo('POST', `/v1/customers/${s.customer}`)[0].flat.name, 'Card Fan');
  assert.equal(s2.sent['metadata[season_id]'], String(current().id));
  assert.equal(s2.sent['line_items[0][price_data][unit_amount]'], '7999');
  assert.equal(s2.sent.cancel_url, `${base}/passes`);
  // ...unless it was deleted at Stripe
  sfs.customers.delete(s.customer);
  const s3 = await checkout(fan, { kind: 'season' });
  assert.notEqual(s3.customer, s.customer);
  assert.equal(db.get('SELECT stripe_customer FROM users WHERE id = ?', Number(uid)).stripe_customer, `test:${s3.customer}`);
  // ...or made in test mode, and the live key is in
  const keepCustomer = db.get('SELECT stripe_customer FROM users WHERE id = ?', Number(uid)).stripe_customer;
  db.run('UPDATE users SET stripe_customer = ? WHERE id = ?', keepCustomer.replace(/^test:/, 'live:'), Number(uid));
  const s4 = await checkout(fan, { kind: 'season' });
  assert.notEqual(s4.customer, s3.customer);

  // Stripe can't be reached: the fan is told, and nothing is kept
  sfs.fail = (m, path) => (path === '/v1/checkout/sessions' ? [500, null, 'Something went wrong'] : null);
  r = await form('/passes/buy', { kind: 'season' }, { cookie: fan });
  sfs.fail = null;
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/passes');
  assert.equal(flashOf(r), "Checkout isn't working right now. Try again in a few minutes.");
});

test("Stripe's notices: signed, about passes only, slow payments, failed ones and refunds", async () => {
  const g = replayGame(current().id, 8);
  const fan = await signupFan('notice-fan@example.test');
  const s = await checkout(fan, { kind: 'game', game: g.id });
  pay(s.id);
  const body = plain(sfs.sessions.get(s.id));

  // unsigned, wrongly signed, or too old: refused, and nothing changes
  assert.equal((await notice('checkout.session.completed', body, { sig: null })).status, 400);
  assert.equal((await notice('checkout.session.completed', body, { secret: 'whsec_guess' })).status, 400);
  assert.equal((await notice('checkout.session.completed', body, { time: nowS() - 600 })).status, 400);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM passes WHERE checkout_id = ?', s.id).n, 0);
  // signed: the pass starts, though the fan never came back to the site
  let r = await notice('checkout.session.completed', body);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { received: true });
  const p = db.get('SELECT * FROM passes WHERE checkout_id = ?', s.id);
  assert.equal(p.status, 'active');
  assert.ok(await plays(g, fan));
  // a secret set by hand also works (an endpoint made in Stripe's Dashboard)
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_by_hand';
  assert.equal((await notice('invoice.paid', { id: 'in_1', parent: null }, { secret: 'whsec_by_hand' })).status, 200);
  delete process.env.STRIPE_WEBHOOK_SECRET;

  // the league sells other things through Stripe: those aren't passes, and Stripe isn't even asked
  sfs.calls.length = 0;
  assert.equal((await notice('checkout.session.completed', { id: 'cs_test_merch123456', object: 'checkout.session', status: 'complete', payment_status: 'paid', metadata: { sku: 'jersey' } })).status, 200);
  assert.equal((await notice('customer.subscription.updated', { id: 'sub_notapass12345', status: 'active' })).status, 200);
  assert.equal((await notice('charge.refunded', { id: 'ch_1', payment_intent: 'pi_notapass12345', refunded: true })).status, 200);
  assert.equal((await notice('payment_intent.created', { id: 'pi_1' })).status, 200);
  assert.equal(sfs.calls.length, 0);
  assert.equal((await notice('checkout.session.completed', 'nope')).status, 200);
  const raw = 'not json', t = nowS();
  r = await fetch(`${base}/hooks/stripe`, { method: 'POST', headers: { 'Stripe-Signature': `t=${t},v1=${crypto.createHmac('sha256', getSecret('stripe.webhook').secret).update(`${t}.${raw}`).digest('hex')}` }, body: raw });
  assert.equal(r.status, 400);

  // a slow payment (a bank debit): the pass waits for it
  const slow = await checkout(fan, { kind: 'season' });
  pay(slow.id, { slow: true });
  await notice('checkout.session.completed', plain(sfs.sessions.get(slow.id)));
  let sp = db.get('SELECT * FROM passes WHERE checkout_id = ?', slow.id);
  assert.equal(sp.status, 'pending');
  const other = replayGame(current().id, 9);
  assert.ok(!(await plays(other, fan)));
  assert.match(await page('/account', fan), /Every game of the season, live and replays · Payment on its way/);
  r = await comeBack(slow, fan);
  assert.equal(flashOf(r), 'Thanks! Your payment is on its way: your season pass starts as soon as it goes through.');
  sfs.sessions.get(slow.id).payment_status = 'paid';
  await notice('checkout.session.async_payment_succeeded', plain(sfs.sessions.get(slow.id)));
  sp = passOf(sp.id);
  assert.equal(sp.status, 'active');
  assert.ok(await plays(other, fan));
  // a late notice can't take it back
  sfs.sessions.get(slow.id).payment_status = 'unpaid';
  await notice('checkout.session.completed', plain(sfs.sessions.get(slow.id)));
  assert.equal(passOf(sp.id).status, 'active');

  // a slow payment that failed
  const fan2 = await signupFan('bounced@example.test');
  const bad = await checkout(fan2, { kind: 'game', game: g.id });
  pay(bad.id, { slow: true });
  await notice('checkout.session.completed', plain(sfs.sessions.get(bad.id)));
  await notice('checkout.session.async_payment_failed', plain(sfs.sessions.get(bad.id)));
  assert.equal(db.get('SELECT status FROM passes WHERE checkout_id = ?', bad.id).status, 'failed');
  assert.ok(!(await plays(g, fan2)));
  r = await comeBack(bad, fan2);
  assert.equal(flashOf(r), "Your payment didn't go through, so you weren't charged. Try again, or use another card.");
  assert.match(await page('/account', fan2), /color:#b91c1c">This game, live and its replay · Payment didn&#39;t go through/);

  // refunded in Stripe's Dashboard: part of it leaves the pass, all of it ends it
  await notice('charge.refunded', { id: 'ch_2', object: 'charge', payment_intent: p.payment_id, amount: 499, amount_refunded: 200, refunded: false });
  assert.equal(passOf(p.id).status, 'active');
  await notice('charge.refunded', { id: 'ch_2', object: 'charge', payment_intent: p.payment_id, amount: 499, amount_refunded: 499, refunded: true });
  assert.equal(passOf(p.id).status, 'refunded');
  assert.ok(!passes.entitlements(userId('notice-fan@example.test')).games.has(g.id), 'their season pass still shows it');
  // and a refunded pass stays refunded, whatever comes late
  await notice('checkout.session.completed', plain(sfs.sessions.get(s.id)));
  assert.equal(passOf(p.id).status, 'refunded');

  // Stripe can't be asked about it now: the site says so, and Stripe sends the notice again later
  const later = await checkout(fan2, { kind: 'season' });
  pay(later.id);
  sfs.fail = (m, path) => (path.startsWith('/v1/checkout/sessions/') ? [500, null, 'Try again'] : null);
  r = await notice('checkout.session.completed', plain(sfs.sessions.get(later.id)));
  sfs.fail = null;
  assert.equal(r.status, 500);
  assert.equal((await notice('checkout.session.completed', plain(sfs.sessions.get(later.id)))).status, 200);
  assert.equal(db.get('SELECT status FROM passes WHERE checkout_id = ?', later.id).status, 'active');
  // someone else's checkout, brought back by another fan: the pass is its buyer's
  const nosy = await signupFan('nosy@example.test');
  const theirs = await checkout(fan2, { kind: 'month' });
  pay(theirs.id);
  r = await comeBack(theirs, nosy);
  assert.match(flashOf(r), /^Thanks! We're confirming your payment/);
  assert.equal(db.get('SELECT user_id FROM passes WHERE checkout_id = ?', theirs.id).user_id, userId('bounced@example.test'));
  // a made-up checkout
  r = await request('/passes/done?session_id=cs_test_madeup12345&back=/account', { cookie: nosy });
  assert.match(flashOf(r), /^Thanks! We're confirming your payment/);
  r = await request('/passes/done?session_id=../../v1/refunds&back=//evil.example/x', { cookie: nosy });
  assert.equal(r.headers.get('location'), '/account#passes');
});

test('a month pass on Stripe: it renews, the fan stops and resumes it, a failed renewal, and its end', async () => {
  const email = 'subscriber@example.test', fan = await signupFan(email);
  const g = replayGame(previous().id, 380);
  const s = await checkout(fan, { kind: 'month', game: g.id, back: `/games/${g.id}#watch` });
  const f = s.sent;
  assert.equal(f.mode, 'subscription');
  assert.equal(f['line_items[0][price_data][unit_amount]'], '1499');
  assert.equal(f['line_items[0][price_data][recurring][interval]'], 'month');
  assert.equal(f['subscription_data[metadata][pass]'], 'month');
  assert.equal(f['subscription_data[metadata][user_id]'], String(userId(email)));
  assert.equal(f['payment_intent_data[metadata][pass]'], undefined, 'no payment of its own: an invoice each month');
  assert.match(f['line_items[0][price_data][product_data][name]'], / monthly video pass$/);
  pay(s.id);
  // Stripe's notices may come in any order: the subscription's first, then the checkout's
  const subId = sfs.sessions.get(s.id).subscription, sub = sfs.subs.get(subId);
  await notice('customer.subscription.created', sub);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM passes WHERE subscription_id = ?', subId).n, 0);
  await notice('checkout.session.completed', plain(sfs.sessions.get(s.id)));
  let p = db.get('SELECT * FROM passes WHERE subscription_id = ?', subId);
  assert.deepEqual({ kind: p.kind, status: p.status, renews: p.renews, ends: p.ends_at, amount: p.amount, checkout: p.checkout_id },
    { kind: 'month', status: 'active', renews: 1, ends: sub.items.data[0].current_period_end * 1000, amount: 1499, checkout: s.id });
  assert.ok(await plays(g, fan), 'every game: last season too');
  let html = await page('/account', fan);
  assert.match(html, /<b>Monthly pass<\/b>\s*<span class="small muted">Every game, live and replays · Renews [A-Z][a-z]{2} \d+, \d{4}<\/span>/);
  assert.match(html, new RegExp(`action="/account/passes/${p.id}/cancel"`));
  assert.match(html, /Receipts and card/);

  // a month later: renewed (the invoice's notice)
  sub.items.data[0].current_period_start = sub.items.data[0].current_period_end;
  sub.items.data[0].current_period_end += 30 * 86400;
  await notice('invoice.paid', { id: 'in_2', object: 'invoice', parent: { type: 'subscription_details', subscription_details: { subscription: subId } } });
  assert.equal(passOf(p.id).ends_at, sub.items.data[0].current_period_end * 1000);

  // the fan stops it: it plays to the end of the month paid for
  let r = await form(`/account/passes/${p.id}/cancel`, {}, { cookie: fan });
  assert.equal(callsTo('POST', `/v1/subscriptions/${subId}`).at(-1).flat.cancel_at_period_end, 'true');
  assert.match(flashOf(r), /^Your monthly pass won't renew\. You can watch until [A-Z][a-z]+ \d+, \d{4}\.$/);
  p = passOf(p.id);
  assert.equal(p.renews, 0);
  assert.equal(p.status, 'active');
  assert.ok(await plays(g, fan));
  html = await page('/account', fan);
  assert.match(html, /Every game, live and replays · Until /);
  assert.match(html, new RegExp(`action="/account/passes/${p.id}/resume"`));
  // and changes their mind
  r = await form(`/account/passes/${p.id}/resume`, {}, { cookie: fan });
  assert.equal(callsTo('POST', `/v1/subscriptions/${subId}`).at(-1).flat.cancel_at_period_end, 'false');
  assert.equal(flashOf(r), 'Your monthly pass will keep renewing.');
  assert.equal(passOf(p.id).renews, 1);
  // stopped on Stripe's billing page, which sets a date instead: resuming clears it
  sub.cancel_at = sub.items.data[0].current_period_end;
  await notice('customer.subscription.updated', sub);
  assert.equal(passOf(p.id).renews, 0);
  await form(`/account/passes/${p.id}/resume`, {}, { cookie: fan });
  assert.equal(callsTo('POST', `/v1/subscriptions/${subId}`).at(-1).flat.cancel_at, '');
  assert.equal(sub.cancel_at, null);
  assert.equal(passOf(p.id).renews, 1);
  // only their own month pass
  const other = await signupFan('not-the-subscriber@example.test');
  r = await form(`/account/passes/${p.id}/cancel`, {}, { cookie: other });
  assert.equal(flashOf(r), 'That pass was not found.');
  assert.equal((await form(`/account/passes/${p.id}/cancel`, {})).status, 302, 'signed in only');
  assert.equal(passOf(p.id).renews, 1);

  // Stripe's billing page (receipts, their card)
  sfs.calls.length = 0;
  r = await form('/account/billing', {}, { cookie: fan });
  assert.equal(r.status, 303);
  assert.match(r.headers.get('location'), /^https:\/\/billing\.stripe\.test\/p\/session\//);
  const bp = callsTo('POST', '/v1/billing_portal/sessions')[0].flat;
  assert.equal(bp.customer, sfs.sessions.get(s.id).customer);
  assert.equal(bp.return_url, `${base}/account#passes`);
  assert.equal(bp.configuration, getSecret('stripe.portal').id);
  // its settings gone at Stripe: made again
  sfs.configs.clear();
  r = await form('/account/billing', {}, { cookie: fan });
  assert.equal(r.status, 303);
  assert.equal(sfs.configs.size, 1);
  assert.equal(getSecret('stripe.portal').id, [...sfs.configs][0]);
  r = await form('/account/billing', {}, { cookie: other });
  assert.equal(flashOf(r), "You haven't paid for a pass yet.");

  // a renewal fails: Stripe tries again, and the pass plays one more day
  sub.status = 'past_due';
  sub.items.data[0].current_period_start = nowS() - 3600;
  await notice('customer.subscription.updated', sub);
  p = passOf(p.id);
  assert.equal(p.status, 'past_due');
  assert.ok(await plays(g, fan));
  assert.ok(passes.describe(p).live, 'it plays one more day');
  html = await page('/account', fan);
  assert.match(html, /color:#b91c1c">Every game, live and replays · Payment failed: update your card/);
  r = await form('/passes/buy', { kind: 'month' }, { cookie: fan });
  assert.equal(flashOf(r), 'You have a monthly pass: it lets you watch every game.');
  sub.items.data[0].current_period_start = nowS() - 2 * 86400;
  await notice('invoice.payment_failed', { id: 'in_3', object: 'invoice', parent: { subscription_details: { subscription: subId } } });
  assert.ok(!(await plays(g, fan)), 'after a day: no more');
  // and not a second monthly pass while the first one's payment is being tried again
  r = await form('/passes/buy', { kind: 'month' }, { cookie: fan });
  assert.equal(r.headers.get('location'), '/account#passes');
  assert.equal(flashOf(r), "Your monthly pass is waiting on a payment. Update your card on Stripe's billing page.");
  // paid after all
  sub.status = 'active';
  sub.items.data[0].current_period_end = nowS() + 29 * 86400;
  await notice('invoice.paid', { id: 'in_4', object: 'invoice', parent: { subscription_details: { subscription: subId } } });
  assert.equal(passOf(p.id).status, 'active');
  assert.ok(await plays(g, fan));

  // no notice came at the renewal: the site asks Stripe itself
  db.run('UPDATE passes SET ends_at = ?, checked_at = NULL WHERE id = ?', Date.now() - 60e3, p.id);
  await passes.tick();
  assert.equal(passOf(p.id).ends_at, sub.items.data[0].current_period_end * 1000);
  sfs.calls.length = 0;
  await passes.tick();
  assert.equal(sfs.calls.length, 0, 'not before its month ends');

  // the subscription ends: so does the pass
  Object.assign(sub, { status: 'canceled', ended_at: nowS() });
  await notice('customer.subscription.deleted', sub);
  p = passOf(p.id);
  assert.equal(p.status, 'ended');
  assert.ok(!(await plays(g, fan)));
  assert.match(await page('/account', fan), /class="is-off">[\s\S]*?Every game, live and replays · Ended /);

  // a renewal that keeps failing: the fan stops the pass, so the card isn't tried again
  const fan5 = await signupFan('declined@example.test');
  const s5 = await checkout(fan5, { kind: 'month' });
  pay(s5.id);
  await comeBack(s5, fan5);
  const sub5 = sfs.subs.get(sfs.sessions.get(s5.id).subscription);
  sub5.status = 'past_due';
  sub5.items.data[0].current_period_start = nowS() - 3 * 86400;
  await notice('customer.subscription.updated', sub5);
  const p5 = db.get('SELECT * FROM passes WHERE checkout_id = ?', s5.id);
  assert.equal(p5.status, 'past_due');
  assert.ok(!passes.describe(p5).live, 'past its extra day');
  html = await page('/account', fan5);
  assert.match(html, new RegExp(`action="/account/passes/${p5.id}/cancel"[^>]*><button class="btn btn-sm">Stop the pass</button>`));
  assert.match(html, /and ends your video passes \(your monthly pass is cancelled and not charged again\)/);
  r = await form(`/account/passes/${p5.id}/cancel`, {}, { cookie: fan });
  assert.equal(flashOf(r), 'That pass was not found.', "someone else's pass");
  r = await form(`/account/passes/${p5.id}/cancel`, {}, { cookie: fan5 });
  assert.equal(flashOf(r), "Your monthly pass is stopped: the payment that failed won't be tried again.");
  assert.equal(sfs.subs.get(sub5.id).status, 'canceled');
  assert.equal(passOf(p5.id).status, 'ended');
  assert.doesNotMatch(await page('/account', fan5), /Stop the pass|Cancel renewal/);
});

// ---------------------------------------------------------------------------
// The league office
// ---------------------------------------------------------------------------
test('the office: sales, refunds, cancelling, giving a pass, prices, and who may', async () => {
  const admin = await as('admin');
  const html = await page('/admin/passes', admin);
  assert.match(html, /<div class="tile"><b>\d+<\/b><span>Monthly passes/);
  assert.match(html, /Game passes, last 30 days · \$\d+\.\d\d/);
  assert.match(html, /<a class="chip on" href="\/admin\/passes\?show=active#list">In use<\/a>/);
  assert.match(html, /<a href="\/admin\/passes">.*Passes &amp; Sales<\/a>|href="\/admin\/passes"><span class="ic">🎟️<\/span>Passes &amp; Sales/);
  for (const who of ['manager', 'scorer']) assert.equal((await request('/admin/passes', { cookie: await as(who) })).status, 403, who);
  const fanCookie = await login('card-fan@example.test', 'watch-the-game-1');
  assert.notEqual((await request('/admin/passes', { cookie: fanCookie })).status, 200);
  assert.equal((await form('/admin/passes/give', { email: 'card-fan@example.test', kind: 'month' }, { cookie: await as('manager') })).status, 403);

  // refund a game pass paid on Stripe
  const g = replayGame(current().id, 10);
  const fan = await signupFan('refund-me@example.test');
  const s = await checkout(fan, { kind: 'game', game: g.id });
  pay(s.id);
  await comeBack(s, fan);
  const p = db.get('SELECT * FROM passes WHERE checkout_id = ?', s.id);
  assert.match(await page('/admin/passes?q=refund-me', admin), new RegExp(`action="/admin/passes/${p.id}/refund"`));
  let r = await form(`/admin/passes/${p.id}/refund`, { q: 'refund-me', show: 'all' }, { cookie: admin });
  assert.equal(r.headers.get('location'), '/admin/passes?show=all&q=refund-me');
  assert.equal(flashOf(r), `Refunded $4.99 to refund-me@example.test (${p.label}). The money reaches their card in 5 to 10 days; their pass has ended.`);
  assert.deepEqual(sfs.refunds.at(-1), { ...sfs.refunds.at(-1), payment_intent: p.payment_id, metadata: { pass_id: String(p.id) } });
  assert.equal(passOf(p.id).status, 'refunded');
  assert.ok(!(await plays(g, fan)));
  r = await form(`/admin/passes/${p.id}/refund`, {}, { cookie: admin });
  assert.equal(flashOf(r), 'That pass was already refunded.');
  // refunded already in Stripe's Dashboard, and the notice never came
  const s2 = await checkout(fan, { kind: 'game', game: replayGame(current().id, 11).id });
  pay(s2.id);
  await comeBack(s2, fan);
  const p2 = db.get('SELECT * FROM passes WHERE checkout_id = ?', s2.id);
  sfs.refunds.push({ id: 're_dash', payment_intent: p2.payment_id });
  r = await form(`/admin/passes/${p2.id}/refund`, {}, { cookie: admin });
  assert.match(flashOf(r), /^Refunded \$4\.99/);
  assert.equal(passOf(p2.id).status, 'refunded');
  // Stripe says no
  const s3 = await checkout(fan, { kind: 'season' });
  pay(s3.id);
  await comeBack(s3, fan);
  const p3 = db.get('SELECT * FROM passes WHERE checkout_id = ?', s3.id);
  sfs.fail = (m, path) => (path === '/v1/refunds' ? [400, 'charge_disputed', 'This charge is disputed.'] : null);
  r = await form(`/admin/passes/${p3.id}/refund`, {}, { cookie: admin });
  sfs.fail = null;
  assert.equal(flashOf(r), "Couldn't refund: Stripe said: This charge is disputed.");
  assert.equal(passOf(p3.id).status, 'active');

  // cancel a monthly pass now
  const s4 = await checkout(fan, { kind: 'month' });
  pay(s4.id);
  await comeBack(s4, fan);
  const p4 = db.get('SELECT * FROM passes WHERE checkout_id = ?', s4.id);
  r = await form(`/admin/passes/${p4.id}/refund`, {}, { cookie: admin });
  assert.match(flashOf(r), /^Monthly passes are cancelled here, not refunded/);
  r = await form(`/admin/passes/${p4.id}/cancel`, {}, { cookie: admin });
  assert.equal(flashOf(r), "Cancelled the monthly pass of refund-me@example.test: it ended now and won't be charged again. The month already paid isn't refunded; do that in Stripe's Dashboard if needed.");
  assert.equal(callsTo('DELETE', `/v1/subscriptions/${p4.subscription_id}`).length, 1);
  assert.equal(passOf(p4.id).status, 'ended');
  assert.ok(Math.abs(passOf(p4.id).ends_at - Date.now()) < 60e3);
  r = await form(`/admin/passes/${p4.id}/cancel`, {}, { cookie: admin });
  assert.equal(flashOf(r), 'That pass has already ended.');

  // give a pass, then end it
  r = await form('/admin/passes/give', { email: 'nobody@example.test', kind: 'month' }, { cookie: admin });
  assert.match(flashOf(r), /^No account uses nobody@example\.test\./);
  r = await form('/admin/passes/give', { email: 'refund-me@example.test', kind: 'game', game: '' }, { cookie: admin });
  assert.equal(flashOf(r), 'Choose the game');
  r = await form('/admin/passes/give', { email: ' Refund-Me@Example.test ', kind: 'month', days: '7', note: 'Stream dropped on Dec 1' }, { cookie: admin });
  assert.equal(flashOf(r), 'refund-me@example.test has a free pass now: Every-game pass · 7 days.');
  const gift = lastPass();
  assert.deepEqual({ source: gift.source, amount: gift.amount, by: gift.created_by, note: gift.note }, { source: 'office', amount: 0, by: userId('admin@example.com'), note: 'Stream dropped on Dec 1' });
  assert.ok(Math.abs(gift.ends_at - (Date.now() + 7 * DAY)) < 60e3);
  assert.ok(await plays(g, fan));
  assert.match(await page('/account', fan), /Every-game pass · 7 days<\/b>\s*<span class="small muted">Every game, live and replays · Until [^<]+ · from the league/);
  r = await form(`/admin/passes/${gift.id}/refund`, {}, { cookie: admin });
  assert.equal(flashOf(r), 'Only passes paid through Stripe are refunded. End this one instead.');
  r = await form(`/admin/passes/${p3.id}/end`, {}, { cookie: admin });
  assert.equal(flashOf(r), 'A paid pass is refunded or cancelled instead.');
  r = await form(`/admin/passes/${gift.id}/end`, {}, { cookie: admin });
  assert.equal(flashOf(r), 'Ended: Every-game pass · 7 days (refund-me@example.test).');
  assert.equal(passes.entitlements(userId('refund-me@example.test')).all, false, 'their season pass is all that is left');
  assert.equal((await form('/admin/passes/999999/end', {}, { cookie: admin })).status, 404);

  // prices
  r = await form('/admin/passes/prices', { game: '5.99', month: '', season: '89', currency: 'usd' }, { cookie: admin });
  assert.equal(flashOf(r), 'Prices saved. They apply to passes bought from now on.');
  assert.deepEqual(passes.prices(), { game: 599, month: null, season: 8900, currency: 'usd' });
  const shopper = await signupFan('price-check@example.test');
  const w = watchOf(await page(`/games/${replayGame(current().id, 12).id}`, shopper));
  assert.deepEqual([...w.matchAll(/name="kind" value="(\w+)"/g)].map(x => x[1]), ['game', 'season'], 'no monthly pass sold');
  assert.ok(w.includes('<small>US$5.99</small>') || w.includes('<small>$5.99</small>'));
  r = await form('/passes/buy', { kind: 'month' }, { cookie: fan });
  assert.equal(flashOf(r), "That pass isn't for sale.");
  r = await form('/admin/passes/prices', { game: 'free', month: '14.99', season: '79.99', currency: 'cad' }, { cookie: admin });
  assert.match(flashOf(r), /^The game pass price isn't right: type it like 4\.99/);
  r = await form('/admin/passes/prices', { game: '4.99', month: '0.10', season: '79.99', currency: 'cad' }, { cookie: admin });
  assert.match(flashOf(r), /^The monthly pass price isn't right/);
  r = await form('/admin/passes/prices', { game: '4.99', month: '14.99', season: '79.99', currency: 'xyz' }, { cookie: admin });
  assert.equal(flashOf(r), 'Choose a currency');
  assert.equal(passes.prices().currency, 'usd');
  r = await form('/admin/passes/prices', { game: '', month: '', season: '', currency: 'cad' }, { cookie: admin });
  assert.equal(flashOf(r), 'Saved. No pass is for sale now.');
  assert.match(watchOf(await page(`/games/${g.id}`, shopper)), /Video passes aren't on sale right now\./);
  await form('/admin/passes/prices', { game: '4.99', month: '14.99', season: '79.99', currency: 'cad' }, { cookie: admin });

  // who can watch, from this page
  r = await form('/admin/video/access', { video_access: 'free', from: 'passes' }, { cookie: admin });
  assert.equal(r.headers.get('location'), '/admin/passes');
  assert.equal(flashOf(r), 'Everyone can watch game video.');
  assert.match(await page('/admin/passes', admin), /Game video is free for everyone now, so fans don't need a pass\./);
  r = await form('/admin/video/access', { video_access: 'paid' }, { cookie: admin });
  assert.equal(r.headers.get('location'), '/admin/video');
  assert.equal(flashOf(r), 'Fans need a video pass to watch game video.');
  assert.match(await page('/admin/video', admin), /value="paid" checked/);

  // free to watch, from the game's page in the office
  const fg = replayGame(current().id, 13);
  const gp = await page(`/admin/games/${fg.id}`, admin);
  assert.match(gp, /<input type="hidden" name="free_video_shown" value="1"><input type="checkbox" name="free_video" value="1" >/);
  const fields = { home_team_id: fg.home_team_id, away_team_id: fg.away_team_id, date: fg.date, time: fg.time, game_type: 'regular' };
  r = await form(`/admin/games/${fg.id}`, { ...fields, free_video_shown: '1', free_video: '1' }, { cookie: admin });
  assert.equal(flashOf(r), 'Game saved');
  assert.equal(db.get('SELECT free_video FROM games WHERE id = ?', fg.id).free_video, 1);
  assert.ok(await plays(fg, fan));
  r = await form(`/admin/games/${fg.id}`, fields, { cookie: admin });
  assert.equal(db.get('SELECT free_video FROM games WHERE id = ?', fg.id).free_video, 1, 'a form without the box leaves it');
  await form(`/admin/games/${fg.id}`, { ...fields, free_video_shown: '1' }, { cookie: admin });
  assert.equal(db.get('SELECT free_video FROM games WHERE id = ?', fg.id).free_video, 0);
});

test('deleting an account stops its monthly pass first, so it is never charged again', async () => {
  const email = 'leaving@example.test', fan = await signupFan(email);
  const s = await checkout(fan, { kind: 'month' });
  pay(s.id);
  await comeBack(s, fan);
  const p = db.get('SELECT * FROM passes WHERE checkout_id = ?', s.id);
  assert.match(await page('/account', fan), /ends your video passes \(your monthly pass is cancelled and not charged again\)/);
  // Stripe can't be reached: the account stays, so the pass can still be stopped
  sfs.fail = (m, path) => (m === 'DELETE' && path.startsWith('/v1/subscriptions/') ? [500, null, 'Try again'] : null);
  let r = await form('/account/delete', { current: 'watch-the-game-1' }, { cookie: fan });
  sfs.fail = null;
  assert.equal(flashOf(r), "Your account wasn't deleted: we couldn't stop your monthly pass at the payment service. Try again in a few minutes.");
  assert.ok(db.get('SELECT 1 FROM users WHERE email = ?', email));
  assert.equal(sfs.subs.get(p.subscription_id).status, 'active');
  r = await form('/account/delete', { current: 'watch-the-game-1' }, { cookie: fan });
  assert.equal(flashOf(r), 'Your account was deleted.');
  assert.equal(sfs.subs.get(p.subscription_id).status, 'canceled');
  assert.equal(db.get('SELECT 1 FROM users WHERE email = ?', email), undefined);
  const after = passOf(p.id);
  assert.equal(after.user_id, null, 'the sale stays in the records, without the account');
  assert.equal(after.status, 'ended');
  assert.match(await page('/admin/passes?show=all', await as('admin')), /<span class="muted">Deleted account<\/span>/);

  // a pass whose renewal failed is stopped too: Stripe would try the card again
  const email3 = 'behind@example.test', fan3 = await signupFan(email3);
  const s3 = await checkout(fan3, { kind: 'month' });
  pay(s3.id);
  await comeBack(s3, fan3);
  const sub3 = sfs.sessions.get(s3.id).subscription;
  sfs.subs.get(sub3).status = 'past_due';
  await notice('customer.subscription.updated', sfs.subs.get(sub3));
  assert.equal(db.get('SELECT status FROM passes WHERE checkout_id = ?', s3.id).status, 'past_due');
  r = await form('/account/delete', { current: 'watch-the-game-1' }, { cookie: fan3 });
  assert.equal(flashOf(r), 'Your account was deleted.');
  assert.equal(sfs.subs.get(sub3).status, 'canceled');

  // the office deleting a fan does the same
  const email2 = 'removed@example.test', fan2 = await signupFan(email2);
  const s2 = await checkout(fan2, { kind: 'month' });
  pay(s2.id);
  await comeBack(s2, fan2);
  const sub2 = sfs.sessions.get(s2.id).subscription;
  const id2 = userId(email2);
  r = await form(`/admin/fans/${id2}/delete`, {}, { cookie: await as('admin') });
  assert.equal(flashOf(r), `The account for ${email2} was deleted.`);
  assert.equal(sfs.subs.get(sub2).status, 'canceled');
});

test('buying is for the fan who asks, from this site, a few times at most', async () => {
  const g = replayGame(current().id, 14);
  const fan = await signupFan('careful@example.test');
  // from another site: refused
  let r = await form('/passes/buy', { kind: 'game', game: g.id }, { cookie: fan, headers: { Origin: 'https://evil.example' } });
  assert.equal(r.status, 403);
  // where checkout returns to stays on this site
  const s = await checkout(fan, { kind: 'game', game: g.id, back: '//evil.example/x' });
  assert.equal(s.sent.cancel_url, `${base}/games/${g.id}#watch`);
  assert.ok(s.sent.success_url.endsWith(`&back=${encodeURIComponent(`/games/${g.id}#watch`)}`));
  const s2 = await checkout(fan, { kind: 'season', back: 'https://evil.example/' });
  assert.equal(s2.sent.cancel_url, `${base}/passes`);
  // a few checkouts at most in 10 minutes
  require('../src/routes/passes').buying.clear();
  let n = 0;
  for (; n < 25; n++) {
    r = await form('/passes/buy', { kind: 'season' }, { cookie: fan });
    if (r.status !== 303) break;
  }
  assert.equal(n, 20);
  assert.equal(flashOf(r), 'Too many tries. Wait a few minutes, then try again.');
});

// a request exactly as sent, with a Host header of our choosing (fetch doesn't send one)
function hostRequest(method, path, host, { cookie, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? new URLSearchParams(body).toString() : '';
    const req = http.request(base + path, { method, headers: { Host: host, Origin: `http://${host}`, 'X-Forwarded-For': nextAddr(), ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data) } : {}) } }, r => {
      const chunks = [];
      r.on('data', c => chunks.push(c));
      r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test('on a team’s own domain, passes are bought on the same address the fan signed in on', async () => {
  const t = teams()[0], host = 'stallions-hockey.example';
  db.update('teams', t.id, { custom_domain: host });
  try {
    // the team's site is what the domain shows...
    let r = await hostRequest('GET', '/', host);
    assert.equal(r.status, 200);
    assert.match(r.body, new RegExp(t.name));
    // ...but the passes are the league's, on the same address
    r = await hostRequest('GET', '/passes', host);
    assert.equal(r.status, 200);
    assert.match(r.body, /<h1>Video passes<\/h1>/);
    const g = replayGame(current().id, 2), fan = await signupFan('teamsite@example.test');
    r = await hostRequest('POST', '/passes/buy', host, { cookie: fan, body: { kind: 'game', game: g.id, back: `/games/${g.id}#watch` } });
    assert.equal(r.status, 303);
    const s = sfs.sessions.get(/\/c\/pay\/(cs_test_\w+)$/.exec(r.headers.location)[1]);
    assert.ok(s.success_url.startsWith(`http://${host}/passes/done?session_id=`), 'Stripe sends the fan back to where they are signed in');
    assert.equal(s.cancel_url, `http://${host}/games/${g.id}#watch`);
    pay(s.id);
    const u = new URL(s.success_url.replace('{CHECKOUT_SESSION_ID}', s.id));
    r = await hostRequest('GET', u.pathname + u.search, host, { cookie: fan });
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, `/games/${g.id}#watch`);
    assert.equal(lastPass().status, 'active');
    assert.equal(lastPass().game_id, g.id);
  } finally {
    db.update('teams', t.id, { custom_domain: null });
  }
});
