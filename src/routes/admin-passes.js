'use strict';
// League office: video passes. Connecting the payment service (Stripe), the prices, what's been
// sold, and each pass: refund it, cancel a monthly pass, or give a fan a pass.
const express = require('express');
const { all, get } = require('../db');
const { requireRole } = require('../lib/auth');
const { setSettings, currentSeason, getSettings } = require('../lib/settings');
const st = require('../lib/stats');
const fmt = require('../lib/format');
const passes = require('../lib/passes');
const video = require('../lib/video');
const mail = require('../lib/mail');
const acct = require('../lib/accounts');
const { back, str, notFound } = require('./admin-util');

const router = express.Router();
router.use('/passes', requireRole('admin'));

const DAY = 24 * 3600e3;
const SHOW = ['active', 'all', 'refunded', 'ended'];
// a LIKE pattern for text typed in a search box: % and _ match themselves
const like = q => `%${q.replace(/[\\%_]/g, c => '\\' + c)}%`;
const backTo = req => {
  const q = str(req.body.q), show = SHOW.includes(req.body.show) ? req.body.show : '';
  const qs = new URLSearchParams({ ...(show && show !== 'active' ? { show } : {}), ...(q ? { q } : {}) }).toString();
  return `/admin/passes${qs ? '?' + qs : ''}`;
};

// Passes in use and what they brought in (before Stripe's fees)
function sales(now) {
  const cur = currentSeason();
  const row = (where, ...p) => get(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN source = 'stripe' THEN amount ELSE 0 END), 0) AS amount FROM passes WHERE ${where}`, ...p);
  return {
    month: row("kind = 'month' AND status IN ('active', 'past_due') AND ends_at + ? > ?", passes.GRACE, now),
    season: cur ? row("kind = 'season' AND season_id = ? AND status = 'active'", cur.id) : { n: 0, amount: 0 },
    game: row("kind = 'game' AND status = 'active' AND created_at > ?", now - 30 * DAY),
    refunded: row("status = 'refunded' AND updated_at > ?", now - 30 * DAY),
    season_name: cur ? cur.name : '',
  };
}
// games the office can give a pass for: the last two weeks and the next month
function giveGames() {
  const today = fmt.todayISO(getSettings().timezone);
  return st.decorateGames(all(`SELECT * FROM games WHERE date BETWEEN ? AND ? AND status NOT IN ('cancelled', 'postponed') AND auto_cancelled = 0
    ORDER BY date, time LIMIT 200`, fmt.addDays(today, -14), fmt.addDays(today, 31)));
}

router.get('/passes', (req, res) => {
  const q = str(req.query.q).slice(0, 100), show = SHOW.includes(req.query.show) ? req.query.show : 'active';
  const now = Date.now(), where = [], p = [];
  if (q) { where.push("(u.email LIKE ? ESCAPE '\\' OR u.name LIKE ? ESCAPE '\\' OR p.label LIKE ? ESCAPE '\\')"); p.push(like(q), like(q), like(q)); }
  if (show === 'active') where.push("p.status IN ('active', 'past_due', 'pending')");
  else if (show === 'refunded') where.push("p.status = 'refunded'");
  else if (show === 'ended') where.push("p.status IN ('ended', 'failed')");
  const rows = all(`SELECT p.*, u.email, u.name FROM passes p LEFT JOIN users u ON u.id = p.user_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.id DESC LIMIT 200`, ...p).map(x => ({ ...x, d: passes.describe(x, now) }));
  res.render('admin/passes', {
    title: 'Passes & Sales', ps: passes.status(), prices: passes.prices(), access: video.access(), sales: sales(now),
    rows, q, show, origin: mail.linkOrigin(req), games: giveGames(), season: currentSeason(),
    money: passes.money, CURRENCIES: passes.CURRENCIES,
  });
});

router.post('/passes/connect', async (req, res) => {
  if (!passes.configured()) return back(res, '/admin/passes', "Add STRIPE_SECRET_KEY to the site's variables first (see the steps on this page).", true);
  try {
    const r = await passes.connect(mail.linkOrigin(req));
    const bits = [`Stripe is connected${passes.mode() === 'test' ? " in test mode: only Stripe's test cards work, and nothing is charged" : ''}`];
    if (r.hookError) bits.push(`but it won't send payment notices (${r.hookError}). Passes still start when fans come back from checkout, and monthly passes are checked at each renewal`);
    if (r.portalError) bits.push(`and the fans' billing page wasn't set up (${r.portalError}): save the Customer portal settings in Stripe's Dashboard`);
    back(res, '/admin/passes', bits.join(', ') + '.', !!(r.hookError || r.portalError));
  } catch (e) {
    back(res, '/admin/passes', `Couldn't connect: ${e.message}`, true);
  }
});

router.post('/passes/prices', (req, res) => {
  const f = {}, names = { game: 'game pass', month: 'monthly pass', season: 'season pass' };
  for (const k of passes.KINDS) {
    const v = passes.parsePrice(req.body[k]);
    if (v === null) return back(res, '/admin/passes#prices', `The ${names[k]} price isn't right: type it like 4.99 (at least 0.50), or leave it empty to not sell that pass.`, true);
    f[`pass_${k}`] = v === '' ? '' : String(v);
  }
  const cur = str(req.body.currency).toLowerCase();
  if (!passes.CURRENCIES.includes(cur)) return back(res, '/admin/passes#prices', 'Choose a currency', true);
  f.pass_currency = cur;
  setSettings(f);
  const sold = passes.KINDS.filter(k => f[`pass_${k}`]).length;
  back(res, '/admin/passes#prices', sold ? 'Prices saved. They apply to passes bought from now on.' : 'Saved. No pass is for sale now.');
});

router.post('/passes/give', (req, res) => {
  const email = acct.normEmail(req.body.email), kind = str(req.body.kind);
  const u = email ? get('SELECT id, email FROM users WHERE lower(email) = ?', email) : null;
  if (!u) return back(res, '/admin/passes#give', `No account uses ${email || 'that email'}. The fan creates one first (it's free, from "Sign in" on the site).`, true);
  if (!passes.KINDS.includes(kind)) return back(res, '/admin/passes#give', 'Choose the pass', true);
  let gameId = null, seasonId = null, days = 30;
  if (kind === 'game') {
    gameId = Number(req.body.game) || null;
    if (!gameId || !get('SELECT 1 FROM games WHERE id = ?', gameId)) return back(res, '/admin/passes#give', 'Choose the game', true);
  } else if (kind === 'season') {
    const cur = currentSeason();
    if (!cur) return back(res, '/admin/passes#give', 'There is no current season', true);
    seasonId = cur.id;
  } else {
    days = Math.min(366, Math.max(1, Number.parseInt(req.body.days, 10) || 30));
  }
  const p = passes.grant({ userId: u.id, kind, gameId, seasonId, source: 'office', note: str(req.body.note).slice(0, 200) || null, by: req.user.id, days });
  back(res, '/admin/passes', `${u.email} has a free pass now: ${p.label}.`);
});

function passOr404(id) {
  const p = passes.passById(id);
  if (!p) throw notFound();
  return p;
}
const whose = p => { const u = p.user_id ? get('SELECT email FROM users WHERE id = ?', p.user_id) : null; return u ? u.email : 'a deleted account'; };

router.post('/passes/:id/refund', async (req, res) => {
  const p = passOr404(req.params.id), url = backTo(req);
  if (p.status === 'refunded') return back(res, url, 'That pass was already refunded.');
  if (p.source !== 'stripe') return back(res, url, 'Only passes paid through Stripe are refunded. End this one instead.', true);
  if (p.kind === 'month') return back(res, url, "Monthly passes are cancelled here, not refunded: refund a month's payment in Stripe's Dashboard (Payments).", true);
  try {
    await passes.refund(p);
    back(res, url, `Refunded ${passes.money(p.amount, p.currency)} to ${whose(p)} (${p.label}). The money reaches their card in 5 to 10 days; their pass has ended.`);
  } catch (e) {
    back(res, url, `Couldn't refund: ${e.message}`, true);
  }
});

router.post('/passes/:id/cancel', async (req, res) => {
  const p = passOr404(req.params.id), url = backTo(req);
  if (p.kind !== 'month' || p.source !== 'stripe') return back(res, url, 'Only monthly passes paid through Stripe are cancelled. End this one instead.', true);
  if (!['active', 'past_due', 'pending'].includes(p.status)) return back(res, url, 'That pass has already ended.');
  try {
    await passes.cancelNow(p);
    back(res, url, `Cancelled the monthly pass of ${whose(p)}: it ended now and won't be charged again. The month already paid isn't refunded; do that in Stripe's Dashboard if needed.`);
  } catch (e) {
    back(res, url, `Couldn't cancel: ${e.message}`, true);
  }
});

router.post('/passes/:id/end', (req, res) => {
  const p = passOr404(req.params.id), url = backTo(req);
  if (p.source === 'stripe') return back(res, url, 'A paid pass is refunded or cancelled instead.', true);
  if (!['active', 'past_due', 'pending'].includes(p.status)) return back(res, url, 'That pass has already ended.');
  const now = Date.now();
  passes.passUpdate(p.id, { status: 'ended', ends_at: now, renews: 0, updated_at: now });
  back(res, url, `Ended: ${p.label} (${whose(p)}).`);
});

module.exports = router;
