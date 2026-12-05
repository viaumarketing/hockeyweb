'use strict';
// Video passes. When game video needs a pass (video_access 'paid'), fans buy one on the payment
// service's own checkout page (Stripe):
//
//  - a game pass: one game, live and its replay
//  - a month pass: every game, live and replays; it renews each month until cancelled (a Stripe
//    subscription)
//  - a season pass: every game of the current season, the playoffs included, and their replays
//
// The site never sees a card. Checkout sends the fan back here, and Stripe also tells the site (a
// webhook) when a payment goes through, a month renews or ends, or a payment is refunded; month
// passes near their renewal are asked about again in case a notice didn't come. Games the office
// marks free to watch need only an account. The office can also give passes, refund and cancel.
//
// Without Stripe set up, the demo league sells passes through a demo checkout: no card, no charge.

const crypto = require('crypto');
const { all, get, run, insert, quiet } = require('../db');
const { getSettings, currentSeason } = require('./settings');
const { getSecret, setSecret } = require('./secrets');
const fmt = require('./format');

const API_VERSION = '2026-11-18.endive';
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const KINDS = ['game', 'month', 'season'];
const CURRENCIES = ['cad', 'usd', 'eur', 'gbp', 'aud', 'nzd'];
// a month pass still plays this long after its month ends, while the renewal's notice is on its way
const GRACE = DAY;
const EVENTS = [
  'checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed',
  'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'invoice.paid', 'invoice.payment_failed', 'charge.refunded',
];

// ---------------------------------------------------------------------------
// The payment service
// ---------------------------------------------------------------------------
const secretKey = () => String(process.env.STRIPE_SECRET_KEY || '').trim();
const configured = () => !!secretKey();
// test keys take Stripe's test cards only; nothing is charged
const mode = () => (/^[a-z]+_live_/.test(secretKey()) ? 'live' : 'test');
function keyProblem() {
  const k = secretKey();
  if (!k) return null;
  if (/^pk_/.test(k)) return 'STRIPE_SECRET_KEY holds the publishable key (pk_…). Use the secret key (sk_…).';
  if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(k)) return "STRIPE_SECRET_KEY doesn't look like a Stripe secret key (sk_live_… or sk_test_…).";
  return null;
}
const apiBase = () => String(process.env.STRIPE_API_BASE || 'https://api.stripe.com').replace(/\/+$/, '');
const demo = () => !configured() && !!process.env.DEMO_SIMULATOR;
// passes can be bought: Stripe is set up, or the demo league's demo checkout
const onSale = () => (configured() && !keyProblem()) || demo();

class PaymentError extends Error {}

// Stripe takes form fields: nested values as a[b][c], lists as a[0]
function formFields(obj, prefix = '', out = []) {
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') formFields(Array.isArray(v) ? Object.fromEntries(v.map((x, i) => [i, x])) : v, key, out);
    else out.push([key, String(v)]);
  }
  return out;
}

async function stripe(method, path, params) {
  const key = secretKey();
  if (!key) throw new PaymentError('Stripe is not set up (STRIPE_SECRET_KEY)');
  const fields = params ? new URLSearchParams(formFields(params)).toString() : '';
  const send = method !== 'GET' && method !== 'DELETE' && params;
  let res;
  try {
    res = await fetch(`${apiBase()}/v1${path}${!send && fields ? '?' + fields : ''}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': API_VERSION, ...(send ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
      body: send ? fields : undefined,
      signal: AbortSignal.timeout(20000),
    });
  } catch (e) {
    throw new PaymentError(`Couldn't reach Stripe: ${e.name === 'TimeoutError' ? 'no answer in 20 seconds' : e.message}`);
  }
  const text = await res.text().catch(() => '');
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch { j = null; }
  if (!res.ok) {
    const er = (j && j.error) || {};
    const e = new PaymentError(`Stripe said: ${er.message || `HTTP ${res.status}`}`);
    Object.assign(e, { status: res.status, code: er.code || null, param: er.param || null });
    throw e;
  }
  return j || {};
}
const idOf = x => (typeof x === 'string' ? x : x && typeof x === 'object' ? x.id : null) || null;
const safeId = (id, prefix) => typeof id === 'string' && new RegExp(`^${prefix}_[A-Za-z0-9_]{6,250}$`).test(id);

// ---------------------------------------------------------------------------
// Prices and what's on sale
// ---------------------------------------------------------------------------
// a price in cents, or null: not sold (Stripe's smallest charge is about 50 cents)
function cents(v) {
  const n = Number(v);
  return v !== '' && v != null && Number.isInteger(n) && n >= 50 && n <= 1000000 ? n : null;
}
function prices() {
  const s = getSettings();
  return { game: cents(s.pass_game), month: cents(s.pass_month), season: cents(s.pass_season), currency: CURRENCIES.includes(s.pass_currency) ? s.pass_currency : 'cad' };
}
function money(amount, currency) {
  const cur = String(currency || prices().currency).toUpperCase();
  try {
    return new Intl.NumberFormat('en-CA', { style: 'currency', currency: cur, currencyDisplay: 'narrowSymbol' }).format((Number(amount) || 0) / 100);
  } catch {
    return `${((Number(amount) || 0) / 100).toFixed(2)} ${cur}`;
  }
}
// "4.99" typed in the office, as cents; '' when empty; null when it isn't a price
function parsePrice(v) {
  const t = String(v == null ? '' : v).replace(/[$€£\s,]/g, '');
  if (!t) return '';
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(t)) return null;
  const n = Math.round(Number(t) * 100);
  return n >= 50 ? n : null;
}

const KIND_NAMES = { game: 'Game pass', month: 'Monthly pass', season: 'Season pass' };
// "Jan 4, 2027": a game's date, or when a pass ends (ms)
const shortDate = d => { const iso = typeof d === 'number' ? fmt.localParts(d, getSettings().timezone).date : d; return `${fmt.fmtDate(iso, 'day')}, ${iso.slice(0, 4)}`; };
function seasonName(id) {
  const s = id ? get('SELECT name FROM seasons WHERE id = ?', id) : null;
  return s ? s.name : '';
}
function gameTeams(g) {
  const tm = require('./stats').teamsMap().map;
  return { home: tm.get(g.home_team_id), away: tm.get(g.away_team_id) };
}
// what a pass is sold as: "Game pass · BRK at STB, Dec 5"
function labelFor(kind, game, seasonId) {
  if (kind === 'game' && game) {
    const { home, away } = gameTeams(game);
    return `Game pass · ${away ? away.abbr : '?'} at ${home ? home.abbr : '?'}, ${shortDate(game.date)}`;
  }
  if (kind === 'season') return `Season pass · ${seasonName(seasonId) || 'season'}`;
  return 'Monthly pass';
}

// The passes on sale that would let a fan watch game g; without g, those for every game
function offer(g) {
  if (!onSale()) return [];
  const p = prices(), season = currentSeason(), out = [];
  if (g && p.game) out.push({ kind: 'game', amount: p.game, name: 'This game', what: 'Live and its replay' });
  if (p.month) out.push({ kind: 'month', amount: p.month, per: 'month', name: 'Every game', what: 'Renews monthly. Cancel any time.' });
  if (p.season && season && (!g || g.season_id === season.id)) out.push({ kind: 'season', amount: p.season, name: `The ${season.name} season`, what: 'Every game, playoffs included', seasonId: season.id });
  return out.map(o => ({ ...o, price: money(o.amount, p.currency) + (o.per ? ` a ${o.per}` : '') }));
}

// ---------------------------------------------------------------------------
// What a fan may watch
// ---------------------------------------------------------------------------
// Their passes now: every game (a month pass), the games of some seasons, some games
function entitlements(userId, now = Date.now()) {
  const out = { all: false, seasons: new Set(), games: new Set() };
  if (!userId) return out;
  for (const p of all("SELECT kind, game_id, season_id, status, ends_at FROM passes WHERE user_id = ? AND status IN ('active', 'past_due')", userId)) {
    if (p.kind === 'month') {
      if (p.ends_at && p.ends_at + GRACE > now) out.all = true;
    } else if (p.status === 'active') {
      if (p.kind === 'season' && p.season_id) out.seasons.add(p.season_id);
      if (p.kind === 'game' && p.game_id) out.games.add(p.game_id);
    }
  }
  return out;
}
const covers = (ent, g) => !!g && (ent.all || ent.games.has(g.id) || ent.seasons.has(g.season_id));
// every game this season, and every replay of it: a month pass, or this season's pass
function coversAll(ent) {
  const cur = currentSeason();
  return ent.all || (!!cur && ent.seasons.has(cur.id));
}

// ---------------------------------------------------------------------------
// Keeping passes
// ---------------------------------------------------------------------------
// Passes change no page anyone else sees, so writing them leaves the cached pages and stats alone
const passInsert = f => quiet(() => insert('passes', f));
function passUpdate(id, f) {
  const keys = Object.keys(f);
  if (!keys.length) return;
  quiet(() => run(`UPDATE passes SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map(k => (f[k] === undefined ? null : typeof f[k] === 'boolean' ? Number(f[k]) : f[k])), id));
}
const passById = id => get('SELECT * FROM passes WHERE id = ?', Number(id)) || null;

// A pass given by the office, or bought at the demo checkout
function grant({ userId, kind, gameId = null, seasonId = null, source, amount = 0, currency = null, note = null, by = null, days = 30 }) {
  const now = Date.now();
  const game = gameId ? get('SELECT * FROM games WHERE id = ?', gameId) : null;
  const id = passInsert({
    user_id: userId, kind, game_id: kind === 'game' ? gameId : null, season_id: kind === 'season' ? seasonId : game ? game.season_id : null,
    status: 'active', source, label: kind === 'month' && source === 'office' ? `Every-game pass · ${days} days` : labelFor(kind, game, seasonId), amount, currency: currency || prices().currency,
    starts_at: now, ends_at: kind === 'month' ? now + days * DAY : null, renews: 0, note, created_by: by, created_at: now, updated_at: now,
  });
  return passById(id);
}

// A month pass as its subscription says
function subFields(sub, now = Date.now()) {
  const items = (sub.items && Array.isArray(sub.items.data) ? sub.items.data : []);
  const end = Math.max(0, ...items.map(i => Number(i.current_period_end) || 0)) * 1000 || null;
  const start = Math.max(0, ...items.map(i => Number(i.current_period_start) || 0)) * 1000 || null;
  const cancelAt = Number(sub.cancel_at) * 1000 || null;
  switch (sub.status) {
    case 'active':
    case 'trialing':
      return { status: 'active', ends_at: cancelAt && end ? Math.min(cancelAt, end) : end || cancelAt, renews: sub.cancel_at_period_end || cancelAt ? 0 : 1 };
    case 'past_due':   // this month's payment failed: Stripe tries again; the pass plays a day past the month it paid for
      return { status: 'past_due', ends_at: start || end, renews: 1 };
    case 'incomplete':
      return { status: 'pending', renews: 0 };
    default:           // canceled, incomplete_expired, unpaid, paused
      return { status: 'ended', ends_at: Math.min(Number(sub.ended_at) * 1000 || now, now), renews: 0 };
  }
}

async function getSubscription(id) {
  if (!safeId(id, 'sub')) throw new PaymentError('Not a subscription');
  return stripe('GET', `/subscriptions/${id}`);
}

// Bring a month pass up to date with its subscription
async function syncSubscription(subOrId) {
  const sub = typeof subOrId === 'object' && subOrId ? subOrId : await getSubscription(subOrId);
  if (!sub || !sub.id) return null;
  const p = get('SELECT * FROM passes WHERE subscription_id = ? ORDER BY id DESC LIMIT 1', sub.id);
  if (!p) return null;   // not a pass, or its checkout isn't recorded yet (which reads the subscription itself)
  const now = Date.now();
  passUpdate(p.id, { ...subFields(sub, now), checked_at: now, updated_at: now });
  return passById(p.id);
}

// Payment news only moves a game or season pass forward: a late notice can't undo a refund
const RANK = { pending: 0, failed: 1, active: 2, ended: 3, refunded: 3 };

// A finished checkout becomes the fan's pass, once (the checkout's id is kept with it). Asked from
// the page Stripe sends the fan back to, and from Stripe's notices.
async function applyCheckout(idOrSession, { failed = false } = {}) {
  let s = idOrSession;
  if (typeof s === 'string') {
    if (!safeId(s, 'cs')) return null;
    s = await stripe('GET', `/checkout/sessions/${s}`);
  }
  const m = (s && s.metadata) || {};
  if (!s || !safeId(s.id, 'cs') || !KINDS.includes(m.pass) || s.status !== 'complete') return null;   // not a pass (the league may sell other things), or not paid for
  const kind = m.pass, now = Date.now();
  const paid = s.payment_status === 'paid' || s.payment_status === 'no_payment_required';
  let f;
  if (kind === 'month') {
    const subId = idOf(s.subscription);
    if (!subId) return null;
    const sub = typeof s.subscription === 'object' && s.subscription.items ? s.subscription : await getSubscription(subId);
    f = { ...subFields(sub, now), subscription_id: subId, checked_at: now };
  } else {
    f = { status: failed ? 'failed' : paid ? 'active' : 'pending', payment_id: idOf(s.payment_intent) };
  }
  const cur = get('SELECT * FROM passes WHERE checkout_id = ?', s.id);
  if (cur) {
    if (kind !== 'month' && RANK[f.status] <= RANK[cur.status]) return cur;
    passUpdate(cur.id, { ...f, payment_id: f.payment_id || cur.payment_id, updated_at: now });
    return passById(cur.id);
  }
  const userId = Number(m.user_id) || Number(s.client_reference_id) || null;
  const user = userId ? get('SELECT id FROM users WHERE id = ?', userId) : null;
  const game = kind === 'game' && Number(m.game_id) ? get('SELECT * FROM games WHERE id = ?', Number(m.game_id)) : null;
  const seasonId = kind === 'season' ? Number(m.season_id) || null : game ? game.season_id : null;
  const id = passInsert({
    user_id: user ? user.id : null, kind, game_id: game ? game.id : null, season_id: seasonId,
    source: 'stripe', label: labelFor(kind, game, seasonId), amount: Number(s.amount_total) || 0, currency: String(s.currency || prices().currency).toLowerCase(),
    starts_at: now, renews: 0, checkout_id: s.id, ...f, created_at: now, updated_at: now,
  });
  return passById(id);
}

// ---------------------------------------------------------------------------
// Buying
// ---------------------------------------------------------------------------
// The fan's customer at Stripe, kept up to date with their email (receipts go there). One for
// each mode: test customers don't exist in live mode.
async function customerFor(userId) {
  const u = get('SELECT id, email, name, stripe_customer FROM users WHERE id = ?', userId);
  const [m, id] = String(u.stripe_customer || '').split(':');
  const fields = { email: u.email, ...(u.name ? { name: u.name } : {}), metadata: { user_id: String(u.id) } };
  if (m === mode() && safeId(id, 'cus')) {
    try {
      await stripe('POST', `/customers/${id}`, fields);
      return id;
    } catch (e) {
      if (e.code !== 'resource_missing') throw e;   // deleted at Stripe: a new one
    }
  }
  const c = await stripe('POST', '/customers', fields);
  if (!safeId(c.id, 'cus')) throw new PaymentError('Stripe did not send back a customer');
  quiet(() => run('UPDATE users SET stripe_customer = ? WHERE id = ?', `${mode()}:${c.id}`, u.id));
  return c.id;
}

// Stripe's checkout page for a pass. back: the page to return to (a path on this site).
async function startCheckout({ userId, kind, game, origin, back }) {
  const p = prices(), amount = p[kind];
  if (!amount) throw new PaymentError('That pass is not for sale');
  const s = getSettings(), season = kind === 'season' ? currentSeason() : null;
  let name, description;
  if (kind === 'game') {
    const { home, away } = gameTeams(game);
    name = `Game pass: ${away.city} ${away.name} at ${home.city} ${home.name}`;
    description = `${fmt.fmtDate(game.date, 'long')}${game.time ? ', ' + fmt.fmtTime(game.time) : ''}. Watch it live and its replay on the ${s.league_name} website.`;
  } else if (kind === 'month') {
    name = `${s.league_short} monthly video pass`;
    description = `Every ${s.league_name} game, live and replays. Renews monthly until cancelled.`;
  } else {
    name = `${s.league_short} ${season.name} season pass`;
    description = `Every game of the ${season.name} season, playoffs included, live and replays.`;
  }
  const meta = { pass: kind, user_id: String(userId), ...(game ? { game_id: String(game.id) } : {}), ...(season ? { season_id: String(season.id) } : {}) };
  const sub = kind === 'month';
  const customer = await customerFor(userId);
  const r = await stripe('POST', '/checkout/sessions', {
    mode: sub ? 'subscription' : 'payment',
    customer,
    client_reference_id: String(userId),
    line_items: [{ quantity: 1, price_data: { currency: p.currency, unit_amount: amount, product_data: { name: name.slice(0, 250), description: description.slice(0, 500) }, ...(sub ? { recurring: { interval: 'month' } } : {}) } }],
    metadata: meta,
    ...(sub ? { subscription_data: { metadata: meta, description: name.slice(0, 500) } } : { payment_intent_data: { metadata: meta, description: name.slice(0, 500) } }),
    allow_promotion_codes: true,
    success_url: `${origin}/passes/done?session_id={CHECKOUT_SESSION_ID}&back=${encodeURIComponent(back || '/account')}`,
    cancel_url: `${origin}${back || '/passes'}`,
  });
  if (!r.url || !/^https?:\/\//.test(r.url)) throw new PaymentError('Stripe did not send back a checkout page');
  return r;
}

// Stripe's page where a fan sees their receipts, changes their card or cancels a month pass
async function portalConfig(fresh) {
  const c = getSecret('stripe.portal');
  if (!fresh && c && c.mode === mode() && c.id) return c.id;
  const s = getSettings();
  const r = await stripe('POST', '/billing_portal/configurations', {
    business_profile: { headline: `${s.league_name} video passes`.slice(0, 60) },
    features: {
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: 'at_period_end' },
    },
    metadata: { site: 'hockeyweb' },
  });
  if (!safeId(r.id, 'bpc')) throw new PaymentError('Stripe did not send back the billing page settings');
  setSecret('stripe.portal', { id: r.id, mode: mode(), at: Date.now() });
  return r.id;
}
async function portalUrl(userId, returnUrl) {
  const u = get('SELECT stripe_customer FROM users WHERE id = ?', userId);
  const [m, cus] = String((u && u.stripe_customer) || '').split(':');
  if (m !== mode() || !safeId(cus, 'cus')) return null;
  const open = async cfg => stripe('POST', '/billing_portal/sessions', { customer: cus, return_url: returnUrl, ...(cfg ? { configuration: cfg } : {}) });
  let cfg = null;
  try { cfg = await portalConfig(); } catch { cfg = null; }   // the account's own billing page settings, if saved in Stripe's Dashboard
  let r;
  try {
    r = await open(cfg);
  } catch (e) {
    if (!(cfg && e.code === 'resource_missing' && e.param === 'configuration')) throw e;
    r = await open(await portalConfig(true));
  }
  return r.url && /^https?:\/\//.test(r.url) ? r.url : null;
}

// A fan stops their month pass at the end of the month paid for, or keeps it after all
async function setRenewal(p, renew) {
  const sub = await getSubscription(p.subscription_id);
  const params = renew && sub.cancel_at && !sub.cancel_at_period_end ? { cancel_at: '' } : { cancel_at_period_end: !renew };
  return syncSubscription(await stripe('POST', `/subscriptions/${sub.id}`, params));
}

// ---------------------------------------------------------------------------
// The office: refunds, cancelling, deleting accounts
// ---------------------------------------------------------------------------
async function refund(p) {
  if (p.source === 'stripe') {
    if (p.kind === 'month' || !safeId(p.payment_id, 'pi')) throw new PaymentError("This pass can't be refunded here: refund it in Stripe's Dashboard");
    try {
      await stripe('POST', '/refunds', { payment_intent: p.payment_id, metadata: { pass_id: String(p.id) } });
    } catch (e) {
      if (e.code !== 'charge_already_refunded') throw e;
    }
  }
  passUpdate(p.id, { status: 'refunded', renews: 0, updated_at: Date.now() });
  return passById(p.id);
}

// A month pass ends now (the month already paid for isn't refunded)
async function cancelNow(p) {
  if (p.source === 'stripe' && p.subscription_id) {
    try {
      const sub = await stripe('DELETE', `/subscriptions/${encodeURIComponent(p.subscription_id)}`);
      await syncSubscription(sub);
    } catch (e) {
      if (e.code !== 'resource_missing') throw e;
    }
  }
  const now = Date.now(), cur = passById(p.id);
  if (cur && ['active', 'past_due', 'pending'].includes(cur.status)) passUpdate(p.id, { status: 'ended', ends_at: now, renews: 0, updated_at: now });
  return passById(p.id);
}

// Before an account is deleted: its month passes stop, so the fan isn't charged again. Throws when
// Stripe can't be reached, and the account is kept.
async function endSubscriptions(userId) {
  for (const p of all("SELECT * FROM passes WHERE user_id = ? AND kind = 'month' AND source = 'stripe' AND subscription_id IS NOT NULL AND status IN ('active', 'past_due', 'pending')", userId)) {
    await cancelNow(p);
  }
}

// ---------------------------------------------------------------------------
// Connecting Stripe (the office): check the key, ask Stripe to send notices, set up its billing page
// ---------------------------------------------------------------------------
async function connect(origin) {
  const bad = keyProblem();
  if (bad) throw new PaymentError(bad);
  const out = { hookError: null, portalError: null };
  let list;
  try {
    list = await stripe('GET', '/webhook_endpoints', { limit: 100 });
  } catch (e) {
    setSecret('stripe.check', { ok: false, at: Date.now(), mode: mode(), error: e.message });
    throw e;
  }
  const url = `${String(origin).replace(/\/+$/, '')}/hooks/stripe`;
  const eps = Array.isArray(list.data) ? list.data : [];
  const have = getSecret('stripe.webhook');
  const mine = have && have.mode === mode() && have.secret ? eps.find(e => e.id === have.id) : null;
  const sameEvents = e => EVENTS.every(x => (e.enabled_events || []).includes(x) || (e.enabled_events || []).includes('*'));
  if (!(mine && mine.url === url && mine.status !== 'disabled' && sameEvents(mine))) {
    // this site's old notice address, and any for this address whose secret the site doesn't hold
    for (const e of eps) {
      if (e.id !== (have && have.id) && e.url !== url) continue;
      try { await stripe('DELETE', `/webhook_endpoints/${encodeURIComponent(e.id)}`); } catch { /* already gone */ }
    }
    try {
      const w = await stripe('POST', '/webhook_endpoints', {
        url, enabled_events: EVENTS, api_version: API_VERSION,
        description: `${getSettings().league_name} website: video passes`.slice(0, 300), metadata: { site: 'hockeyweb' },
      });
      if (!w.secret || !safeId(w.id, 'we')) throw new PaymentError('Stripe did not send back a webhook secret');
      setSecret('stripe.webhook', { id: w.id, secret: w.secret, url, mode: mode(), at: Date.now() });
    } catch (e) {
      out.hookError = e.message;
      if (have && have.mode === mode()) setSecret('stripe.webhook', null);   // its notice address is gone (removed above, or at Stripe)
    }
  }
  try { await portalConfig(true); } catch (e) { out.portalError = e.message; }
  setSecret('stripe.check', { ok: true, at: Date.now(), mode: mode(), hookError: out.hookError, portalError: out.portalError });
  return out;
}

function status() {
  const hook = getSecret('stripe.webhook'), check = getSecret('stripe.check');
  return {
    configured: configured(), keyProblem: keyProblem(), mode: configured() ? mode() : null, demo: demo(), onSale: onSale(),
    hook: hook && hook.mode === mode() ? { url: hook.url, at: hook.at } : null, envSecret: !!process.env.STRIPE_WEBHOOK_SECRET,
    checked: check && (!configured() || check.mode === mode()) ? check : null,
  };
}

// ---------------------------------------------------------------------------
// Notices from Stripe (a webhook)
// ---------------------------------------------------------------------------
// Stripe-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>" with the secret>[,v1=...]
function verifySignature(raw, header, secret, nowMs = Date.now()) {
  if (!secret || !header) return false;
  let t = null;
  const sigs = [];
  for (const part of String(header).split(',')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === 't') t = v;
    else if (k === 'v1' && /^[a-f0-9]{64}$/i.test(v)) sigs.push(Buffer.from(v, 'hex'));
  }
  if (!/^\d{1,12}$/.test(t || '') || !sigs.length) return false;
  if (Math.abs(nowMs / 1000 - Number(t)) > 300) return false;
  const want = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest();
  return sigs.some(s => crypto.timingSafeEqual(s, want));
}

async function handleEvent(ev) {
  const o = ev && ev.data && ev.data.object;
  if (!o || typeof o !== 'object') return null;
  const ours = sub => !!sub && !!get('SELECT 1 FROM passes WHERE subscription_id = ?', sub);
  switch (ev.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.async_payment_failed':
      if (!o.metadata || !KINDS.includes(o.metadata.pass)) return null;
      return applyCheckout(o.id, { failed: ev.type === 'checkout.session.async_payment_failed' });   // asked again: Stripe's latest
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return ours(o.id) ? syncSubscription(o.id) : null;
    case 'invoice.paid':
    case 'invoice.payment_failed': {
      const sub = idOf(o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription);
      return ours(sub) ? syncSubscription(sub) : null;
    }
    case 'charge.refunded': {
      const pi = idOf(o.payment_intent);
      if (!pi || !o.refunded) return null;   // part of it refunded: the pass stays
      const p = get("SELECT * FROM passes WHERE payment_id = ? AND kind != 'month'", pi);
      if (p && p.status !== 'refunded') passUpdate(p.id, { status: 'refunded', updated_at: Date.now() });
      return p;
    }
    default:
      return null;
  }
}

async function webhook(req, res) {
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  const hook = getSecret('stripe.webhook');
  const secrets = [hook && hook.secret, String(process.env.STRIPE_WEBHOOK_SECRET || '').trim()].filter(Boolean);
  if (!secrets.length) return res.status(404).json({ error: 'Not set up' });
  if (!secrets.some(sec => verifySignature(raw, req.get('Stripe-Signature'), sec))) return res.status(400).json({ error: 'Bad signature' });
  let ev;
  try { ev = JSON.parse(raw); } catch { return res.status(400).json({ error: 'Not JSON' }); }
  try {
    await handleEvent(ev);
  } catch (e) {
    console.error('[passes] notice', ev && ev.type, e.message);
    return res.status(500).json({ error: 'Try again later' });   // Stripe sends it again
  }
  res.json({ received: true });
}

// ---------------------------------------------------------------------------
// Every 10 minutes: month passes at their renewal, and payments still on their way, in case a
// notice from Stripe didn't come
// ---------------------------------------------------------------------------
async function tick(now = Date.now()) {
  if (!configured() || keyProblem()) return;
  const due = all(`SELECT * FROM passes WHERE source = 'stripe' AND status IN ('active', 'past_due', 'pending')
    AND ((kind = 'month' AND subscription_id IS NOT NULL AND (ends_at IS NULL OR ends_at < ?)) OR (kind != 'month' AND status = 'pending' AND created_at > ?))
    AND (checked_at IS NULL OR checked_at < ?) ORDER BY id LIMIT 25`, now + 10 * MIN, now - 7 * DAY, now - 30 * MIN);
  for (const p of due) {
    quiet(() => run('UPDATE passes SET checked_at = ? WHERE id = ?', now, p.id));
    try {
      if (p.kind === 'month') await syncSubscription(p.subscription_id);
      else if (p.checkout_id) await applyCheckout(p.checkout_id);
    } catch (e) {
      // gone at Stripe (a test pass, once the live key is in): it ends
      if (e.code === 'resource_missing' && p.kind === 'month') passUpdate(p.id, { status: 'ended', renews: 0, updated_at: now });
    }
  }
}

let timer = null, busy = false;
function start() {
  if (timer) return;
  const run1 = async () => {
    if (busy) return;
    busy = true;
    try { await tick(); } catch (e) { console.error('[passes]', e.message); } finally { busy = false; }
  };
  timer = setInterval(run1, 10 * MIN);
  timer.unref();
  setTimeout(run1, 20000).unref();
}
function stop() { clearInterval(timer); timer = null; }

// ---------------------------------------------------------------------------
// For the office's page and the fan's account page
// ---------------------------------------------------------------------------
// what a pass covers and where it stands, in words
function describe(p, now = Date.now()) {
  const when = shortDate;
  let state;
  if (p.status === 'pending') state = 'Payment on its way';
  else if (p.status === 'failed') state = "Payment didn't go through";
  else if (p.status === 'refunded') state = 'Refunded';
  else if (p.status === 'ended') state = p.ends_at ? `Ended ${when(p.ends_at)}` : 'Ended';
  else if (p.kind === 'month') {
    if (p.status === 'past_due') state = 'Payment failed: update your card';
    else if (!p.ends_at || p.ends_at + GRACE <= now) state = 'Ended';
    else state = p.renews ? `Renews ${when(p.ends_at)}` : `Until ${when(p.ends_at)}`;
  } else state = 'Active';
  const live = (p.status === 'active' || p.status === 'past_due') && (p.kind !== 'month' || (p.ends_at && p.ends_at + GRACE > now));
  return { state, live, what: p.kind === 'month' ? 'Every game, live and replays' : p.kind === 'season' ? 'Every game of the season, live and replays' : 'This game, live and its replay' };
}

module.exports = {
  API_VERSION, KINDS, KIND_NAMES, CURRENCIES, EVENTS, GRACE, PaymentError,
  configured, mode, keyProblem, demo, onSale, stripe, formFields, cents, prices, money, parsePrice, labelFor, offer,
  entitlements, covers, coversAll, grant, subFields, syncSubscription, applyCheckout, passById, passUpdate,
  customerFor, startCheckout, portalUrl, setRenewal, refund, cancelNow, endSubscriptions,
  connect, status, verifySignature, handleEvent, webhook, tick, start, stop, describe, shortDate,
};
