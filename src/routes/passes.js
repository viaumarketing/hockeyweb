'use strict';
// Video passes on the public site: the passes page, buying one (on Stripe's checkout page, or the
// demo league's demo checkout), coming back from checkout, and a fan's month pass: stop or keep
// renewing it, and Stripe's billing page for receipts and cards.
const express = require('express');
const { get, all } = require('../db');
const auth = require('../lib/auth');
const acct = require('../lib/accounts');
const passes = require('../lib/passes');
const video = require('../lib/video');
const st = require('../lib/stats');
const fmt = require('../lib/format');
const { getSettings, currentSeason } = require('../lib/settings');
const { back, str } = require('./admin-util');
const { safeNext } = require('./auth');

const router = express.Router();
const buying = acct.limiter(10 * 60e3, 20);   // checkouts one fan can start in 10 minutes

router.use(['/passes', '/account/passes', '/account/billing'], (req, res, next) => {
  if (req.user || req.method !== 'GET' || req.path !== '/passes') res.set('Cache-Control', 'no-store');
  next();
});

// the address checkout sends the fan back to: the one they're on, where they're signed in
const hereOrigin = req => `${req.protocol}://${req.get('host')}`;
// a game fans can buy a pass for: streamed here, and not called off
function passGame(id) {
  const g = Number(id) ? get('SELECT * FROM games WHERE id = ?', Number(id)) : null;
  return g && video.stateOf(g) ? g : null;
}
const named = kind => passes.KIND_NAMES[kind].toLowerCase();

// What a fan asked to buy, checked: { kind, game, backTo } or { stop: [url, message, isError] }
function wanted(req, src) {
  const kind = str(src.kind), gameId = Number(src.game) || null;
  const backTo = safeNext(str(src.back), gameId ? `/games/${gameId}#watch` : '/passes');
  const here = gameId ? `/passes?game=${gameId}` : '/passes';
  if (auth.isStaff(req.user)) return { stop: [backTo, 'League staff can always watch: no pass needed.'] };
  if (video.access() !== 'paid') return { stop: [backTo, 'Game video is free to watch: no pass needed.'] };
  if (!passes.KINDS.includes(kind) || !passes.prices()[kind]) return { stop: [here, "That pass isn't for sale.", true] };
  if (!passes.onSale()) return { stop: [here, "Video passes aren't on sale right now.", true] };
  const game = kind === 'game' ? passGame(gameId) : null;
  if (kind === 'game' && !game) return { stop: ['/passes', "That game isn't streamed here. Choose one on the Watch page.", true] };
  const season = currentSeason();
  if (kind === 'season' && !season) return { stop: [here, "There's no season on sale.", true] };
  const ent = passes.entitlements(req.user.id);
  if (ent.all) return { stop: [backTo, 'You have a monthly pass: it lets you watch every game.'] };
  if (kind === 'game' && video.canWatch(req.user, game)) return { stop: [backTo, 'You can already watch this game.'] };
  if (kind === 'season' && ent.seasons.has(season.id)) return { stop: [backTo, `You already have the ${season.name} season pass.`] };
  if (kind === 'month' && get("SELECT 1 FROM passes WHERE user_id = ? AND kind = 'month' AND status IN ('pending', 'past_due')", req.user.id)) {
    return { stop: ['/account#passes', 'Your monthly pass is waiting on a payment. Update your card on Stripe\'s billing page.', true] };
  }
  return { kind, game, season, backTo, here };
}

// ---------- the passes page ----------
router.get('/passes', (req, res) => {
  if (req.user) res.set('Cache-Control', 'private, no-store');
  const a = video.access();
  const raw = Number(req.query.game) ? get('SELECT * FROM games WHERE id = ?', Number(req.query.game)) : null;
  const game = raw && video.stateOf(raw) ? st.decorateGames([raw])[0] : null;
  const ent = req.user ? passes.entitlements(req.user.id) : null;
  const mine = req.user ? all("SELECT * FROM passes WHERE user_id = ? AND status IN ('active', 'past_due', 'pending') ORDER BY id DESC LIMIT 20", req.user.id) : [];
  res.render('public/passes', {
    title: 'Video passes',
    description: `Watch every ${getSettings().league_name} game live, and the replays: buy a pass for one game, a month or the season.`,
    a, game, offer: passes.offer(game), all: passes.offer(null), noGame: raw && !game ? raw : null,
    canGame: game ? video.canWatch(req.user, game) : false, hasAll: !!(ent && passes.coversAll(ent)), monthAll: !!(ent && ent.all),
    mine: mine.map(p => ({ ...p, d: passes.describe(p) })).filter(p => p.d.live || p.status !== 'active'),
    staff: auth.isStaff(req.user), demo: passes.demo(), season: currentSeason(), currency: passes.prices().currency.toUpperCase(),
    onSaleGame: passes.onSale() && passes.prices().game ? passes.money(passes.prices().game) : null,
  });
});

// ---------- buying ----------
router.post('/passes/buy', async (req, res) => {
  if (!req.user) {
    const g = Number(req.body.game) || null;
    return res.redirect(303, `/login?next=${encodeURIComponent(g ? `/passes?game=${g}` : '/passes')}`);
  }
  const w = wanted(req, req.body);
  if (w.stop) return back(res, ...w.stop);
  if (!buying.take('u' + req.user.id)) return back(res, w.here, 'Too many tries. Wait a few minutes, then try again.', true);
  if (passes.demo()) {
    return res.redirect(303, `/passes/demo?kind=${w.kind}${w.game ? '&game=' + w.game.id : ''}&back=${encodeURIComponent(w.backTo)}`);
  }
  try {
    const s = await passes.startCheckout({ userId: req.user.id, kind: w.kind, game: w.game, origin: hereOrigin(req), back: w.backTo });
    res.redirect(303, s.url);
  } catch (e) {
    console.error('[passes] checkout:', e.message);
    back(res, w.here, "Checkout isn't working right now. Try again in a few minutes.", true);
  }
});

// Stripe sends the fan back here once they've paid
router.get('/passes/done', async (req, res) => {
  const id = str(req.query.session_id), backTo = safeNext(str(req.query.back), '/account#passes');
  if (!/^cs_[A-Za-z0-9_]{6,250}$/.test(id) || !passes.configured()) return res.redirect(303, backTo);
  let p = null;
  try {
    p = await passes.applyCheckout(id);
  } catch (e) {
    console.error('[passes] after checkout:', e.message);
  }
  if (!p || (req.user && p.user_id !== req.user.id)) {
    return back(res, backTo, "Thanks! We're confirming your payment: your pass shows on your account page in a few minutes.");
  }
  if (p.status === 'pending') return back(res, backTo, `Thanks! Your payment is on its way: your ${named(p.kind)} starts as soon as it goes through.`);
  if (p.status !== 'active') return back(res, backTo, "Your payment didn't go through, so you weren't charged. Try again, or use another card.", true);
  back(res, backTo, `Thanks! Your ${named(p.kind)} is active. Enjoy the game!`);
});

// ---------- the demo league's checkout: no card, no charge ----------
router.get('/passes/demo', auth.requireLogin, (req, res) => {
  if (!passes.demo()) return res.redirect('/passes');
  const w = wanted(req, req.query);
  if (w.stop) return back(res, ...w.stop);
  const p = passes.prices();
  res.set('Cache-Control', 'no-store');
  res.render('public/pass-demo', {
    title: 'Checkout (demo)', w, label: passes.labelFor(w.kind, w.game, w.season && w.season.id), price: passes.money(p[w.kind], p.currency) + (w.kind === 'month' ? ' a month' : ''),
    teams: w.game ? st.decorateGames([w.game])[0] : null,
  });
});
router.post('/passes/demo', auth.requireLogin, (req, res) => {
  if (!passes.demo()) return res.redirect(303, '/passes');
  const w = wanted(req, req.body);
  if (w.stop) return back(res, ...w.stop);
  const p = passes.prices();
  passes.grant({ userId: req.user.id, kind: w.kind, gameId: w.game ? w.game.id : null, seasonId: w.season && w.kind === 'season' ? w.season.id : null, source: 'demo', amount: p[w.kind], currency: p.currency });
  back(res, w.backTo, `Your ${named(w.kind)} is active. This was the demo checkout: no card was charged.`);
});

// ---------- a fan's month pass ----------
async function renewal(req, res, renew) {
  const p = passes.passById(req.params.id);
  if (!p || p.user_id !== req.user.id || p.kind !== 'month') return back(res, '/account#passes', 'That pass was not found.', true);
  if (p.source !== 'stripe' || !p.subscription_id || !['active', 'past_due'].includes(p.status)) return back(res, '/account#passes', "This pass doesn't renew.", true);
  let now;
  try {
    // its renewal failed: stopping it ends it now, so Stripe doesn't try the card again
    if (!renew && p.status === 'past_due') {
      await passes.cancelNow(p);
      return back(res, '/account#passes', "Your monthly pass is stopped: the payment that failed won't be tried again.");
    }
    now = await passes.setRenewal(p, renew);
  } catch (e) {
    console.error('[passes] renewal:', e.message);
    return back(res, '/account#passes', "Couldn't reach the payment service. Try again in a few minutes.", true);
  }
  const until = now && now.ends_at ? fmt.fmtDate(fmt.localParts(now.ends_at, getSettings().timezone).date, 'long').replace(/^\w+, /, '') : '';
  back(res, '/account#passes', renew ? 'Your monthly pass will keep renewing.' : `Your monthly pass won't renew.${until ? ` You can watch until ${until}.` : ''}`);
}
router.post('/account/passes/:id/cancel', auth.requireLogin, (req, res) => renewal(req, res, false));
router.post('/account/passes/:id/resume', auth.requireLogin, (req, res) => renewal(req, res, true));

// Stripe's billing page: receipts, the card on file, cancelling
router.post('/account/billing', auth.requireLogin, async (req, res) => {
  if (!passes.configured()) return back(res, '/account#passes', 'Payments are not set up.', true);
  try {
    const url = await passes.portalUrl(req.user.id, `${hereOrigin(req)}/account#passes`);
    if (!url) return back(res, '/account#passes', "You haven't paid for a pass yet.", true);
    res.redirect(303, url);
  } catch (e) {
    console.error('[passes] billing page:', e.message);
    back(res, '/account#passes', "Stripe's billing page isn't available right now. Try again in a few minutes.", true);
  }
});

router.buying = buying;   // for the tests
module.exports = router;
