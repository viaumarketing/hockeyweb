/* Live scorekeeper console.
 * Built for the scorekeeper's bench on a tablet; works on a phone and a laptop.
 * - Every change is kept on this device first and sent in order, so a dropped rink Wi-Fi
 *   connection never loses a goal. Waiting changes show at once and are retried. Each carries
 *   an id, so a change the server already saved is never applied twice.
 * - Several devices can score one game (one on shots, one on goals): each listens to the live
 *   stream and refreshes when another device changes something.
 * Plain ES5 on purpose: it has to run on whatever tablet the rink has.
 */
(function () {
  'use strict';
  var root = document.getElementById('sk');
  if (!root) return;
  var API = root.getAttribute('data-api');
  var GAME = Number(root.getAttribute('data-game'));
  var app = document.getElementById('app');
  var topBar = root.querySelector('.sk-top');
  var sheetEl = document.getElementById('sheet');
  var sheetH = document.getElementById('sheet-h');
  var sheetB = document.getElementById('sheet-b');
  var sheetF = document.getElementById('sheet-f');
  var toastsEl = document.getElementById('toasts');
  var QKEY = 'hw-sk-queue-' + GAME;

  // ------------------------------------------------------------------ preferences (this device)
  function pref(k, d) { try { var v = localStorage.getItem('hw-sk-' + k); return v == null ? d : v; } catch (e) { return d; } }
  function setPref(k, v) { try { localStorage.setItem('hw-sk-' + k, String(v)); } catch (e) { /* private mode */ } }
  var tab = pref('tab', 'log');
  var timeMode = pref('timemode', 'remaining') === 'elapsed' ? 'elapsed' : 'remaining';
  var trackShooters = pref('shooters', '0') === '1';
  var autoStop = pref('autostop', '1') === '1';
  var view = pref('view-' + GAME, 'full') === 'shots' ? 'shots' : 'full';
  var preClock = pref('clockmode', 'run') === 'arena' ? 'arena' : 'run';

  // ------------------------------------------------------------------ state
  var base = null;          // the last state the server sent
  var state = null;         // base + the changes still waiting to be sent
  var queue = loadQueue();
  var flushing = false, online = true, streamUp = false, signedOut = false;
  var retryTimer = null, refreshTimer = null, postsDone = 0;
  var sentIds = {};         // queue item id -> id of the event the server created (for Undo)
  var undoAfterSend = {};   // queue item id -> true: delete it as soon as the server has it
  var mainStale = false, panelStale = false, penKey = '', ending = false;
  var cur = null;           // the open sheet
  var returnTo = null;      // a sheet to go back to when the next one closes

  // ------------------------------------------------------------------ small helpers
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad2(n) { n = String(n); return n.length < 2 ? '0' + n : n; }
  function mmss(sec) { sec = Math.max(0, Math.round(sec)); return Math.floor(sec / 60) + ':' + pad2(sec % 60); }
  function cap(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function assign(t) {
    for (var i = 1; i < arguments.length; i++) {
      var s = arguments[i];
      if (s) for (var k in s) if (Object.prototype.hasOwnProperty.call(s, k)) t[k] = s[k];
    }
    return t;
  }
  function first(arr, fn) { for (var i = 0; i < arr.length; i++) if (fn(arr[i], i)) return arr[i]; return null; }
  function uniq(arr) { var out = []; arr.forEach(function (x) { if (x && out.indexOf(x) < 0) out.push(x); }); return out; }
  function color(c) { return /^#[0-9a-fA-F]{3,8}$/.test(String(c || '')) ? c : '#334155'; }
  function ordinal(n) { return n + (['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || 'th'); }
  // time on ice typed as 18:32, 18.32 or 1832
  function parseTime(v) {
    v = String(v == null ? '' : v).trim().replace(/[.,;]/, ':');
    if (!v) return null;
    var m, s;
    if (v.indexOf(':') >= 0) { var parts = v.split(':'); m = parts[0] || '0'; s = parts[1] || '0'; }
    else if (v.length >= 3) { m = v.slice(0, -2); s = v.slice(-2); }
    else { m = v; s = '0'; }
    m = Number(m); s = Number(s);
    if (!isFinite(m) || !isFinite(s) || m < 0 || s < 0 || s >= 60) return null;
    return m * 60 + s;
  }

  // ------------------------------------------------------------------ periods and game time
  function periodLabel(p) { p = Number(p); if (!p) return ''; return p <= 3 ? ordinal(p) : (p === 4 ? 'OT' : (p - 3) + 'OT'); }
  function periodName(p) { p = Number(p) || 1; return p <= 3 ? ordinal(p) + ' period' : (p === 4 ? 'overtime' : ordinal(p - 3) + ' overtime'); }
  function startLabel(p) { return p <= 3 ? 'Start the ' + ordinal(p) + ' period' : p === 4 ? 'Start overtime' : 'Start the ' + ordinal(p - 3) + ' overtime'; }
  function periodLen(p) { var a = state.game.periodLengths || []; return a[p] || a[a.length - 1] || 1200; }
  function gameTime(p, el) { var t = 0; for (var i = 1; i < p; i++) t += periodLen(i); return t + el; }
  function fromGameTime(gt) { var p = 1; while (p < 12 && gt >= periodLen(p)) { gt -= periodLen(p); p++; } return { period: p, elapsed: gt }; }
  // the number the scorekeeper sees for a moment in a period: time left, or time elapsed
  function showSec(p, el) { return timeMode === 'remaining' ? periodLen(p) - el : el; }
  function evTime(p, el) { return mmss(showSec(p, el)); }
  function timeWords() { return timeMode === 'remaining' ? 'time left on the clock' : 'time elapsed in the period'; }
  function clockTime(t) {   // "19:30" -> "7:30 PM"
    if (!t) return 'TBA';
    var p = String(t).split(':'), h = Number(p[0]);
    return (h % 12 || 12) + ':' + (p[1] || '00') + ' ' + (h >= 12 ? 'PM' : 'AM');
  }

  // ------------------------------------------------------------------ teams and players
  function teams() { return [state.away, state.home]; }
  function teamById(id) { id = Number(id); return state.home.id === id ? state.home : state.away.id === id ? state.away : null; }
  function other(id) { return Number(id) === state.home.id ? state.away : state.home; }
  function sideName(t) { return t.id === state.home.id ? 'Home' : 'Visitor'; }
  function player(id) {
    id = Number(id);
    if (!id) return null;
    var f = function (p) { return p.id === id; };
    return first(state.home.roster, f) || first(state.away.roster, f);
  }
  function teamOf(pid) { pid = Number(pid); return first(teams(), function (t) { return t.roster.some(function (p) { return p.id === pid; }); }); }
  function pname(id, short) {
    var p = player(id);
    if (!p) return id ? 'Player ' + id : '';
    return (p.number !== '' && p.number != null ? '#' + p.number + ' ' : '') + (short ? p.last : p.first + ' ' + p.last);
  }
  function byNumber(a, b) { return (parseInt(a.number, 10) || 999) - (parseInt(b.number, 10) || 999) || String(a.last).localeCompare(String(b.last)); }
  function isG(p) { return p && p.pos === 'G'; }
  // who dresses when nobody has set a lineup: the active roster, minus suspended players
  function defaultLineup(t) { return t.roster.filter(function (p) { return p.status === 'active' && !p.susp; }).map(function (p) { return p.id; }); }
  function dressedIds(t) { return t.lineup.length ? t.lineup : defaultLineup(t); }
  function desig(p) {
    var h = '';
    if (p.letter === 'C' || p.letter === 'A') h += '<span class="sk-desig">' + p.letter + '</span>';
    if (p.status === 'AP') h += '<span class="sk-desig ap">AP</span>';
    if (p.susp) h += '<span class="sk-desig susp">SUSP</span>';
    return h;
  }

  // ------------------------------------------------------------------ shots, player lines, events
  function shotsFor(tid, period) {
    var n = 0;
    state.shots.forEach(function (r) { if (r.team_id === tid && (period == null || r.period === period)) n += r.shots; });
    return n;
  }
  function shotRow(tid, period) {
    var r = first(state.shots, function (x) { return x.team_id === tid && x.period === period; });
    if (!r) { r = { team_id: tid, period: period, shots: 0 }; state.shots.push(r); }
    return r;
  }
  function bumpTeamShots(tid, period, d) { var r = shotRow(Number(tid), Number(period)); r.shots = Math.max(0, r.shots + d); }
  function pstat(pid, create) {
    pid = Number(pid);
    var r = first(state.pstats, function (x) { return x.player_id === pid; });
    if (!r && create) { var t = teamOf(pid); r = { player_id: pid, team_id: t ? t.id : null, shots: null, toi: null }; state.pstats.push(r); }
    return r;
  }
  function bumpPlayerShots(pid, d) { var r = pstat(pid, true); r.shots = Math.max(0, (r.shots || 0) + d); }
  function sortedEvents() {
    return state.events.slice().sort(function (a, b) {
      return a.period - b.period || a.elapsed - b.elapsed || (a.pending ? 1 : 0) - (b.pending ? 1 : 0) ||
        (a.pending || b.pending ? 0 : a.id - b.id);
    });
  }
  function eventById(id) { return first(state.events, function (e) { return String(e.id) === String(id); }); }
  function onIceOf(eid) { return state.onIce.filter(function (o) { return String(o.event_id) === String(eid); }); }
  function penClasses() { return (state.pen && state.pen.classes) || []; }
  function classById(id) { return first(penClasses(), function (c) { return c.id === Number(id); }); }
  function penClass(e) {
    var pim = Number(e.pim);
    return classById(e.penalty_class_id) || first(penClasses(), function (c) { return c.minutes === pim && c.active; }) ||
      first(penClasses(), function (c) { return c.minutes === pim; });
  }
  function typeByName(n) { n = String(n || '').toLowerCase(); return first((state.pen && state.pen.types) || [], function (t) { return t.name.toLowerCase() === n; }); }
  function goalsWithoutScorer() { return sortedEvents().filter(function (e) { return e.type === 'goal' && !e.player_id && !e.pending; }); }
  function starterOf(t) {
    var e = first(sortedEvents(), function (x) { return x.type === 'goalie' && x.team_id === t.id; });
    return e ? e.player_id : t.expectedStarter;
  }
  function currentGoalie(tid) {   // undefined: none recorded, null: net empty
    var g;
    sortedEvents().forEach(function (e) { if (e.type === 'goalie' && e.team_id === tid) g = e.player_id || null; });
    return g;
  }
  function goalieAt(tid, gt) {
    var g;
    sortedEvents().forEach(function (e) { if (e.type === 'goalie' && e.team_id === tid && gameTime(e.period, e.elapsed) <= gt) g = e.player_id || null; });
    return g;
  }
  function lastRealGoalie(tid) {
    var g = null;
    sortedEvents().forEach(function (e) { if (e.type === 'goalie' && e.team_id === tid && e.player_id) g = e.player_id; });
    return g;
  }

  // ------------------------------------------------------------------ penalties and manpower
  // Every penalty as a window of game time, worked out in game order. A power-play goal ends
  // the shorthanded team's minor that runs out first (during the first half of a double minor
  // it ends that half). Penalties of the same length given to both teams at one stoppage
  // offset: substitutes go on and nobody is short, except one minor each with nothing else on
  // the penalty clocks, which is played 4 on 4.
  function penWindows(skipId) {
    var pens = [], goals = [], times = [];
    sortedEvents().forEach(function (e, i) {
      if (skipId != null && String(e.id) === String(skipId)) return;
      var t = gameTime(e.period, e.elapsed);
      if (e.type === 'penalty') {
        var c = penClass(e), pim = Number(e.pim) || 0;
        var counts = pim > 0 && (c ? !!c.pp : pim !== 10 && pim < 20);
        pens.push({ e: e, i: i, team: e.team_id, pim: pim, start: t, end: t + pim * 60, counts: counts, minor: counts && pim <= 4, dbl: counts && pim === 4, cut: false, off: false });
      } else if (e.type === 'goal' && e.strength === 'PP') goals.push({ e: e, i: i, t: t });
      else return;
      if (times.indexOf(t) < 0) times.push(t);
    });
    times.sort(function (x, y) { return x - y; }).forEach(function (t) {
      goals.forEach(function (gl) {
        if (gl.t !== t) return;
        var best = null;
        pens.forEach(function (p) {
          if (p.team !== gl.e.team_id && p.minor && (p.start < t || p.i < gl.i) && t < p.end && (!best || p.end < best.end)) best = p;
        });
        if (!best) return;
        if (best.dbl && !best.cut && t - best.start < 120) { best.end = t + 120; best.cut = true; } else best.end = t;
      });
      offsetAt(pens, t);
    });
    return pens;
  }
  function offsetAt(pens, t) {
    var list = pens.filter(function (p) { return p.counts && p.start === t && p.end > t; });
    var tids = uniq(list.map(function (p) { return p.team; }));
    if (tids.length !== 2) return;
    var side = function (tid, major) { return list.filter(function (p) { return p.team === tid && !p.off && (p.pim >= 5) === major; }); };
    var pair = function (major) {
      side(tids[0], major).forEach(function (p) {
        var q = first(side(tids[1], major), function (x) { return x.pim === p.pim; });
        if (q) { p.off = q.off = true; p.counts = q.counts = p.minor = q.minor = false; }
      });
    };
    pair(true);
    var a = side(tids[0], false), b = side(tids[1], false);
    var busy = list.some(function (p) { return p.counts && p.pim >= 5; }) ||
      pens.some(function (p) { return p.counts && p.start < t && t < p.end; });
    if (a.length === 1 && b.length === 1 && a[0].pim === b[0].pim && !busy) return;   // 4 on 4
    pair(false);
  }
  function boxAt(gt, skipId) { return penWindows(skipId).filter(function (p) { return p.start <= gt && gt < p.end; }); }
  function manpowerAt(tid, gt, pens) {
    var n = 0;
    pens.forEach(function (p) { if (p.team === tid && p.counts && p.start <= gt && gt < p.end) n++; });
    return 5 - Math.min(2, n);
  }
  function strengthAt(tid, gt, skipId) {
    var o = other(tid).id;
    if (goalieAt(o, gt) === null) return { s: 'EN', why: 'their net was empty' };
    var pens = penWindows(skipId), a = manpowerAt(tid, gt, pens), b = manpowerAt(o, gt, pens);
    if (a > b) return { s: 'PP', why: a + ' on ' + b };
    if (a < b) return { s: 'SH', why: a + ' on ' + b };
    return { s: 'EV', why: a === 5 ? 'full strength' : a + ' on ' + b };
  }

  // ------------------------------------------------------------------ the clock
  function runMode() { return state.game.clockMode !== 'arena'; }
  function remainingNow() {
    var g = state.game;
    if (g.clockRemaining == null) return periodLen(g.period || 1);
    if (!g.clockRunning) return g.clockRemaining;
    return Math.max(0, g.clockRemaining - (Date.now() - (g._at || Date.now())) / 1000);
  }
  function elapsedNow() {   // whole seconds into the current period, from the clock
    var g = state.game, len = periodLen(g.period || 1);
    if (g.intermission) return len;
    return Math.max(0, Math.min(len, len - Math.ceil(remainingNow())));
  }
  // the moment of the game the board shows (seconds from the opening face-off)
  function nowGT() {
    var g = state.game, p = g.period || 1;
    if (g.status === 'final') return Infinity;
    if (g.status !== 'live') return 0;
    if (g.intermission) return gameTime(p, periodLen(p));
    if (runMode()) return gameTime(p, periodLen(p) - remainingNow());
    // on the arena clock this device only knows the latest time typed in this period
    var t = gameTime(p, 0);
    state.events.forEach(function (e) { if (e.period === p) t = Math.max(t, gameTime(e.period, e.elapsed)); });
    return t;
  }
  function clockAction(action, value) {
    var g = state.game, now = Date.now(), rem = remainingNow(), p;
    switch (action) {
      case 'start':
        if (!runMode()) return;
        if (rem <= 0) { toast('The clock is at 0:00. Tap it to set the time, or end the period.', 'quiet'); return; }
        send('/clock', { action: 'start' }, { clock: { running: true, remaining: rem, at: now } });
        return;
      case 'stop':
        rem = Math.ceil(rem);
        send('/clock', { action: 'stop', value: rem }, { clock: { running: false, remaining: rem, at: now } });
        return;
      case 'set':
        send('/clock', { action: 'set', value: value }, { clock: { running: g.clockRunning, remaining: value, at: now } });
        return;
      case 'resume':
        send('/clock', { action: 'resume', value: value }, { clock: { running: false, remaining: value, at: now, intermission: false } });
        return;
      case 'end-period':
        send('/clock', { action: 'end-period' }, { clock: { running: false, remaining: 0, at: now, intermission: true } });
        return;
      case 'next-period':
      case 'prev-period':
        p = action === 'next-period' ? Math.min(12, (g.period || 0) + 1) : Math.max(1, (g.period || 1) - 1);
        send('/clock', { action: action }, { clock: { running: false, remaining: periodLen(p), at: now, period: p, intermission: false } });
    }
  }
  // the whistle went: stop a running clock before typing in a goal or a penalty
  function stopForWhistle() {
    var g = state.game;
    if (!autoStop || g.status !== 'live' || !runMode() || !g.clockRunning || g.intermission) return '';
    clockAction('stop');
    return 'Clock stopped at ' + mmss(Math.ceil(remainingNow()));
  }

  // ------------------------------------------------------------------ queue and network
  function loadQueue() {
    try { var q = JSON.parse(localStorage.getItem(QKEY) || '[]'); return Array.isArray(q) ? q : []; } catch (e) { return []; }
  }
  function saveQueue() { try { localStorage.setItem(QKEY, JSON.stringify(queue)); } catch (e) { /* storage full */ } }
  function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function send(path, body, opt) {
    var item = { id: newId(), path: path, body: body || {}, opt: opt || {} };
    queue.push(item);
    saveQueue();
    rebuild();
    flush();
    return item.id;
  }
  function netError(auth) { var e = new Error(auth ? 'auth' : 'net'); e.auth = auth; return e; }
  function parse(r) {
    var ct = r.headers.get('content-type') || '';
    if (r.status === 401) throw netError(true);
    if (ct.indexOf('json') < 0) throw netError(r.status < 500);   // the sign-in page, or a proxy error page
    return r.json().then(function (j) { return { ok: r.ok, status: r.status, j: j || {} }; });
  }
  function flush() {
    if (flushing || !queue.length) { updateConn(); return; }
    flushing = true;
    var item = queue[0], body = item.body;
    if (item.path === '/clock' && body.action === 'start' && item.opt.clock) {
      // start the server's clock where this device's clock is now, even if this waited offline
      var c = item.opt.clock;
      body = { action: 'start', value: Math.max(0, Math.round(c.remaining - (Date.now() - c.at) / 1000)) };
    }
    updateConn();
    fetch(API + item.path, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Request-Id': item.id },
      body: JSON.stringify(body),
    }).then(parse).then(function (res) {
      online = true; signedOut = false; postsDone++;
      queue = queue.filter(function (q) { return q.id !== item.id; });
      if (res.ok) {
        if (res.j.id && item.path === '/events') {
          sentIds[item.id] = res.j.id;
          if (undoAfterSend[item.id]) queue.unshift({ id: newId(), path: '/events/' + res.j.id + '/delete', body: {}, opt: {} });
        }
        if (res.j.id && item.path === '/players/add') sentIds[item.id] = res.j.id;   // the player's id
        delete undoAfterSend[item.id];
        saveQueue();
        if (res.j.state) setBase(res.j.state); else rebuild();
      } else {
        delete undoAfterSend[item.id];
        saveQueue();
        rebuild();
        toast((res.j && res.j.error) || 'That change was not saved', 'err');
        refresh();
      }
      if (item.path === '/players/add') playerAdded(item);
      flushing = false;
      flush();
    }).catch(function (e) {
      flushing = false;
      if (e && e.auth) { if (!signedOut) signedOutNotice(); signedOut = true; } else online = false;
      updateConn();
      clearTimeout(retryTimer);
      retryTimer = setTimeout(flush, signedOut ? 6000 : 3000);
    });
  }
  function refresh() {
    var mark = postsDone;
    return fetch(API + '/state', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(parse).then(function (res) {
        online = true; signedOut = false;
        // a change sent meanwhile brought a newer state with it
        if (res.ok && res.j.state && !flushing && mark === postsDone) setBase(res.j.state);
        if (!res.ok && !base) app.innerHTML = '<div class="sk-empty">' + esc(res.j.error || 'This game could not be loaded.') + '</div>';
        updateConn();
      }).catch(function (e) {
        if (e && e.auth) { if (!signedOut) signedOutNotice(); signedOut = true; } else online = false;
        updateConn();
        if (!base) {
          app.innerHTML = '<div class="sk-empty">' + (signedOut ? 'You are signed out. <a href="/login?next=' + encodeURIComponent(location.pathname) + '">Sign in</a>' : 'Can\'t reach the server. Trying again…') + '</div>';
          setTimeout(refresh, 3000);
        }
      });
  }
  function signedOutNotice() {
    toast('You have been signed out. Sign in again in a new tab: your changes are kept on this device and sent after that.', 'err',
      { label: 'Sign in', fn: function () { window.open('/login', '_blank'); } });
  }
  function setBase(s) {
    base = s;
    base.game._at = Date.now();
    rebuild();
  }
  function rebuild() {
    if (!base) return;
    state = clone(base);
    var how = '';
    for (var i = 0; i < queue.length; i++) {
      if (undoAfterSend[queue[i].id]) continue;
      var r = applyOptimistic(queue[i]);
      if (r === 'score') how = 'score'; else if (r === 'soft' && !how) how = 'soft';
    }
    if (how) rescore(how === 'soft');
    render();
    if (cur && cur.live && sheetEl.open) renderSheet();
  }
  // the score as the server will count it: goals, plus one for a shootout winner
  function rescore(soft) {
    var g = state.game, goals = state.events.filter(function (e) { return e.type === 'goal'; });
    if (soft && !goals.length && g.final_type !== 'SO') return;   // a score typed in without goals stays
    var h = 0, a = 0;
    goals.forEach(function (e) { if (e.team_id === state.home.id) h++; else if (e.team_id === state.away.id) a++; });
    if (g.final_type === 'SO' && g.so_winner_team_id) { if (g.so_winner_team_id === state.home.id) h++; else a++; }
    g.home_score = h; g.away_score = a;
  }
  function setOnIce(eid, b) {
    if (!('on_ice_for' in b) && !('on_ice_against' in b)) return;
    state.onIce = state.onIce.filter(function (o) { return String(o.event_id) !== String(eid); });
    var e = eventById(eid);
    if (!e) return;
    var forIds = (b.on_ice_for || []).slice();
    if (forIds.length) [e.player_id, e.assist1_id, e.assist2_id].forEach(function (p) { if (p && forIds.indexOf(p) < 0) forIds.push(p); });
    forIds.forEach(function (p) { state.onIce.push({ event_id: eid, team_id: e.team_id, player_id: p }); });
    (b.on_ice_against || []).forEach(function (p) { state.onIce.push({ event_id: eid, team_id: other(e.team_id).id, player_id: p }); });
  }
  // Show a waiting change right away, the way the server will save it.
  function applyOptimistic(item) {
    var b = item.body || {}, o = item.opt || {}, g = state.game, t, m, c;
    switch (item.path) {
      case '/clock':
        if (o.clock) {
          g.clockRunning = !!o.clock.running;
          g.clockRemaining = o.clock.remaining;
          g._at = o.clock.at;
          if (o.clock.period) { g.period = o.clock.period; g.periodLabel = periodLabel(o.clock.period); }
          if (o.clock.intermission != null) g.intermission = !!o.clock.intermission;
          g.periodLength = periodLen(g.period || 1);
        }
        return '';
      case '/shots':
        if (b.delta != null) { bumpTeamShots(b.team_id, b.period, Number(b.delta)); if (b.player_id) bumpPlayerShots(b.player_id, Number(b.delta)); }
        else shotRow(Number(b.team_id), Number(b.period)).shots = Math.max(0, Number(b.shots) || 0);
        return '';
      case '/events': {
        var ev = assign({ id: 'q' + item.id, pending: true, assist1_id: null, assist2_id: null, strength: null, pim: null, infraction: null, penalty_class_id: null, served_by_id: null, note: null }, b);
        delete ev.on_ice_for; delete ev.on_ice_against; delete ev.add_shot;
        if (ev.type === 'penalty' && ev.pim == null) { c = classById(ev.penalty_class_id); ev.pim = c ? c.minutes : 2; }
        state.events.push(ev);
        if (ev.type !== 'goal') return '';
        if (b.add_shot) { bumpTeamShots(b.team_id, b.period, 1); if (b.player_id) bumpPlayerShots(b.player_id, 1); }
        setOnIce(ev.id, b);
        return 'score';
      }
      case '/pstats': {
        var ps = pstat(b.player_id, true);
        if ('shots' in b) ps.shots = b.shots === '' || b.shots == null ? null : Number(b.shots);
        if ('toi' in b) ps.toi = b.toi === '' || b.toi == null ? null : Number(b.toi);
        return '';
      }
      case '/start':
        assign(g, { status: 'live', period: 1, periodLabel: '1st', intermission: false, clockRunning: false, _at: o.at || Date.now(), final_type: null, so_winner_team_id: null });
        if (b.clock_mode) g.clockMode = b.clock_mode;
        g.clockRemaining = periodLen(1);
        g.periodLength = periodLen(1);
        teams().forEach(function (tm) {
          if (!tm.lineup.length) tm.lineup = defaultLineup(tm);
          var has = state.events.some(function (e) { return e.type === 'goalie' && e.team_id === tm.id; });
          if (!has && tm.expectedStarter) state.events.push({ id: 'q' + item.id + 't' + tm.id, pending: true, type: 'goalie', team_id: tm.id, period: 1, elapsed: 0, player_id: tm.expectedStarter });
        });
        return '';
      case '/final':
        assign(g, { status: 'final', final_type: b.final_type, so_winner_team_id: b.final_type === 'SO' ? Number(b.so_winner_team_id) : null, clockRunning: false, intermission: false });
        return 'soft';
      case '/reopen':
        assign(g, { status: 'live', final_type: null, so_winner_team_id: null, clockRunning: false, official: false, officialAt: null });
        state.signoffs = {};   // a reopened game is signed again once it is final
        return 'score';
      case '/signoff':
        state.signoffs = state.signoffs || {};
        state.signoffs[b.side] = { name: b.name, title: b.title || (b.side === 'referee' ? 'Referee' : null), signature: b.signature || null, at: o.at || Date.now(), pending: true };
        if (b.side === 'referee') {
          g.official = true; g.officialAt = o.at || Date.now();
          if (!state.office) state.lock = 'The game sheet is signed and official. Only the league office can change it now.';
        }
        return '';
      case '/signoff/remove':
        if (state.signoffs) delete state.signoffs[b.side];
        return '';
      case '/incident':
        state.reports = (state.reports || []).concat([{ id: 'q' + item.id, kind: b.kind, about: o.about || '', reporter: o.reporter || b.reporter || '', at: o.at || Date.now(), pending: true }]);
        return '';
      case '/meta':
        ['star1_id', 'star2_id', 'star3_id', 'attendance'].forEach(function (k) { if (k in b) g[k] = b[k] === '' || b[k] == null ? null : Number(b[k]); });
        ['officials', 'notes'].forEach(function (k) { if (k in b) g[k] = b[k]; });
        if (b.clock_mode) {
          if (b.clock_mode === 'arena' && g.clockRunning) {
            var at = o.at || Date.now();
            g.clockRemaining = Math.ceil(Math.max(0, g.clockRemaining - (at - g._at) / 1000));
            g.clockRunning = false; g._at = at;
          }
          g.clockMode = b.clock_mode;
        }
        return '';
      case '/lineup':
        t = teamById(b.team_id);
        if (t) {
          t.lineup = (b.player_ids || []).map(Number);
          // players new to the system added before the lineup was saved, once the server has their ids
          (b.added || []).forEach(function (r) { var nid = sentIds[r]; if (nid && t.lineup.indexOf(nid) < 0) t.lineup.push(nid); });
        }
        return '';
      case '/players/add': {
        // someone already in the system shows at once; someone new once the server has given them an id
        var apid = Number(b.player_id) || 0, rp;
        t = teamById(b.team_id);
        if (!t || !apid) return '';
        rp = first(t.roster, function (p) { return p.id === apid; });
        if (!rp && o.player) {
          rp = assign({ letter: null, susp: null }, o.player, { id: apid, status: b.status === 'AP' ? 'AP' : 'active', apGames: b.status === 'AP' ? 0 : null });
          t.roster.push(rp);
        }
        if (rp && b.number) rp.number = String(b.number);
        if (!t.lineup.length) t.lineup = defaultLineup(t);
        if (t.lineup.indexOf(apid) < 0) t.lineup.push(apid);
        return '';
      }
      case '/numbers':
        t = teamById(b.team_id);
        if (t) Object.keys(b.numbers || {}).forEach(function (k) {
          var np = first(t.roster, function (p) { return p.id === Number(k); });
          if (np) np.number = b.numbers[k] == null ? '' : String(b.numbers[k]);
        });
        return '';
      case '/lineup/add':
        t = teamById(b.team_id);
        if (t) {
          if (!t.lineup.length) t.lineup = defaultLineup(t);
          if (t.lineup.indexOf(Number(b.player_id)) < 0) t.lineup.push(Number(b.player_id));
        }
        return '';
      case '/starter': {
        var st = first(sortedEvents(), function (e) { return e.type === 'goalie' && e.team_id === Number(b.team_id); });
        if (st && st.period === 1 && st.elapsed === 0) st.player_id = b.player_id || null;
        else state.events.push({ id: 'q' + item.id, pending: true, type: 'goalie', team_id: Number(b.team_id), period: 1, elapsed: 0, player_id: b.player_id || null });
        return '';
      }
      default:
        m = item.path.match(/^\/events\/(\d+)\/delete$/);
        if (m) {
          state.events = state.events.filter(function (e) { return String(e.id) !== m[1]; });
          state.onIce = state.onIce.filter(function (x) { return String(x.event_id) !== m[1]; });
          return 'score';
        }
        m = item.path.match(/^\/events\/(\d+)$/);
        if (m) {
          var e2 = eventById(m[1]);
          if (e2) {
            var upd = assign({}, b);
            delete upd.on_ice_for; delete upd.on_ice_against;
            assign(e2, upd, { pending: true });
            if (e2.type === 'penalty' && 'penalty_class_id' in b) { c = classById(b.penalty_class_id); if (c) e2.pim = c.minutes; }
            if (e2.type === 'goal') setOnIce(e2.id, b);
          }
          return 'score';
        }
        return '';
    }
  }
  // Take back a goal, penalty or goalie change that was just added
  function undoAdded(qid, msg) {
    var i = -1;
    queue.forEach(function (q, j) { if (q.id === qid) i = j; });
    if (i > 0 || (i === 0 && !flushing)) { queue.splice(i, 1); saveQueue(); rebuild(); toast(msg, 'quiet'); return; }
    if (i === 0) { undoAfterSend[qid] = true; rebuild(); toast(msg, 'quiet'); return; }
    if (sentIds[qid]) { send('/events/' + sentIds[qid] + '/delete', {}); toast(msg, 'quiet'); return; }
    toast('That can\'t be undone from here any more. Tap it in the game log to change or delete it.', 'err');
  }
  function eventPayload(e) {
    var b = { type: e.type, team_id: e.team_id, period: e.period, elapsed: e.elapsed, player_id: e.player_id || null, note: e.note || null };
    if (e.type === 'goal') {
      assign(b, { assist1_id: e.assist1_id || null, assist2_id: e.assist2_id || null, strength: e.strength || 'EV' });
      var oi = onIceOf(e.id);
      if (oi.length) {
        b.on_ice_for = oi.filter(function (x) { return x.team_id === e.team_id; }).map(function (x) { return x.player_id; });
        b.on_ice_against = oi.filter(function (x) { return x.team_id !== e.team_id; }).map(function (x) { return x.player_id; });
      }
    }
    if (e.type === 'penalty') assign(b, { infraction: e.infraction, penalty_class_id: e.penalty_class_id, pim: e.pim, served_by_id: e.served_by_id || null });
    return b;
  }
  function deleteEvent(e) {
    if (!e || e.pending) return;
    var what = e.type === 'goal' ? 'goal' : e.type === 'penalty' ? 'penalty' : 'goalie change';
    if (!window.confirm('Delete this ' + what + '?')) return;
    var payload = eventPayload(e);
    returnTo = null;
    closeSheet();
    send('/events/' + e.id + '/delete', {});
    undoToast(cap(what) + ' deleted', function () { send('/events', payload); toast(cap(what) + ' put back', 'ok'); });
  }
  // A player added on the scoresheet reached the server (or was turned down: a message says why).
  // The sheet waiting for someone new to the system gets them now that they have an id.
  function playerAdded(item) {
    var sh = cur, pid = sentIds[item.id];
    if (!sh || !sheetEl.open) return;
    if (sh.awaitRef === item.id) {
      sh.awaitRef = null;
      if (pid && sh.pick && teamOf(pid) && teamOf(pid).id === sh.tid) { try { sh.pick(pid); } catch (e) { /* can't be picked here */ } }
    }
    if (!busy(sheetB)) renderSheet();   // not while someone is typing in it
  }
  // dress players picked in a sheet who were not in the lineup yet
  function dress(t, ids) {
    var d = dressedIds(t);
    uniq(ids).forEach(function (pid) {
      if (d.indexOf(pid) < 0 && t.roster.some(function (p) { return p.id === pid; })) send('/lineup/add', { team_id: t.id, player_id: pid });
    });
  }

  // ------------------------------------------------------------------ toasts
  var toastTimer = null, lastUndo = null;
  function toast(msg, kind, act) {
    clearToast();
    var t = document.createElement('div');
    t.className = 'sk-toast' + (kind && kind !== 'err' ? ' ' + kind : '');
    t.setAttribute('role', kind === 'err' ? 'alert' : 'status');
    var s = document.createElement('span');
    s.textContent = msg;
    t.appendChild(s);
    if (act) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = act.label;
      b.addEventListener('click', function () { clearToast(); act.fn(); });
      t.appendChild(b);
      if (act.undo) lastUndo = act.fn;
    }
    toastsEl.appendChild(t);
    toastTimer = setTimeout(clearToast, act ? 7000 : kind === 'err' ? 5000 : 2500);
  }
  function undoToast(msg, fn) { toast(msg, 'ok', { label: 'Undo', fn: fn, undo: true }); }
  function clearToast() { clearTimeout(toastTimer); toastsEl.innerHTML = ''; lastUndo = null; }

  // ------------------------------------------------------------------ rendering: the screen
  function stage() { var s = state.game.status; return s === 'live' ? 'live' : s === 'final' ? 'final' : 'pre'; }
  function isField(el) { var n = el && el.tagName ? el.tagName.toLowerCase() : ''; return n === 'input' || n === 'textarea' || n === 'select'; }
  function busy(box) { var a = document.activeElement; return !!(box && a && box.contains(a) && isField(a)); }
  // re-render without losing a keyboard user's place
  function keepFocus(box, fn) {
    var a = document.activeElement, sel = null;
    if (a && a !== box && box.contains(a) && a.getAttribute) {
      if (a.getAttribute('data-tab')) sel = '[data-tab="' + a.getAttribute('data-tab') + '"]';
      else if (a.getAttribute('data-act')) sel = '[data-act="' + a.getAttribute('data-act') + '"]' + (a.getAttribute('data-t') ? '[data-t="' + a.getAttribute('data-t') + '"]' : '');
    }
    fn();
    if (sel) { var n = box.querySelector(sel); if (n) n.focus(); }
  }
  function render() {
    if (!state) return;
    try {
      updateTop();
      if (!document.getElementById('sk-main')) app.innerHTML = '<div id="sk-main"></div><section class="sk-panel" id="sk-panel" aria-label="Game details" hidden></section>';
      renderMain();
      renderPanel();
    } catch (err) { if (window.console) console.error(err); }
    updateConn();
  }
  function renderMain() {
    var box = document.getElementById('sk-main');
    if (!box || !state) return;
    if (busy(box)) { mainStale = true; return; }
    mainStale = false;
    var st = stage(), html = st === 'pre' ? preHtml() : st === 'live' && view === 'shots' ? shotsViewHtml() : boardHtml();
    keepFocus(box, function () { box.innerHTML = html; });
    penKey = st === 'live' ? boxAt(nowGT()).map(function (p) { return p.e.id; }).join(',') : '';
  }
  function updateTop() {
    var g = state.game, tv = document.getElementById('tool-view'), fs = document.getElementById('tool-fs');
    if (tv) {
      tv.hidden = g.status !== 'live';
      tv.textContent = view === 'shots' ? 'Full console' : 'Shots only';
      tv.classList.toggle('on', view === 'shots');
    }
    if (fs) { fs.hidden = !fsEnabled(); fs.textContent = fsElement() ? 'Exit full screen' : '⛶ Full screen'; }
  }

  // ---- before the game: a checklist
  function preCard(t, value, note, act, label) {
    return '<div class="sk-pre-card" style="--tc:' + color(t.color) + '"><img src="' + esc(t.logo) + '" alt=""><b class="v">' + value + '</b>' +
      '<small>' + note + '</small><button type="button" class="sk-btn sm ghost" data-act="' + act + '" data-t="' + t.id + '">' + label + '</button></div>';
  }
  function clockChoice(mode, act) {
    return '<div class="sk-choice" role="group" aria-label="Time keeping">' +
      '<button type="button" class="sk-opt' + (mode === 'run' ? ' on' : '') + '" data-act="' + act + '" data-v="run" aria-pressed="' + (mode === 'run') + '"><b>⏱ Run the clock here</b>' +
      '<span>Start and stop the game clock on this screen. Times fill in for you and the website shows the clock.</span></button>' +
      '<button type="button" class="sk-opt' + (mode === 'arena' ? ' on' : '') + '" data-act="' + act + '" data-v="arena" aria-pressed="' + (mode === 'arena') + '"><b>🏟 Use the arena clock</b>' +
      '<span>Type the time from the scoreboard for each goal and penalty. The website shows the period only.</span></button></div>';
  }
  function suspHtml(t) {
    var h = '';
    t.roster.forEach(function (p) {
      if (p.susp) h += '<div class="sk-susp">🚫 ' + esc(pname(p.id)) + ': ' + esc(p.susp.note) + (p.susp.why ? ' (' + esc(p.susp.why) + ')' : '') + '</div>';
    });
    (t.staffSusp || []).forEach(function (s) { h += '<div class="sk-susp">🚫 ' + esc(s.who) + ': ' + esc(s.note) + (s.why ? ' (' + esc(s.why) + ')' : '') + '</div>'; });
    return h;
  }
  // the crew the league office assigned, and a note for a change on the night (or, with no crew, the names typed in)
  function officialsField(crew, cls) {
    return (crew ? '<p class="sk-crew">' + esc(crew) + '</p>' : '') +
      '<input class="' + cls + '" data-meta="officials" value="' + esc(state.game.officials || '') + '" placeholder="' + (crew ? 'A change tonight? e.g. a substitute linesman' : 'Referees and linesmen') + '"' +
      ' aria-label="' + (crew ? 'Note about the officials' : 'Officials') + '" autocomplete="off" maxlength="200">';
  }
  function preHtml() {
    var g = state.game, crew = crewText();
    var head = '<div class="sk-pre-head">' + teams().map(function (t, i) {
      var team = '<div class="sk-pre-team" style="--tc:' + color(t.color) + '"><img src="' + esc(t.logo) + '" alt=""><div><small>' + sideName(t) + '</small>' + esc(t.city) + ' ' + esc(t.name) + '</div></div>';
      return i === 0 ? team + '<div class="sk-pre-vs"><span>' + (g.status === 'postponed' ? 'Postponed' : 'Puck drop') + '</span><b>' + esc(clockTime(g.time)) + '</b></div>' : team;
    }).join('') + '</div>';
    if (g.status === 'cancelled') return '<div class="sk-pre">' + head + '<div class="sk-empty">This game was cancelled. There is nothing to score.</div></div>';
    var luOk = true, gOk = true;
    var luCards = teams().map(function (t) {
      var ps = dressedIds(t).map(player).filter(Boolean), gs = ps.filter(isG).length, sk = ps.length - gs, susp = t.roster.filter(function (p) { return p.susp; }).length;
      var note = [];
      if (!gs) { note.push('<span class="sk-bad">No goalie dressed</span>'); luOk = false; }
      if (sk < 6) { note.push('<span class="sk-bad">Fewer than 6 skaters</span>'); luOk = false; }
      if (susp) note.push(esc(plural(susp, 'suspended player') + ' left out'));
      note.push(t.lineup.length ? 'Lineup set' : 'Whole active roster');
      return preCard(t, esc(t.abbr + ': ' + plural(sk, 'skater') + ', ' + plural(gs, 'goalie')), note.join(' · '), 'lineup', 'Edit lineup');
    }).join('');
    var susps = teams().map(suspHtml).join('');
    var gCards = teams().map(function (t) {
      var sid = starterOf(t), set = first(state.events, function (e) { return e.type === 'goalie' && e.team_id === t.id; });
      if (!sid) gOk = false;
      var note = sid ? (set ? 'Chosen for tonight' : 'Has the most starts') : t.roster.some(isG) ? 'Pick who starts' : 'No goalie on the roster';
      return preCard(t, sid ? esc(pname(sid)) : 'Not set', esc(note), 'starter', 'Change');
    }).join('');
    var step = function (n, ok, title, body) {
      return '<li class="sk-step' + (ok === true ? ' ok' : ok === false ? ' warn' : '') + '"><span class="n" aria-hidden="true">' + (ok === true ? '✓' : n) + '</span><div><h3>' + title + '</h3>' + body + '</div></li>';
    };
    return '<div class="sk-pre">' + head +
      '<ol class="sk-steps">' +
      step(1, luOk, 'Lineups', '<div class="sk-pre-cards">' + luCards + '</div>' + susps) +
      step(2, gOk, 'Starting goalies', '<div class="sk-pre-cards">' + gCards + '</div>') +
      step(3, crew || g.officials ? true : null, 'Officials' + (crew ? '' : ' <small>optional</small>'), officialsField(crew, 'sk-input')) +
      step(4, true, 'Time keeping', clockChoice(preClock, 'pre-clock')) +
      '</ol>' +
      '<button type="button" class="sk-btn go big sk-start" data-act="start">▶ Start game</button>' +
      '<p class="sk-hint">Tap Start game at the opening face-off. Lineups and goalies can still be changed during the game.</p></div>';
  }

  // ---- during and after the game: visitor | clock | home
  function boardHtml() {
    var now = nowGT(), pens = boxAt(now);
    return '<div class="sk-board">' + teamCard(state.away, now, pens) + midHtml() + teamCard(state.home, now, pens) + '</div>';
  }
  function perPeriodShots(t) {
    var g = state.game, maxP = Math.max(1, g.period || 1), out = [];
    state.shots.forEach(function (r) { if (r.team_id === t.id && r.shots && r.period > maxP) maxP = r.period; });
    for (var p = 1; p <= maxP; p++) out.push(periodLabel(p) + ' ' + shotsFor(t.id, p));
    return out.join(' · ');
  }
  function teamCard(t, now, pens) {
    var g = state.game, score = t.id === state.home.id ? g.home_score : g.away_score;
    var h = '<section class="sk-team" style="--tc:' + color(t.color) + '" aria-label="' + esc(sideName(t) + ': ' + t.city + ' ' + t.name) + '">' +
      '<div class="sk-team-h"><img src="' + esc(t.logo) + '" alt=""><div class="nm"><small>' + sideName(t) + ' · ' + esc(t.abbr) + '</small>' + esc(t.city) + '<span>' + esc(t.name) + '</span></div>' +
      '<div class="sc" aria-label="' + esc(t.abbr) + ' score">' + score + '</div></div>';
    if (g.status !== 'live') {
      var goalies = uniq(sortedEvents().filter(function (e) { return e.type === 'goalie' && e.team_id === t.id; }).map(function (e) { return e.player_id; }));
      return h + '<div class="sk-final-line"><span>Shots</span><b>' + shotsFor(t.id) + '</b></div><div class="sk-shot-per">' + esc(perPeriodShots(t)) + '</div>' +
        '<div class="sk-final-line"><span>' + (goalies.length > 1 ? 'Goalies' : 'Goalie') + '</span><b>' + (goalies.length ? esc(goalies.map(function (id) { return pname(id, true); }).join(', ')) : '–') + '</b></div></section>';
    }
    return h + sitHtml(t, now, pens) +
      '<button type="button" class="sk-btn go" data-act="goal" data-t="' + t.id + '">🚨 Goal</button>' +
      '<div class="sk-shot"><button type="button" class="sk-btn shot" data-act="shot" data-t="' + t.id + '" aria-label="Add a shot for ' + esc(t.abbr) + ', ' + shotsFor(t.id) + ' so far">＋ Shot <b>' + shotsFor(t.id) + '</b></button>' +
      '<button type="button" class="sk-btn ghost minus" data-act="unshot" data-t="' + t.id + '" aria-label="Take back a shot for ' + esc(t.abbr) + '">−</button></div>' +
      '<div class="sk-shot-per">' + esc(perPeriodShots(t)) + '</div>' +
      '<div class="sk-btns"><button type="button" class="sk-btn pen" data-act="penalty" data-t="' + t.id + '">Penalty</button>' +
      '<button type="button" class="sk-btn ghost" data-act="goalie" data-t="' + t.id + '">Goalie</button></div>' +
      netHtml(t) + boxHtml(t, now, pens) + '</section>';
  }
  function sitHtml(t, now, pens) {
    if (currentGoalie(t.id) === null) return '<div class="sk-sit en">Net empty · extra attacker</div>';
    var a = manpowerAt(t.id, now, pens), b = manpowerAt(other(t.id).id, now, pens), until = '';
    if (!runMode() && a !== b) {
      // on the arena clock the board can't count down: say when the power play ends
      var end = Infinity;
      pens.forEach(function (p) { if (p.counts && p.end < end) end = p.end; });
      if (end < Infinity) { var w = fromGameTime(end); until = ' · until ' + evTime(w.period, w.elapsed); }
    }
    if (a > b) return '<div class="sk-sit pp">Power play · ' + a + ' on ' + b + until + '</div>';
    if (a < b) return '<div class="sk-sit sh">Shorthanded · ' + a + ' on ' + b + until + '</div>';
    if (a < 5) return '<div class="sk-sit">' + a + ' on ' + b + '</div>';
    return '';
  }
  function netHtml(t) {
    var gid = currentGoalie(t.id);
    if (gid === undefined) return '<div class="sk-net"><span>No goalie recorded</span><button type="button" class="sk-btn xs blue" data-act="goalie" data-t="' + t.id + '">Set goalie</button></div>';
    if (gid === null) return '<div class="sk-net"><span class="empty">🥅 Net empty</span><button type="button" class="sk-btn xs go" data-act="back-in" data-t="' + t.id + '">Goalie back in</button></div>';
    return '<div class="sk-net"><span>In net: <b>' + esc(pname(gid, true)) + '</b></span><button type="button" class="sk-btn xs red" data-act="pull" data-t="' + t.id + '">Pull goalie</button></div>';
  }
  function boxHtml(t, now, pens) {
    var mine = pens.filter(function (p) { return p.team === t.id; });
    if (!mine.length) return '';
    return '<div class="sk-box"><div class="sk-box-h">Penalty box</div>' + mine.map(function (p) {
      var e = p.e, who = e.player_id ? pname(e.player_id, true) : 'Bench';
      if (e.served_by_id) who += ' (served by ' + pname(e.served_by_id, true) + ')';
      var out = fromGameTime(p.end), outTxt = (out.period !== state.game.period ? periodLabel(out.period) + ' ' : '') + evTime(out.period, out.elapsed);
      var cd = runMode() ? '<span class="cd" data-pen="' + esc(e.id) + '">' + mmss(Math.ceil(p.end - now)) + '</span>' : '';
      return '<div class="sk-pen' + (p.counts ? '' : ' nopp') + '"><span class="who">' + esc(who) + '</span>' + cd +
        '<span class="what">' + esc((e.infraction || 'Penalty') + ' · ' + (Number(e.pim) || 0) + ' min · out at ' + outTxt) + (p.off ? ' · offsetting' : p.counts ? '' : ' · no power play') + '</span></div>';
    }).join('') + '</div>';
  }
  function lastEventInPeriod(p) {
    var last = null;
    sortedEvents().forEach(function (e) { if (e.period === p) last = e; });
    return last;
  }
  function midHtml() {
    var g = state.game, p = g.period || 1, a = '', b = '';
    if (g.status === 'final') return '<section class="sk-mid" aria-label="Result">' + finalMid() + '</section>';
    a += '<div class="sk-status"><span class="dot"></span>' + (g.intermission ? 'Intermission' : 'Live') + '</div>' +
      '<div class="sk-period">' + esc(g.intermission ? 'End of the ' + periodName(p) : cap(periodName(p))) + '</div>';
    if (runMode()) {
      a += '<button type="button" class="sk-clock' + (g.clockRunning ? ' run' : '') + '" id="sk-clock" data-act="set-clock" aria-label="Game clock. Tap to set it">' + mmss(Math.ceil(remainingNow())) + '</button>';
      if (!g.intermission) a += '<div class="sk-clock-hint">Tap the clock to correct it</div>';
    } else {
      var last = lastEventInPeriod(p);
      a += '<div class="sk-arena">🏟 Timed on the arena clock<small>' + (last ? 'Last event at ' + esc(evTime(last.period, last.elapsed)) : 'Type each time from the scoreboard') + '</small></div>';
    }
    if (!g.intermission) {
      if (runMode()) b += '<button type="button" class="sk-btn big ' + (g.clockRunning ? 'stop' : 'go') + '" data-act="clock">' + (g.clockRunning ? '■ Stop clock' : '▶ Start clock') + '</button>';
      b += '<div class="sk-row"><button type="button" class="sk-btn sm ghost" data-act="end-period">End period</button><button type="button" class="sk-btn sm ghost" data-act="end-game">End game…</button></div>';
    } else if (p >= 3 && g.home_score !== g.away_score) {
      b += '<button type="button" class="sk-btn big go" data-act="end-game">🏁 End game</button>' +
        '<button type="button" class="sk-btn sm ghost" data-act="next-period">' + esc(startLabel(p + 1)) + ' instead</button>';
    } else {
      b += '<button type="button" class="sk-btn big go" data-act="next-period">▶ ' + esc(startLabel(p + 1)) + '</button>';
      if (p >= 3) b += '<button type="button" class="sk-btn sm ghost" data-act="end-game">End game…</button>';
    }
    if (g.intermission) b += '<button type="button" class="sk-more" data-act="resume">Ended the ' + esc(periodName(p)) + ' too soon? <span>Go back into it</span></button>';
    var missing = goalsWithoutScorer();
    if (missing.length) b += '<button type="button" class="sk-alert" data-act="fix-scorers">' + esc(plural(missing.length, 'goal needs', 'goals need')) + ' a scorer. Tap to add.</button>';
    if (runMode() && !g.intermission) b += '<p class="sk-hint kb">Space bar starts and stops the clock</p>';
    return '<section class="sk-mid" aria-label="Game clock"><div class="sk-mid-a">' + a + '</div><div class="sk-mid-b">' + b + '</div></section>';
  }
  function starsLine(sep) {
    var g = state.game;
    return [g.star1_id, g.star2_id, g.star3_id].map(function (id, i) {
      if (!id) return '';
      var t = teamOf(id);
      return '<div><span>' + ['1st', '2nd', '3rd'][i] + ' star</span>' + esc(pname(id, true) + (t ? ' · ' + t.abbr : '')) + '</div>';
    }).join(sep || '');
  }
  function finalMid() {
    var g = state.game, stars = starsLine(), so = state.signoffs || {}, reps = (state.reports || []).length, b = '';
    if (g.official) {
      b += '<button type="button" class="sk-official" data-act="signoff"><b>✔ Official</b><small>' + esc(so.referee ? 'Signed by ' + so.referee.name : 'Made official by the league office') + '</small></button>';
    } else if (!state.signLock) {
      b += '<button type="button" class="sk-btn sm go" data-act="signoff">✍ Sign the game sheet</button>' + signMini(so);
    }
    b += '<button type="button" class="sk-btn sm blue" data-act="stars">⭐ ' + (stars ? 'Change the three stars' : 'Pick the three stars') + '</button>';
    if (!state.reportLock) b += '<button type="button" class="sk-btn sm ghost" data-act="report">📝 Incident report' + (reps ? ' <small>' + reps + ' sent</small>' : '') + '</button>';
    var page = '<a class="sk-btn sm ghost" href="/games/' + GAME + '" target="_blank" rel="noopener">Game page ↗</a>';
    b += state.lock ? page + '<p class="sk-hint">🔒 ' + esc(state.lock) + '</p>'
      : '<div class="sk-row">' + page + '<button type="button" class="sk-btn sm ghost" data-act="reopen">Reopen</button></div><p class="sk-hint">To fix something, tap it in the game log below.</p>';
    return '<div class="sk-mid-a"><div class="sk-status">Final' + (g.final_type && g.final_type !== 'REG' ? ' / ' + esc(g.final_type) : '') + '</div>' +
      '<div class="sk-finalscore">' + g.away_score + ' – ' + g.home_score + '</div>' +
      '<p class="sk-hint">' + esc(state.away.abbr) + ' at ' + esc(state.home.abbr) + '</p>' + (stars ? '<div class="sk-stars">' + stars + '</div>' : '') + '</div>' +
      '<div class="sk-mid-b">' + b + '</div>';
  }
  // who has signed so far: the two coaches, then the referee
  function signMini(so) {
    return '<div class="sk-sign-mini" aria-label="Signatures">' + [['away', state.away.abbr + ' coach'], ['home', state.home.abbr + ' coach'], ['referee', 'Referee']].map(function (x) {
      return '<span' + (so[x[0]] ? ' class="ok"' : '') + '>' + (so[x[0]] ? '✓ ' : '') + esc(x[1]) + '</span>';
    }).join('') + '</div>';
  }

  // ---- shots only: two big buttons for a second scorekeeper
  function shotsViewHtml() {
    var g = state.game;
    var top = '<div class="sk-sv-top"><span class="sc">' + esc(state.away.abbr) + ' ' + g.away_score + ' – ' + g.home_score + ' ' + esc(state.home.abbr) + '</span>' +
      '<span class="pd">' + esc(g.intermission ? 'End of ' + periodLabel(g.period) : periodLabel(g.period)) + (runMode() && !g.intermission ? '<b id="sk-clock">' + mmss(Math.ceil(remainingNow())) + '</b>' : '') + '</span>' +
      '<button type="button" class="sk-btn sm ghost" data-act="toggle-view">Full console</button></div>';
    var cols = teams().map(function (t) {
      return '<div class="sk-sv-team"><button type="button" class="sk-sv-btn" style="--tc:' + color(t.color) + '" data-act="shot" data-t="' + t.id + '" aria-label="Add a shot for ' + esc(t.abbr) + '">' +
        '<img src="' + esc(t.logo) + '" alt=""><span class="nm">' + esc(t.abbr) + '</span><b>' + shotsFor(t.id) + '</b>' +
        '<span class="per">' + esc(periodLabel(g.period || 1)) + ' period: ' + shotsFor(t.id, g.period || 1) + '</span><em>＋ Shot</em></button>' +
        '<button type="button" class="sk-sv-minus" data-act="unshot" data-t="' + t.id + '">− Take one back</button></div>';
    }).join('');
    return '<div class="sk-sv">' + top + '<div class="sk-sv-teams">' + cols + '</div><p class="sk-hint kb">Keys: V adds a visitor shot, H a home shot.</p></div>';
  }

  // ------------------------------------------------------------------ rendering: the lower panel
  var TABS = [['log', 'Game log'], ['lineup', 'Lineups'], ['shots', 'Shots'], ['players', 'Player stats'], ['info', 'Game info']];
  function renderPanel() {
    var p = document.getElementById('sk-panel');
    if (!p || !state) return;
    var show = stage() === 'final' || (stage() === 'live' && view !== 'shots');
    p.hidden = !show;
    if (!show) return;
    if (busy(p)) { panelStale = true; return; }
    panelStale = false;
    if (!first(TABS, function (x) { return x[0] === tab; })) tab = 'log';
    var n = state.events.length;
    var tabs = '<div class="tabs" role="tablist">' + TABS.map(function (x) {
      return '<button type="button" role="tab" id="tab-' + x[0] + '" aria-selected="' + (tab === x[0]) + '" aria-controls="sk-panel-b" data-tab="' + x[0] + '">' + x[1] + (x[0] === 'log' && n ? ' <small>' + n + '</small>' : '') + '</button>';
    }).join('') + '</div>';
    var body = tab === 'lineup' ? lineupTab() : tab === 'shots' ? shotsTab() : tab === 'players' ? playersTab() : tab === 'info' ? infoTab() : logTab();
    var open = {};
    Array.prototype.forEach.call(p.querySelectorAll('details[data-k]'), function (d) { if (d.open) open[d.getAttribute('data-k')] = true; });
    keepFocus(p, function () { p.innerHTML = tabs + '<div class="sk-panel-b" id="sk-panel-b" role="tabpanel" aria-labelledby="tab-' + tab + '">' + body + '</div>'; });
    Array.prototype.forEach.call(p.querySelectorAll('details[data-k]'), function (d) { if (open[d.getAttribute('data-k')]) d.open = true; });
  }
  function nums(list, tid) {
    return list.filter(function (o) { return o.team_id === tid; }).map(function (o) { var p = player(o.player_id); return p && p.number ? '#' + p.number : '?'; }).join(' ');
  }
  function logRow(e, sc) {
    var t = teamById(e.team_id) || { abbr: '?', color: '' }, tx;
    if (e.type === 'goal') {
      var as = [e.assist1_id, e.assist2_id].filter(Boolean).map(function (id) { return pname(id, true); });
      tx = e.player_id ? '<b>' + esc(pname(e.player_id)) + '</b>' : '<span class="warn">Scorer to come</span>';
      tx += ' <span class="m">' + (as.length ? '(' + esc(as.join(', ')) + ')' : e.player_id ? 'unassisted' : '') + '</span>';
      if (e.strength && e.strength !== 'EV') tx += '<span class="str">' + esc(e.strength) + '</span>';
      var oi = onIceOf(e.id);
      if (oi.length) tx += '<small>On ice: ' + esc(t.abbr + ' ' + nums(oi, e.team_id) + ' · ' + other(e.team_id).abbr + ' ' + nums(oi, other(e.team_id).id)) + '</small>';
    } else if (e.type === 'penalty') {
      var c = penClass(e);
      tx = '<b>' + esc(e.player_id ? pname(e.player_id) : 'Bench') + '</b> ' + esc(e.infraction || 'Penalty') +
        ' <span class="m">' + esc((c ? c.name + ' · ' : '') + (Number(e.pim) || 0) + ' min') + '</span>';
      if (e.served_by_id) tx += '<small>Served by ' + esc(pname(e.served_by_id)) + '</small>';
    } else {
      tx = e.player_id ? 'In net: <b>' + esc(pname(e.player_id)) + '</b>' : '<span class="warn">Goalie pulled</span> <span class="m">empty net</span>';
    }
    if (e.pending) tx += ' <span class="sending">· sending…</span>';
    return '<button type="button" class="sk-ev ' + e.type + '" data-act="edit" data-id="' + esc(e.id) + '" style="--tc:' + color(t.color) + '"' + (e.pending ? ' disabled' : '') + '>' +
      '<span class="tm">' + esc(evTime(e.period, e.elapsed)) + '</span><span class="tag">' + (e.type === 'goal' ? 'Goal' : e.type === 'penalty' ? 'Penalty' : 'Goalie') + '</span>' +
      '<span class="ab">' + esc(t.abbr) + '</span><span class="tx" data-team="' + esc(t.abbr) + '">' + tx + '</span><span class="sc">' + (sc || '') + '</span></button>';
  }
  function logTab() {
    var evs = sortedEvents();
    if (!evs.length) return '<div class="sk-empty">Nothing yet. Goals, penalties and goalie changes show up here, newest first. Tap one to change or delete it.</div>';
    var a = 0, h = 0, scoreAt = {};
    evs.forEach(function (e) { if (e.type === 'goal') { if (e.team_id === state.home.id) h++; else a++; scoreAt[e.id] = a + '–' + h; } });
    var out = '<p class="sk-hint">Newest first. Times are ' + timeWords() + '; scores are visitor–home. Tap a line to change or delete it.</p><div class="sk-log">', lastP = null;
    evs.reverse().forEach(function (e) {
      if (e.period !== lastP) { lastP = e.period; out += '<div class="sk-log-p">' + esc(cap(periodName(e.period))) + '</div>'; }
      out += logRow(e, scoreAt[e.id]);
    });
    return out + '</div>';
  }
  function lineupTab() {
    return '<div class="sk-lu">' + teams().map(function (t) {
      var ps = dressedIds(t).map(player).filter(Boolean).sort(byNumber), start = starterOf(t);
      return '<div><div class="sk-lu-h"><img src="' + esc(t.logo) + '" alt=""><b>' + esc(t.abbr) + '</b><span>' + plural(ps.length, 'player') + ' dressed</span>' +
        '<button type="button" class="sk-btn xs ghost" data-act="lineup" data-t="' + t.id + '">Edit lineup</button></div>' + suspHtml(t) +
        '<div class="sk-net"><span>Starting goalie: <b>' + (start ? esc(pname(start)) : 'not set') + '</b></span><button type="button" class="sk-btn xs ghost" data-act="starter" data-t="' + t.id + '">Change</button></div>' +
        '<div class="sk-lu-list">' + ps.filter(isG).concat(ps.filter(function (p) { return !isG(p); })).map(function (p) {
          return '<span' + (isG(p) ? ' class="g"' : '') + '><b>' + esc(p.number) + '</b>' + esc(p.last) + desig(p) + '</span>';
        }).join('') + '</div></div>';
    }).join('') + '</div>';
  }
  function shotsTab() {
    var maxP = Math.max(3, state.game.period || 1), p;
    state.shots.forEach(function (r) { if (r.period > maxP) maxP = r.period; });
    var head = '<tr><th class="l">Team</th>';
    for (p = 1; p <= maxP; p++) head += '<th>' + periodLabel(p) + '</th>';
    head += '<th>Total</th></tr>';
    var rows = teams().map(function (t) {
      var r = '<tr><td class="l"><b>' + esc(t.abbr) + '</b></td>';
      for (p = 1; p <= maxP; p++) r += '<td><input type="number" min="0" max="200" inputmode="numeric" data-shots="' + t.id + ':' + p + '" value="' + shotsFor(t.id, p) + '" aria-label="' + esc(t.abbr) + ' shots, ' + periodName(p) + '"></td>';
      return r + '<td><b>' + shotsFor(t.id) + '</b></td></tr>';
    }).join('');
    return '<table class="sk-tbl">' + head + rows + '</table><p class="sk-hint">Each box saves when you leave it. The ＋ Shot buttons add to the current period.</p>';
  }
  function playersTab() {
    return '<p class="sk-hint">Shots on goal count up for a goal saved with "Count it as a shot", and on every shot when this device asks for the shooter (Game info). Type time on ice as 18:32. Each box saves when you leave it.</p>' +
      '<div class="sk-lu">' + teams().map(function (t) {
        var ps = dressedIds(t).map(player).filter(Boolean).filter(function (p) { return !isG(p); }).sort(byNumber), credited = 0;
        var rows = ps.map(function (p) {
          var r = pstat(p.id) || {};
          credited += r.shots || 0;
          return '<tr><td>' + esc(p.number) + '</td><td class="l">' + esc(p.first + ' ' + p.last) + desig(p) + '</td>' +
            '<td><input type="number" min="0" max="60" inputmode="numeric" data-pstat="shots" data-pid="' + p.id + '" value="' + (r.shots == null ? '' : r.shots) + '" aria-label="Shots on goal, ' + esc(p.first + ' ' + p.last) + '"></td>' +
            '<td><input type="text" inputmode="numeric" data-pstat="toi" data-pid="' + p.id + '" value="' + (r.toi == null ? '' : mmss(r.toi)) + '" placeholder="0:00" aria-label="Time on ice, ' + esc(p.first + ' ' + p.last) + '"></td></tr>';
        }).join('');
        return '<div><div class="sk-lu-h"><img src="' + esc(t.logo) + '" alt=""><b>' + esc(t.abbr) + '</b><span>' + credited + ' of ' + shotsFor(t.id) + ' shots credited</span></div>' +
          '<table class="sk-tbl"><tr><th>#</th><th class="l">Player</th><th>SOG</th><th>TOI</th></tr>' + rows + '</table>' +
          '<details class="sk-toi" data-k="toi' + t.id + '"><summary>Paste time on ice for ' + esc(t.abbr) + '</summary>' +
          '<textarea class="sk-input" rows="5" data-toi="' + t.id + '" placeholder="One player per line: number, then time&#10;9 18:32&#10;17 21:05" aria-label="Time on ice for ' + esc(t.abbr) + '"></textarea>' +
          '<button type="button" class="sk-btn sm blue" data-act="toi-apply" data-t="' + t.id + '">Apply</button></details></div>';
      }).join('') + '</div>';
  }
  function checkBtn(act, k, on, label) {
    return '<button type="button" class="sk-check' + (on ? ' on' : '') + '" data-act="' + act + '" data-k="' + k + '" role="switch" aria-checked="' + on + '"><span class="box"></span>' + label + '</button>';
  }
  function infoTab() {
    var g = state.game, stars = starsLine(' '), crew = crewText(), reps = state.reports || [];
    return '<div class="sk-form">' +
      (crew ? '<p class="sk-crew"><b>Officials</b> ' + esc(crew) + '</p>' : '') +
      '<div class="sk-grid2"><label>' + (crew ? 'A change tonight' : 'Officials') + '<input data-meta="officials" value="' + esc(g.officials || '') + '" placeholder="' + (crew ? 'e.g. a substitute linesman' : 'Referees and linesmen') + '" autocomplete="off" maxlength="200"></label>' +
      '<label>Attendance<input type="number" min="0" inputmode="numeric" data-meta="attendance" value="' + esc(g.attendance == null ? '' : g.attendance) + '"></label></div>' +
      '<label>Game notes, shown on the game page<textarea rows="3" data-meta="notes">' + esc(g.notes || '') + '</textarea></label></div>' +
      '<div class="sk-set">' +
      '<div><h3>Three stars</h3>' + (stars ? '<div class="sk-stars">' + stars + '</div>' : '<p>Not picked yet.</p>') +
      '<button type="button" class="sk-btn sm blue" data-act="stars" style="margin-top:8px">⭐ Pick the three stars</button></div>' +
      ((g.status === 'live' || g.status === 'final') && !state.reportLock ? '<div><h3>Incident reports</h3><p>For the referee or a linesman: a fight, abuse of an official or anything else the league office should look at. ' +
        'It goes to the league\'s discipline review. Teams don\'t see it.' + (reps.length ? ' Sent for this game: ' + reps.length + '.' : '') + '</p>' +
        '<button type="button" class="sk-btn sm ghost" data-act="report">📝 Write a report</button></div>' : '') +
      '<div><h3>Time keeping</h3>' + clockChoice(g.clockMode, 'clockmode') + '</div>' +
      '<div><h3>On this device</h3><div class="sk-lbl">Show times as</div><div class="sk-chips" role="group" aria-label="Show times as">' +
      [['remaining', 'Time left on the clock'], ['elapsed', 'Time elapsed']].map(function (x) {
        return '<button type="button" class="sk-chip' + (timeMode === x[0] ? ' on' : '') + '" data-act="timemode" data-v="' + x[0] + '" aria-pressed="' + (timeMode === x[0]) + '">' + x[1] + '</button>';
      }).join('') + '</div>' +
      checkBtn('pref', 'autostop', autoStop, 'Stop the clock when I open Goal or Penalty') +
      checkBtn('pref', 'shooters', trackShooters, 'Ask for the shooter\'s number on every shot') +
      checkBtn('toggle-view', 'view', view === 'shots', 'Shots-only screen: two big buttons for a second scorekeeper') + '</div>' +
      (g.status === 'live' && (g.period || 1) > 1 ? '<div><h3>Started a period by mistake?</h3><p>Go back to the ' + periodName(g.period - 1) + '. The clock is reset to the start of it; tap the clock to set the time.</p>' +
        '<button type="button" class="sk-btn sm ghost" data-act="prev-period">Back to the ' + periodName(g.period - 1) + '</button></div>' : '') +
      '<div><h3>Keyboard</h3>' + keysList() + '</div></div>';
  }
  function keysList() {
    return '<div class="sk-keys-list">' +
      '<span><kbd>Space</kbd></span><span>Start or stop the clock</span>' +
      '<span><kbd>V</kbd> <kbd>H</kbd></span><span>Shot for the visitors / the home team</span>' +
      '<span><kbd>Shift</kbd>+<kbd>V</kbd> <kbd>Shift</kbd>+<kbd>H</kbd></span><span>Goal for the visitors / the home team</span>' +
      '<span><kbd>0</kbd>–<kbd>9</kbd></span><span>In a goal or penalty: type the jersey number (or the time when it is selected)</span>' +
      '<span><kbd>Enter</kbd> <kbd>Esc</kbd></span><span>Save / close</span>' +
      '<span><kbd>Ctrl</kbd>+<kbd>Z</kbd></span><span>Undo the last goal, penalty or goalie change</span>' +
      '<span><kbd>?</kbd></span><span>Help</span></div>';
  }

  // ------------------------------------------------------------------ sheets
  function openSheet(sh) {
    if (returnTo && returnTo !== sh) { sh.back = returnTo; }
    returnTo = null;
    cur = sh;
    sh.err = sh.err || '';
    renderSheet(true);
    sheetEl.insertBefore(toastsEl, sheetF);   // toasts show inside the sheet, above its buttons
    if (!sheetEl.open) { try { sheetEl.showModal(); } catch (e) { sheetEl.setAttribute('open', ''); } }
    sheetB.setAttribute('tabindex', '-1');
    try { sheetB.focus({ preventScroll: true }); } catch (e) { sheetB.focus(); }
  }
  function closeSheet() {
    var sh = cur;
    cur = null;
    if (sh && sh.typedTimer) clearTimeout(sh.typedTimer);
    if (sh && sh.back && sheetEl.open) { cur = sh.back; cur.err = ''; renderSheet(true); return; }
    if (sheetEl.open) { try { sheetEl.close(); } catch (e) { sheetEl.removeAttribute('open'); } }
    document.body.appendChild(toastsEl);
    if (mainStale) renderMain();
  }
  function renderSheet(fresh) {
    var sh = cur;
    if (!sh) return;
    var t = sh.tid ? teamById(sh.tid) : null;
    sheetEl.style.setProperty('--tc', t ? color(t.color) : '#334155');
    sheetH.innerHTML = (t ? '<img src="' + esc(t.logo) + '" alt="">' : '') + '<h2 id="sheet-title">' + esc(sh.title()) + '</h2>' +
      (sh.note ? '<span class="note">' + esc(sh.note) + '</span>' : '') + '<button type="button" class="sk-x" data-s="close" aria-label="Close">✕</button>';
    var top = fresh ? 0 : sheetB.scrollTop;
    sheetB.innerHTML = sh.body();
    sheetB.scrollTop = top;
    sheetF.innerHTML = (sh.err ? '<div class="sk-err" role="alert">' + esc(sh.err) + '</div>' : '') + (sh.foot ? sh.foot() : '');
    if (sh.after) sh.after();   // e.g. draw a signature back onto its new pad
    if (sh.focus) {
      var f = sheetB.querySelector(sh.focus);
      sh.focus = null;
      if (f) { f.focus(); if (f.select && f.value) { try { f.select(); } catch (e) { /* not selectable */ } } }
    }
  }
  function footBtns(sh, saveLabel, extra) {
    return (sh.ev ? '<button type="button" class="sk-btn sm ghost danger" data-s="del">Delete</button>' : '') + '<span class="sp"></span>' +
      '<button type="button" class="sk-btn sm ghost" data-s="cancel">Cancel</button>' + (extra || '') +
      '<button type="button" class="sk-btn sm go" data-s="save">' + saveLabel + '</button>';
  }
  function slotHtml(sh, k, label, v, none) {
    var txt = v === null || v === undefined ? 'Choose' : v === 0 ? none : pname(v, true);
    return '<button type="button" class="sk-slot' + (sh.active === k ? ' on' : '') + (v ? ' set' : v === 0 ? ' none' : '') + '" data-s="slot" data-k="' + k + '" aria-pressed="' + (sh.active === k) + '">' +
      '<small>' + esc(label) + '</small><b>' + esc(txt) + '</b></button>';
  }
  function typedHtml(sh) { return sh.typed ? ' <span class="sk-typed">#' + esc(sh.typed) + '…</span>' : ''; }

  // ---- jersey numbers
  function gridPlayers(t, o) {
    o = o || {};
    var dressed = dressedIds(t);
    return t.roster.filter(function (p) {
      if (o.filter && !o.filter(p)) return false;
      return o.showAll || dressed.indexOf(p.id) >= 0 || (o.keep && o.keep.indexOf(p.id) >= 0);
    }).sort(function (a, b) {
      var ga = isG(a) ? 1 : 0, gb = isG(b) ? 1 : 0;
      return (o.goalies === 'first' ? gb - ga : ga - gb) || byNumber(a, b);
    });
  }
  function gridHtml(t, o) {
    o = o || {};
    var ps = gridPlayers(t, o), dressed = dressedIds(t);
    var hidden = o.showAll || o.noAll ? 0 : gridPlayers(t, assign({}, o, { showAll: true })).length - ps.length;
    var h = ps.length ? '<div class="sk-grid" role="group" aria-label="' + esc(o.label || 'Players') + '">' + ps.map(function (p) {
      var mark = o.marks ? o.marks[p.id] : '', out = dressed.indexOf(p.id) < 0;
      return '<button type="button" class="sk-pl' + (isG(p) ? ' g' : '') + (p.susp ? ' susp' : '') + (mark ? ' on' : '') + (out ? ' out' : '') + '" data-s="pick" data-p="' + p.id + '"' +
        ' aria-pressed="' + !!mark + '" aria-label="' + esc(pname(p.id) + (isG(p) ? ', goalie' : '') + (out ? ', not dressed' : '') + (p.susp ? ', suspended' : '')) + '">' +
        '<b>' + esc(p.number || '–') + '</b><span>' + esc(p.last) + '</span>' + (mark ? '<i>' + esc(mark) + '</i>' : '') + '</button>';
    }).join('') + '</div>' : '<p class="sk-hint">' + esc(o.empty || 'Nobody to pick here.') + '</p>';
    if (hidden > 0) h += '<button type="button" class="sk-more" data-s="all">Not in the list? Show the rest of the roster <span>(' + hidden + ' more)</span></button>';
    if (o.add && t.canRoster) h += '<button type="button" class="sk-more" data-s="addp">Not on the roster? Add a player <span>(from the system, or new)</span></button>';
    return h;
  }
  // typing a jersey number on a keyboard: pick as soon as it can only be one player
  function typeDigit(sh, d) {
    var list = sh.candidates ? sh.candidates() : null;
    if (!list) return;
    clearTimeout(sh.typedTimer);
    var typed = (sh.typed || '') + d;
    var exact = list.filter(function (p) { return String(p.number) === typed; });
    var longer = list.filter(function (p) { return String(p.number).indexOf(typed) === 0 && String(p.number) !== typed; });
    if (!exact.length && !longer.length) { sh.typed = ''; throw new Error('No #' + typed + ' in the list'); }
    if (exact.length === 1 && !longer.length) { sh.typed = ''; sh.pick(exact[0].id); return; }
    sh.typed = typed;
    sh.typedTimer = setTimeout(function () {
      if (cur !== sh || sh.typed !== typed) return;
      sh.typed = '';
      try { if (exact.length) sh.pick(exact[0].id); } catch (err) { sh.err = err.message; }
      if (cur === sh) renderSheet();
    }, 900);
  }

  // ---- time: period + the time on the clock, typed like a microwave (1 2 3 4 = 12:34)
  function secToDigits(sec) { sec = Math.max(0, Math.round(sec)); var m = Math.floor(sec / 60); return (m ? String(m) : '') + pad2(sec % 60); }
  function digitsText(d) { if (!d) return '--:--'; var x = d.length < 3 ? ('000' + d).slice(-3) : d; return Number(x.slice(0, -2)) + ':' + x.slice(-2); }
  function digitsToSec(d) { var x = ('0000' + d).slice(-4), ss = Number(x.slice(2)); return ss > 59 ? NaN : Number(x.slice(0, 2)) * 60 + ss; }
  function timeInit(sh, ev) {
    var g = state.game;
    if (ev) { sh.period = ev.period; sh.digits = secToDigits(showSec(ev.period, ev.elapsed)); return; }
    sh.period = g.period || 1;
    sh.digits = runMode() && g.status === 'live' ? secToDigits(showSec(sh.period, elapsedNow())) : '';
  }
  function timeKey(sh, k) {
    if (k === 'ok') { sh.active = sh.afterTime ? sh.afterTime() : null; return; }
    var d = sh.fresh ? '' : (sh.digits || '');
    sh.fresh = false;
    if (k === 'C') d = '';
    else if (k === 'back') d = d.slice(0, -1);
    else if (/^\d$/.test(k)) { if (d.length >= 4) return; d = (d + k).replace(/^0+(?=\d)/, ''); }
    sh.digits = d;
    if (sh.onTime) sh.onTime();
    if (d.length === 4 && sh.afterTime) sh.active = sh.afterTime();
  }
  function timeRead(sh) {
    if (!sh.digits) { sh.active = 'time'; sh.fresh = true; throw new Error('Type the time from the clock.'); }
    var sec = digitsToSec(sh.digits), len = periodLen(sh.period);
    if (isNaN(sec)) { sh.active = 'time'; sh.fresh = true; throw new Error('The seconds can only go up to 59.'); }
    if (sec > len) { sh.active = 'time'; sh.fresh = true; throw new Error('The ' + periodName(sh.period) + ' is only ' + mmss(len) + ' long.'); }
    return { period: sh.period, elapsed: timeMode === 'remaining' ? len - sec : sec };
  }
  function keypad(ok) {
    return '<div class="sk-keys">' + ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', 'back'].map(function (x) {
      return '<button type="button" data-s="key" data-v="' + x + '"' + (x === 'back' ? ' aria-label="Delete a digit">⌫' : x === 'C' ? ' aria-label="Clear">C' : '>' + x) + '</button>';
    }).join('') + (ok ? '<button type="button" class="ok" data-s="key" data-v="ok">OK</button>' : '') + '</div>';
  }
  function timeHtml(sh) {
    var g = state.game, maxP = Math.max(3, g.period || 1, sh.period || 1), chips = '', on = sh.active === 'time';
    for (var p = 1; p <= maxP; p++) chips += '<button type="button" class="sk-chip' + (sh.period === p ? ' on' : '') + '" data-s="per" data-v="' + p + '" aria-pressed="' + (sh.period === p) + '">' + periodLabel(p) + '</button>';
    var hint = runMode() && g.status === 'live' && !sh.ev ? 'filled in from the clock; tap to change' : 'from the arena clock';
    return '<div class="sk-time' + (on ? ' on' : '') + '"><div class="sk-lbl">When <span>' + timeWords() + ', ' + hint + '</span></div>' +
      '<div class="sk-time-row"><div class="sk-chips sm" role="group" aria-label="Period">' + chips + '</div>' +
      '<button type="button" class="sk-time-v' + (sh.digits ? '' : ' need') + '" data-s="time" aria-label="Time ' + esc(digitsText(sh.digits)) + '. Tap to type it">' + (sh.digits ? esc(digitsText(sh.digits)) : 'Type the time') + '</button></div>' +
      (on ? keypad(true) : '') + '</div>';
  }

  // ---- goal
  function openGoal(tid, ev) {
    var g = state.game;
    if (!ev && g.status !== 'live') return;
    var t = teamById(tid);
    var sh = { kind: 'goal', tid: tid, ev: ev || null, note: ev ? '' : stopForWhistle(), showAll: false, typed: '', oiTouched: false };
    if (ev) {
      var oi = onIceOf(ev.id);
      assign(sh, { slots: { g: ev.player_id || 0, a1: ev.assist1_id || 0, a2: ev.assist2_id || 0 }, active: null, strength: ev.strength || 'EV', strengthAuto: false,
        oiFor: oi.filter(function (o) { return o.team_id === tid; }).map(function (o) { return o.player_id; }),
        oiAgainst: oi.filter(function (o) { return o.team_id !== tid; }).map(function (o) { return o.player_id; }), oiOpen: oi.length > 0 });
    } else {
      assign(sh, { slots: { g: null, a1: null, a2: null }, active: runMode() ? 'g' : 'time', fresh: true, strengthAuto: true, addShot: true, oiFor: [], oiAgainst: [], oiOpen: pref('oi', '0') === '1' });
    }
    timeInit(sh, ev);
    var order = ['g', 'a1', 'a2'];
    function nextEmpty(k) {
      var i = order.indexOf(k);
      for (var j = 1; j <= 3; j++) { var x = order[(i + j) % 3]; if (sh.slots[x] === null) return x; }
      return null;
    }
    function auto() {
      var gt;
      try { var tm = timeRead(assign({}, sh)); gt = gameTime(tm.period, tm.elapsed); } catch (e) { gt = nowGT(); }
      return strengthAt(tid, gt, ev ? ev.id : null);
    }
    sh.afterTime = function () { return sh.slots.g === null ? 'g' : null; };
    sh.onTime = function () { if (sh.strengthAuto) sh.strength = auto().s; };
    sh.onTime();
    sh.title = function () { return (ev ? 'Edit goal' : 'Goal') + ' · ' + t.abbr; };
    sh.candidates = function () { return order.indexOf(sh.active) >= 0 ? gridPlayers(t, { showAll: sh.showAll, keep: [sh.slots.g, sh.slots.a1, sh.slots.a2] }) : null; };
    sh.pick = function (pid) {
      var k = order.indexOf(sh.active) >= 0 ? sh.active : (nextEmpty('a2') || 'g');
      order.forEach(function (x) { if (x !== k && sh.slots[x] === pid) sh.slots[x] = null; });
      sh.slots[k] = pid;
      sh.active = nextEmpty(k);
    };
    sh.clearActive = function () { if (order.indexOf(sh.active) >= 0) sh.slots[sh.active] = null; };
    sh.body = function () {
      t = teamById(tid);   // as it is now: a player added from here is on it
      var s = sh.slots, h = '<div class="sk-slots" style="--n:3">' + slotHtml(sh, 'g', 'Goal', s.g, 'To come') + slotHtml(sh, 'a1', 'Assist', s.a1, 'None') + slotHtml(sh, 'a2', '2nd assist', s.a2, 'None') + '</div>';
      if (order.indexOf(sh.active) >= 0) {
        var marks = {};
        if (s.g) marks[s.g] = 'G';
        if (s.a1) marks[s.a1] = 'A1';
        if (s.a2) marks[s.a2] = 'A2';
        h += '<div class="sk-grid-h">' + (sh.active === 'g' ? 'Who scored?' : sh.active === 'a1' ? 'First assist' : 'Second assist') + typedHtml(sh) + '</div>' +
          gridHtml(t, { showAll: sh.showAll, marks: marks, keep: [s.g, s.a1, s.a2], label: 'Players', add: true }) +
          '<div class="sk-grid-x"><button type="button" class="sk-btn sm ghost" data-s="none">' + (sh.active === 'g' ? 'Scorer not reported yet' : sh.active === 'a1' ? 'Unassisted' : 'No 2nd assist') + '</button></div>';
      }
      var a = auto(), names = { EV: 'Even', PP: 'Power play', SH: 'Shorthanded', EN: 'Empty net', PS: 'Penalty shot' };
      h += '<div><div class="sk-lbl">Strength <span>' + (sh.strengthAuto ? 'auto: ' + names[a.s] + ', ' + esc(a.why) :
        'chosen by you · <button type="button" class="sk-more" data-s="str-auto">back to auto (' + names[a.s] + ')</button>') + '</span></div>' +
        '<div class="sk-chips str" role="group" aria-label="Strength">' + ['EV', 'PP', 'SH', 'EN', 'PS'].map(function (k) {
          return '<button type="button" class="sk-chip' + (sh.strength === k ? ' on' : '') + '" data-s="str" data-v="' + k + '" aria-pressed="' + (sh.strength === k) + '" aria-label="' + names[k] + '" title="' + names[k] + '">' +
            '<span class="ln">' + names[k] + '</span><span class="sn">' + k + '</span></button>';
        }).join('') + '</div></div>';
      h += timeHtml(sh);
      if (!ev) h += '<button type="button" class="sk-check' + (sh.addShot ? ' on' : '') + '" data-s="addshot" role="switch" aria-checked="' + !!sh.addShot + '"><span class="box"></span>Count it as a shot on goal</button>';
      return h + onIceHtml(sh, t);
    };
    sh.foot = function () { return footBtns(sh, ev ? 'Save' : 'Save goal'); };
    sh.click = function (a, b) {
      if (a === 'slot') { var k = b.getAttribute('data-k'); sh.active = sh.active === k ? null : k; sh.typed = ''; }
      else if (a === 'pick') sh.pick(Number(b.getAttribute('data-p')));
      else if (a === 'none') {
        if (sh.active === 'g') { sh.slots.g = 0; if (sh.slots.a1 === null) sh.slots.a1 = 0; if (sh.slots.a2 === null) sh.slots.a2 = 0; }
        else if (sh.active === 'a1') { sh.slots.a1 = 0; sh.slots.a2 = 0; }
        else if (sh.active === 'a2') sh.slots.a2 = 0;
        sh.active = nextEmpty(sh.active || 'a2');
      }
      else if (a === 'str') { sh.strength = b.getAttribute('data-v'); sh.strengthAuto = false; }
      else if (a === 'str-auto') { sh.strengthAuto = true; sh.onTime(); }
      else if (a === 'addp') addFrom(sh);
      else if (a === 'addshot') sh.addShot = !sh.addShot;
      else if (a === 'oi') { sh.oiOpen = !sh.oiOpen; setPref('oi', sh.oiOpen ? '1' : '0'); }
      else if (a === 'oi-p') toggleOnIce(sh, Number(b.getAttribute('data-p')), b.getAttribute('data-side'));
      else if (a === 'del') deleteEvent(ev);
    };
    sh.save = function () {
      var s = sh.slots, tm = timeRead(sh);
      if (s.g === null) { sh.active = 'g'; throw new Error('Pick the scorer, or tap "Scorer not reported yet".'); }
      var body = { type: 'goal', team_id: tid, period: tm.period, elapsed: tm.elapsed, player_id: s.g || null, assist1_id: s.a1 || null, assist2_id: s.a2 || null, strength: sh.strength || 'EV' };
      if (!body.assist1_id && body.assist2_id) { body.assist1_id = body.assist2_id; body.assist2_id = null; }
      if (sh.oiTouched) {
        var forced = [s.g, s.a1, s.a2].filter(Boolean);
        body.on_ice_for = sh.oiFor.length || sh.oiAgainst.length ? uniq(sh.oiFor.concat(forced)) : [];
        body.on_ice_against = sh.oiAgainst.slice();
      }
      dress(t, [body.player_id, body.assist1_id, body.assist2_id].concat(body.on_ice_for || []));
      dress(other(tid), body.on_ice_against || []);
      closeSheet();
      if (ev) { send('/events/' + ev.id, body); toast('Goal updated', 'ok'); return; }
      body.add_shot = !!sh.addShot;
      var qid = send('/events', body);
      undoToast('🚨 Goal ' + t.abbr + ' · ' + (body.player_id ? pname(body.player_id, true) : 'scorer to come'), function () { undoAdded(qid, 'Goal taken back'); });
    };
    openSheet(sh);
  }
  function onIceHtml(sh, t) {
    var h = '<div><button type="button" class="sk-more" data-s="oi" aria-expanded="' + !!sh.oiOpen + '">' + (sh.oiOpen ? '▾' : '▸') + ' On ice for this goal <span>optional, for plus/minus</span></button>';
    if (!sh.oiOpen) return h + '</div>';
    var forced = [sh.slots.g, sh.slots.a1, sh.slots.a2].filter(Boolean);
    function chips(team, sideK, picked) {
      var ps = gridPlayers(team, { keep: picked, filter: function (p) { return !isG(p); } });
      var n = uniq(picked.concat(sideK === 'for' ? forced : [])).length;
      return '<div class="sk-grid-h" style="margin-top:12px"><img src="' + esc(team.logo) + '" alt="">' + esc(team.abbr) + ' <span class="sk-hint">' + (sideK === 'for' ? 'scored' : 'scored on') + ' · ' + n + ' of 6 max</span></div>' +
        '<div class="sk-chips sm" style="margin-top:10px">' + ps.map(function (p) {
          var lock = sideK === 'for' && forced.indexOf(p.id) >= 0, on = lock || picked.indexOf(p.id) >= 0;
          return '<button type="button" class="sk-chip' + (on ? ' on' : '') + '" data-s="oi-p" data-side="' + sideK + '" data-p="' + p.id + '" aria-pressed="' + on + '"' +
            (lock ? ' disabled title="The scorer and the assists were on the ice"' : '') + ' aria-label="' + esc(pname(p.id)) + '">' + esc(p.number || p.last) + '</button>';
        }).join('') + '</div>';
    }
    return h + chips(t, 'for', sh.oiFor) + chips(other(t.id), 'against', sh.oiAgainst) + '</div>';
  }
  function toggleOnIce(sh, pid, sideK) {
    var arr = sideK === 'for' ? sh.oiFor : sh.oiAgainst, i = arr.indexOf(pid);
    sh.oiTouched = true;
    if (i >= 0) { arr.splice(i, 1); return; }
    var n = uniq(arr.concat(sideK === 'for' ? [sh.slots.g, sh.slots.a1, sh.slots.a2] : [])).length;
    if (n >= 6) throw new Error('Six skaters at most. Tap one to take them off first.');
    arr.push(pid);
  }

  // ---- penalty
  function defaultClassId() {
    var cs = penClasses().filter(function (c) { return c.active; }).sort(function (a, b) { return a.minutes - b.minutes; });
    var c = first(cs, function (x) { return x.pp; }) || cs[0];
    return c ? c.id : null;
  }
  function needsServer(sh) { return sh.slots.p === 0 || isG(player(sh.slots.p)); }
  function openPenalty(tid, ev, carry) {
    var g = state.game;
    if (!ev && g.status !== 'live') return;
    var sh = { kind: 'pen', tid: tid, ev: ev || null, note: ev || carry ? '' : stopForWhistle(), showAll: false, typed: '', carry: carry || null, infMore: false, infQ: '' };
    if (ev) {
      var pc = penClass(ev);
      assign(sh, { slots: { p: ev.player_id || 0, sb: ev.served_by_id || null }, inf: ev.infraction || '', cls: pc ? pc.id : null, clsTouched: true, active: null });
      timeInit(sh, ev);
    } else {
      assign(sh, { slots: { p: null, sb: null }, inf: '', cls: defaultClassId(), clsTouched: false });
      if (carry) { sh.period = carry.period; sh.digits = carry.digits; } else timeInit(sh, null);
      sh.active = !runMode() && !carry ? 'time' : 'p';
      sh.fresh = true;
    }
    sh.afterTime = function () { return sh.slots.p === null ? 'p' : null; };
    sh.title = function () { return (ev ? 'Edit penalty' : 'Penalty') + ' · ' + teamById(sh.tid).abbr; };
    sh.candidates = function () {
      var t = teamById(sh.tid);
      if (sh.active === 'p') return gridPlayers(t, { showAll: sh.showAll, keep: [sh.slots.p] });
      if (sh.active === 'sb') return gridPlayers(t, { showAll: sh.showAll, keep: [sh.slots.sb], filter: function (p) { return !isG(p) && p.id !== sh.slots.p; } });
      return null;
    };
    sh.pick = function (pid) {
      if (sh.active === 'sb') {
        if (pid === sh.slots.p) throw new Error('Pick someone else to serve it.');
        sh.slots.sb = pid; sh.active = null; return;
      }
      sh.slots.p = pid;
      if (sh.slots.sb === pid) sh.slots.sb = null;
      sh.active = isG(player(pid)) && !sh.slots.sb ? 'sb' : null;
    };
    sh.clearActive = function () { if (sh.active === 'p' || sh.active === 'sb') sh.slots[sh.active] = null; };
    sh.body = function () {
      var t = teamById(sh.tid), s = sh.slots, h = '', serve = needsServer(sh);
      if (sh.carry && sh.carry.saved) h += '<div class="sk-ok"><span>✓ Saved: ' + esc(sh.carry.saved) + '</span><button type="button" class="sk-btn xs ghost" data-s="undo-prev">Undo</button></div>';
      if (!ev) h += '<div class="sk-chips" role="group" aria-label="Team">' + teams().map(function (x) {
        return '<button type="button" class="sk-chip team' + (x.id === sh.tid ? ' on' : '') + '" style="--c:' + color(x.color) + '" data-s="team" data-v="' + x.id + '" aria-pressed="' + (x.id === sh.tid) + '">' + esc(x.abbr + ' · ' + x.name) + '</button>';
      }).join('') + '</div>';
      h += '<div class="sk-slots" style="--n:' + (serve ? 2 : 1) + '">' + slotHtml(sh, 'p', 'Penalty to', s.p, 'Bench (team)') + (serve ? slotHtml(sh, 'sb', 'Served by', s.sb, '') : '') + '</div>';
      if (sh.active === 'p' || sh.active === 'sb') {
        var marks = {};
        if (s.p) marks[s.p] = 'P';
        if (s.sb) marks[s.sb] = 'S';
        h += '<div class="sk-grid-h">' + (sh.active === 'p' ? 'Who got the penalty?' : 'Who serves it in the box?') + typedHtml(sh) + '</div>' +
          gridHtml(t, { showAll: sh.showAll, marks: marks, keep: [s.p, s.sb], add: true, filter: sh.active === 'sb' ? function (p) { return !isG(p) && p.id !== s.p; } : null }) +
          '<div class="sk-grid-x">' + (sh.active === 'p' ? '<button type="button" class="sk-btn sm ghost" data-s="bench">Bench / team penalty</button>' : '<button type="button" class="sk-btn sm ghost" data-s="nosb">Skip for now</button>') + '</div>';
      }
      return h + infHtml(sh) + lenHtml(sh) + timeHtml(sh);
    };
    sh.foot = function () { return footBtns(sh, ev ? 'Save' : 'Save penalty', ev ? '' : '<button type="button" class="sk-btn sm ghost" data-s="save" data-v="more">Save + another</button>'); };
    sh.click = function (a, b) {
      var v = b.getAttribute('data-v');
      if (a === 'slot') { var k = b.getAttribute('data-k'); sh.active = sh.active === k ? null : k; sh.typed = ''; }
      else if (a === 'pick') sh.pick(Number(b.getAttribute('data-p')));
      else if (a === 'bench') { sh.slots.p = 0; sh.active = sh.slots.sb ? null : 'sb'; }
      else if (a === 'addp') addFrom(sh);
      else if (a === 'nosb') { sh.slots.sb = null; sh.active = null; }
      else if (a === 'team') { if (Number(v) !== sh.tid) { sh.tid = Number(v); sh.slots = { p: null, sb: null }; sh.active = 'p'; sh.showAll = false; } }
      else if (a === 'inf') {
        sh.inf = v; sh.infMore = false; sh.infQ = '';
        var ty = typeByName(v);
        if (!sh.clsTouched && ty && ty.class_id && classById(ty.class_id)) sh.cls = ty.class_id;
      }
      else if (a === 'inf-more') { sh.infMore = !sh.infMore; if (sh.infMore) sh.focus = '[data-i="inf"]'; }
      else if (a === 'cls') { sh.cls = Number(v); sh.clsTouched = true; }
      else if (a === 'undo-prev') { undoAdded(sh.carry.qid, 'Penalty taken back'); sh.carry.saved = ''; }
      else if (a === 'del') deleteEvent(ev);
    };
    sh.input = function (e) {
      if (e.target.getAttribute('data-i') !== 'inf') return;
      sh.infQ = e.target.value;
      var l = document.getElementById('sk-inf-list');
      if (l) l.innerHTML = infList(sh);
    };
    sh.enter = function () {
      var q = sh.infQ.trim();
      if (!q) return;
      var m = infMatches(q);
      sh.click('inf', { getAttribute: function () { return m.length ? m[0].name : q; } });
    };
    sh.save = function (mode) {
      var s = sh.slots, t = teamById(sh.tid), tm = timeRead(sh);
      if (s.p === null) { sh.active = 'p'; throw new Error('Pick who got the penalty, or tap "Bench / team penalty".'); }
      if (!sh.inf) throw new Error('Pick the infraction.');
      var c = classById(sh.cls);
      var body = { type: 'penalty', team_id: sh.tid, period: tm.period, elapsed: tm.elapsed, player_id: s.p || null, served_by_id: needsServer(sh) ? s.sb || null : null,
        infraction: sh.inf, penalty_class_id: c ? c.id : null, pim: c ? c.minutes : 2 };
      dress(t, [body.player_id, body.served_by_id]);
      var label = t.abbr + ' ' + (s.p ? pname(s.p, true) : 'bench') + ' · ' + sh.inf + ' ' + body.pim + ' min';
      if (ev) { closeSheet(); send('/events/' + ev.id, body); toast('Penalty updated', 'ok'); return; }
      var qid = send('/events', body);
      if (mode === 'more') { openPenalty(sh.tid, null, { period: sh.period, digits: sh.digits, saved: label, qid: qid }); return; }
      closeSheet();
      undoToast('Penalty ' + label, function () { undoAdded(qid, 'Penalty taken back'); });
    };
    openSheet(sh);
  }
  function infMatches(q) {
    q = String(q || '').trim().toLowerCase();
    return ((state.pen && state.pen.types) || []).filter(function (x) { return !q || x.name.toLowerCase().indexOf(q) >= 0; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
  }
  function infChip(sh, name, label) {
    var on = !!sh.inf && sh.inf.toLowerCase() === name.toLowerCase();
    return '<button type="button" class="sk-chip' + (on ? ' on' : '') + '" data-s="inf" data-v="' + esc(name) + '" aria-pressed="' + on + '">' + esc(label || name) + '</button>';
  }
  function infList(sh) {
    var q = sh.infQ.trim(), h = infMatches(q).map(function (x) { return infChip(sh, x.name); }).join('');
    if (q && !typeByName(q)) h += infChip(sh, q, 'Use "' + q + '"');
    return h || '<p class="sk-hint">No infractions match.</p>';
  }
  function infHtml(sh) {
    var top = ((state.pen && state.pen.types) || []).slice().sort(function (a, b) { return b.uses - a.uses || a.name.localeCompare(b.name); }).slice(0, 12);
    if (sh.inf && !first(top, function (x) { return x.name.toLowerCase() === sh.inf.toLowerCase(); })) top.push({ name: sh.inf });
    var h = '<div><div class="sk-lbl">Infraction</div><div class="sk-chips">' + top.map(function (x) { return infChip(sh, x.name); }).join('') +
      '<button type="button" class="sk-chip" data-s="inf-more" aria-expanded="' + sh.infMore + '">' + (sh.infMore ? 'Fewer' : 'More…') + '</button></div>';
    if (sh.infMore) h += '<div style="margin-top:10px"><input type="search" class="sk-search" data-i="inf" placeholder="Search, or type a new one" value="' + esc(sh.infQ) + '" autocomplete="off" enterkeyhint="done" aria-label="Search infractions">' +
      '<div class="sk-chips" id="sk-inf-list">' + infList(sh) + '</div></div>';
    return h + '</div>';
  }
  function lenHtml(sh) {
    var cs = penClasses().filter(function (c) { return c.active || c.id === sh.cls; }).sort(function (a, b) { return a.minutes - b.minutes; });
    return '<div><div class="sk-lbl">Length</div><div class="sk-chips" role="group" aria-label="Length">' + cs.map(function (c) {
      var on = c.id === sh.cls;
      return '<button type="button" class="sk-chip' + (on ? ' on' : '') + '" data-s="cls" data-v="' + c.id + '" aria-pressed="' + on + '">' + esc(c.name) + ' <small>' + c.minutes + ' min</small></button>';
    }).join('') + '</div></div>';
  }

  // ---- goalie change, starting goalie, pulled goalie
  function openGoalie(tid, o) {
    o = o || {};
    var ev = o.ev || null, t = teamById(tid), mode = o.mode || 'change';
    if (mode === 'change' && !ev && state.game.status !== 'live') mode = 'starter';
    var sh = { kind: 'goalie', tid: tid, ev: ev, showAll: false, typed: '', emerg: false };
    sh.pickId = ev ? (ev.player_id || 0) : ('preset' in o ? o.preset : null);
    if (mode === 'change') { timeInit(sh, ev); sh.active = o.timeFirst || (!runMode() && !ev) ? 'time' : (ev ? null : 'g'); sh.fresh = true; }
    else sh.active = 'g';
    var list = function () { return gridPlayers(t, { showAll: sh.emerg ? sh.showAll : true, filter: function (p) { return sh.emerg ? !isG(p) : isG(p); } }); };
    sh.afterTime = function () { return sh.pickId === null ? 'g' : null; };
    sh.title = function () { return (mode === 'starter' ? 'Starting goalie' : ev ? 'Edit goalie change' : 'Goalie change') + ' · ' + t.abbr; };
    sh.candidates = function () { return sh.active === 'g' ? list() : null; };
    sh.pick = function (pid) {
      if (mode === 'starter') {
        closeSheet();
        dress(t, [pid]);
        send('/starter', { team_id: tid, player_id: pid });
        toast(pname(pid, true) + ' starts in net for ' + t.abbr, 'ok');
        return;
      }
      sh.pickId = pid; sh.active = null;
    };
    sh.body = function () {
      var h = '';
      if (mode !== 'starter') h += '<div class="sk-slots" style="--n:1">' + slotHtml(sh, 'g', 'In net', sh.pickId, '🥅 Empty net') + '</div>';
      if (sh.active === 'g') {
        var marks = {};
        if (sh.pickId) marks[sh.pickId] = '✓';
        var curG = mode === 'starter' ? starterOf(t) : currentGoalie(t.id);
        if (curG && !marks[curG]) marks[curG] = 'now';
        h += '<div class="sk-grid-h">' + (sh.emerg ? 'Which skater goes in net?' : mode === 'starter' ? 'Who starts in net?' : 'Who is in net now?') + typedHtml(sh) + '</div>' +
          gridHtml(t, { showAll: sh.emerg ? sh.showAll : true, marks: marks, filter: function (p) { return sh.emerg ? !isG(p) : isG(p); }, empty: 'No goalies on this roster.' }) +
          '<div class="sk-grid-x">' + (mode !== 'starter' ? '<button type="button" class="sk-btn sm red" data-s="empty">🥅 Empty net (goalie pulled)</button>' : '') +
          '<button type="button" class="sk-btn sm ghost" data-s="emerg">' + (sh.emerg ? 'Show the goalies' : 'Emergency: a skater in net') + '</button></div>';
      }
      if (mode === 'change') h += timeHtml(sh);
      return h;
    };
    sh.foot = function () {
      return mode === 'starter' ? '<span class="sp"></span><button type="button" class="sk-btn sm ghost" data-s="cancel">Cancel</button>' : footBtns(sh, 'Save');
    };
    sh.click = function (a, b) {
      if (a === 'slot') sh.active = sh.active === 'g' ? null : 'g';
      else if (a === 'pick') sh.pick(Number(b.getAttribute('data-p')));
      else if (a === 'empty') { sh.pickId = 0; sh.active = null; }
      else if (a === 'emerg') { sh.emerg = !sh.emerg; sh.showAll = false; }
      else if (a === 'del') deleteEvent(ev);
    };
    sh.save = function () {
      if (mode === 'starter') return;
      if (sh.pickId === null) { sh.active = 'g'; throw new Error('Pick the goalie, or tap "Empty net".'); }
      var tm = timeRead(sh), body = { type: 'goalie', team_id: tid, period: tm.period, elapsed: tm.elapsed, player_id: sh.pickId || null };
      dress(t, [body.player_id]);
      closeSheet();
      if (ev) { send('/events/' + ev.id, body); toast('Goalie change updated', 'ok'); return; }
      var qid = send('/events', body);
      undoToast(body.player_id ? pname(body.player_id, true) + ' in net for ' + t.abbr : t.abbr + ' goalie pulled', function () { undoAdded(qid, 'Goalie change taken back'); });
    };
    openSheet(sh);
  }
  // one tap on the clock: pull the goalie now, or put the last one back in
  function pullGoalie(tid, back) {
    var t = teamById(tid), g = state.game, pid = back ? lastRealGoalie(tid) : null;
    if (back && !pid) { openGoalie(tid, {}); return; }
    if (!runMode()) { openGoalie(tid, { preset: back ? pid : 0, timeFirst: 'time' }); return; }
    var qid = send('/events', { type: 'goalie', team_id: tid, period: g.period || 1, elapsed: elapsedNow(), player_id: pid });
    undoToast(back ? pname(pid, true) + ' back in net for ' + t.abbr : t.abbr + ' goalie pulled: net empty', function () { undoAdded(qid, back ? 'Goalie change taken back' : 'Goalie back in net'); });
  }

  // ---- shots
  function shot(tid, d) {
    var g = state.game, t = teamById(tid);
    if (g.status !== 'live' || !t) return;
    var p = g.period || 1;
    if (d < 0 && shotsFor(tid, p) <= 0) { toast('No ' + t.abbr + ' shots in the ' + periodName(p) + ' to take back', 'quiet'); return; }
    if (trackShooters && view !== 'shots') { openShooter(tid, d); return; }
    send('/shots', { team_id: tid, period: p, delta: d });
  }
  function openShooter(tid, d) {
    var t = teamById(tid), p = state.game.period || 1;
    var filter = function (x) { return !isG(x) && (d > 0 || ((pstat(x.id) || {}).shots || 0) > 0); };
    var sh = { kind: 'shot', tid: tid, showAll: false, typed: '', active: 'g' };
    sh.title = function () { return (d > 0 ? 'Shot' : 'Take back a shot') + ' · ' + t.abbr; };
    sh.candidates = function () { return gridPlayers(t, { showAll: sh.showAll, filter: filter }); };
    sh.pick = function (pid) {
      closeSheet();
      send('/shots', { team_id: tid, period: p, delta: d, player_id: pid });
      toast((d > 0 ? 'Shot · ' : 'Shot taken back · ') + pname(pid, true), 'quiet');
    };
    sh.body = function () {
      var marks = {};
      if (d < 0) state.pstats.forEach(function (r) { if (r.shots) marks[r.player_id] = String(r.shots); });
      return '<div class="sk-grid-h">' + (d > 0 ? 'Who shot?' : 'Whose shot was it?') + typedHtml(sh) + '</div>' +
        gridHtml(t, { showAll: sh.showAll, filter: filter, marks: marks, noAll: d < 0, empty: d > 0 ? 'Nobody is dressed.' : 'No player has a shot yet.' });
    };
    sh.foot = function () {
      return '<button type="button" class="sk-btn sm ghost" data-s="team">' + (d > 0 ? 'Not sure: count a team shot' : 'Take back a team shot') + '</button><span class="sp"></span>' +
        '<button type="button" class="sk-btn sm ghost" data-s="cancel">Cancel</button>';
    };
    sh.click = function (a, b) {
      if (a === 'pick') sh.pick(Number(b.getAttribute('data-p')));
      else if (a === 'team') { closeSheet(); send('/shots', { team_id: tid, period: p, delta: d }); }
    };
    openSheet(sh);
  }

  // ---- three stars
  function openStars(afterFinal) {
    var g = state.game;
    var sh = { kind: 'stars', tid: null, showAll: false, slots: { s1: g.star1_id || null, s2: g.star2_id || null, s3: g.star3_id || null } };
    var order = ['s1', 's2', 's3'];
    function nextEmpty(k) {
      var i = order.indexOf(k);
      for (var j = 1; j <= 3; j++) { var x = order[(i + j) % 3]; if (!sh.slots[x]) return x; }
      return null;
    }
    sh.active = nextEmpty('s3');
    sh.title = function () { return 'Three stars'; };
    sh.pick = function (pid) {
      var k = sh.active || nextEmpty('s3') || 's1';
      order.forEach(function (x) { if (x !== k && sh.slots[x] === pid) sh.slots[x] = null; });
      sh.slots[k] = pid;
      sh.active = nextEmpty(k);
    };
    sh.clearActive = function () { if (sh.active) sh.slots[sh.active] = null; };
    sh.body = function () {
      var s = sh.slots, marks = {};
      order.forEach(function (k, i) { if (s[k]) marks[s[k]] = String(i + 1); });
      var h = '<div class="sk-slots" style="--n:3">' + slotHtml(sh, 's1', '⭐ 1st star', s.s1) + slotHtml(sh, 's2', '⭐ 2nd star', s.s2) + slotHtml(sh, 's3', '⭐ 3rd star', s.s3) + '</div>';
      if (!sh.active) return h + '<p class="sk-hint">Tap a star to change it.</p>';
      return h + teams().map(function (t) {
        return '<div class="sk-grid-h"><img src="' + esc(t.logo) + '" alt="">' + esc(t.city + ' ' + t.name) + '</div>' + gridHtml(t, { goalies: 'first', marks: marks, showAll: sh.showAll });
      }).join('') + (sh.slots[sh.active] ? '<div class="sk-grid-x"><button type="button" class="sk-btn sm ghost" data-s="clear">No ' + ['1st', '2nd', '3rd'][order.indexOf(sh.active)] + ' star</button></div>' : '');
    };
    sh.foot = function () {
      return '<span class="sp"></span><button type="button" class="sk-btn sm ghost" data-s="' + (afterFinal ? 'skip' : 'cancel') + '">' + (afterFinal ? 'Skip' : 'Cancel') + '</button><button type="button" class="sk-btn sm blue" data-s="save">Save stars</button>';
    };
    // right after the final: the game sheet is next, when the league has officials to sign it
    function next() { if (afterFinal && ((state.crew || []).length || (state.officials || []).length)) openSignoff(); }
    sh.click = function (a, b) {
      if (a === 'slot') { var k = b.getAttribute('data-k'); sh.active = sh.active === k ? null : k; }
      else if (a === 'pick') sh.pick(Number(b.getAttribute('data-p')));
      else if (a === 'clear') { sh.slots[sh.active] = null; sh.active = null; }
      else if (a === 'skip') { closeSheet(); next(); }
    };
    sh.save = function () {
      closeSheet();
      send('/meta', { star1_id: sh.slots.s1 || null, star2_id: sh.slots.s2 || null, star3_id: sh.slots.s3 || null });
      toast('Three stars saved', 'ok');
      next();
    };
    openSheet(sh);
  }

  // ---- the game sheet: a coach of each team signs, then the referee, which makes the result official
  var SIG_W = 600, SIG_H = 200, SIG_MAX = 38000;
  function crewOf(role) { return (state.crew || []).filter(function (o) { return o.role === role; }); }
  function offName(o) { return o.name + (o.number ? ' #' + o.number : ''); }
  function crewText() {
    var r = crewOf('referee'), l = crewOf('linesman'), out = [];
    if (r.length) out.push((r.length > 1 ? 'Referees: ' : 'Referee: ') + r.map(offName).join(', '));
    if (l.length) out.push((l.length > 1 ? 'Linesmen: ' : 'Linesman: ') + l.map(offName).join(', '));
    return out.join(' · ');
  }
  function sideTeam(side) { return side === 'away' ? state.away : side === 'home' ? state.home : null; }
  function sideLabel(side) { var t = sideTeam(side); return t ? t.abbr + ' coach' : 'Referee'; }
  function stampText(ms) {
    var d = new Date(ms), now = new Date(), h = d.getHours();
    var day = d.toDateString() === now.toDateString() ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ', ';
    return day + (h % 12 || 12) + ':' + pad2(d.getMinutes()) + ' ' + (h >= 12 ? 'PM' : 'AM');
  }
  function sigSvg(path) { return '<svg class="sk-sig" viewBox="0 0 ' + SIG_W + ' ' + SIG_H + '" role="img" aria-label="Signature"><path d="' + esc(path) + '"/></svg>'; }
  // the people who can sign for a side: the team's staff, or the referees on the crew
  function signers(side) {
    var t = sideTeam(side);
    if (t) return (t.staff || []).map(function (s) { return { id: s.id, name: s.name, sub: s.role || '' }; });
    var list = crewOf('referee');
    if (!list.length) list = (state.crew || []).length ? state.crew : (state.officials || []).filter(function (o) { return o.role === 'referee'; });
    return list.map(function (o) { return { id: o.id, name: o.name, sub: o.number ? '#' + o.number : o.role === 'linesman' ? 'Linesman' : 'Referee' }; });
  }
  function resultLine() {
    var g = state.game, how = g.final_type === 'OT' ? ', in overtime' : g.final_type === 'SO' ? ', in a shootout' : '';
    return state.away.abbr + ' ' + g.away_score + ', ' + state.home.abbr + ' ' + g.home_score + ' (final' + how + ')';
  }
  function openSignoff() {
    var sh = { kind: 'signoff', tid: null, live: true };
    sh.title = function () { return 'Game sheet'; };
    sh.body = function () {
      var g = state.game, so = state.signoffs || {};
      var h = '<div class="sk-fin-score">' + esc(state.away.abbr) + ' ' + g.away_score + ' – ' + g.home_score + ' ' + esc(state.home.abbr) + '</div>';
      if (g.status !== 'final') return h + '<p class="sk-hint">The game sheet is signed once the game is final.</p>';
      h += '<ul class="sk-checks">' + finalChecks({ type: g.final_type, so: g.so_winner_team_id }).filter(function (c) { return !c.k; }).map(function (c) { return '<li><span>' + esc(c.text) + '</span></li>'; }).join('') +
        (crewText() ? '<li><span>' + esc(crewText()) + '</span></li>' : '') + '</ul>';
      if (g.official) h += '<div class="sk-ok">✔ The result is official' + (g.officialAt ? ' since ' + esc(stampText(g.officialAt)) : '') + '. Only the league office can change the game now.</div>';
      else if (state.signLock) h += '<div class="sk-err">' + esc(state.signLock) + '</div>';
      else h += '<p class="sk-hint">A coach of each team signs, then the referee. The referee\'s signature makes the result official: after that, only the league office can change the game.</p>';
      return h + '<div class="sk-signs">' + ['away', 'home', 'referee'].map(function (side) {
        var t = sideTeam(side), s = so[side], can = !g.official && !state.signLock;
        var who = t ? sideName(t) + ' · ' + t.city + ' ' + t.name : 'Referee';
        var btn = !can ? '' : s ? '<button type="button" class="sk-btn xs ghost danger" data-s="unsign" data-v="' + side + '" aria-label="Take off the ' + esc(sideLabel(side)) + '\'s signature">Take off</button>'
          : '<button type="button" class="sk-btn sm go" data-s="sign" data-v="' + side + '">' + (side === 'referee' ? 'Referee signs' : 'Sign') + '</button>';
        return '<div class="sk-sign' + (s ? ' done' : '') + '" style="--tc:' + (t ? color(t.color) : '#94a3b8') + '">' +
          (t ? '<img src="' + esc(t.logo) + '" alt="">' : '<span class="ref" aria-hidden="true">🦓</span>') +
          '<div class="who"><small>' + esc(who) + '</small><b>' + (s ? esc(s.name) + (s.title ? ' <i>' + esc(s.title) + '</i>' : '') : 'Not signed yet') + '</b>' +
          '<span>' + (s ? (s.pending ? 'Sending…' : 'Signed ' + esc(stampText(s.at))) : side === 'referee' ? 'Signs last' : '') + '</span></div>' +
          (s ? (s.signature ? sigSvg(s.signature) : '<span class="sk-sig typed">' + esc(s.name) + '</span>') : '') + btn + '</div>';
      }).join('') + '</div>';
    };
    sh.foot = function () { return '<span class="sp"></span><button type="button" class="sk-btn sm blue" data-s="cancel">Done</button>'; };
    sh.click = function (a, b) {
      var side = b.getAttribute('data-v');
      if (a === 'sign') { returnTo = sh; openSign(side); }
      else if (a === 'unsign' && window.confirm('Take off the ' + sideLabel(side) + '\'s signature?')) {
        send('/signoff/remove', { side: side });
        toast('Signature taken off', 'quiet');
      }
    };
    openSheet(sh);
  }

  // one signature: who is signing, and the signature drawn with a finger, a pen or the mouse
  function sigPath(strokes) {
    var out = '';
    strokes.forEach(function (s) {
      if (!s.length) return;
      out += 'M' + s[0][0] + ' ' + s[0][1];
      if (s.length === 1) out += 'L' + s[0][0] + ' ' + s[0][1];   // a dot
      for (var i = 1; i < s.length; i++) out += 'L' + s[i][0] + ' ' + s[i][1];
    });
    return out;
  }
  function inkLength(strokes) {
    var n = 0;
    strokes.forEach(function (s) { for (var i = 1; i < s.length; i++) n += Math.abs(s[i][0] - s[i - 1][0]) + Math.abs(s[i][1] - s[i - 1][1]); });
    return n;
  }
  function setupPad(sh) {
    var cv = sheetB.querySelector('canvas.sk-pad'), ctx = cv && cv.getContext ? cv.getContext('2d') : null;
    if (!ctx) return;
    cv.width = SIG_W * 2; cv.height = SIG_H * 2;
    ctx.scale(2, 2);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = 4; ctx.strokeStyle = '#0f172a';
    var line = function (a, b) { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0] + (a === b ? 0.1 : 0), b[1]); ctx.stroke(); };
    sh.strokes.forEach(function (s) { s.forEach(function (p, i) { line(i ? s[i - 1] : p, p); }); });
    var drawing = null;
    var at = function (e) {
      var r = cv.getBoundingClientRect();
      return [Math.max(0, Math.min(SIG_W, Math.round((e.clientX - r.left) / (r.width || 1) * SIG_W))), Math.max(0, Math.min(SIG_H, Math.round((e.clientY - r.top) / (r.height || 1) * SIG_H)))];
    };
    cv.addEventListener('pointerdown', function (e) {
      if (e.button > 0) return;
      e.preventDefault();
      try { cv.setPointerCapture(e.pointerId); } catch (x) { /* older browsers */ }
      if (sigPath(sh.strokes).length > SIG_MAX) return;
      var p = at(e);
      drawing = [p];
      sh.strokes.push(drawing);
      line(p, p);
    });
    cv.addEventListener('pointermove', function (e) {
      if (!drawing) return;
      e.preventDefault();
      var list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      (list.length ? list : [e]).forEach(function (ce) {
        var p = at(ce), last = drawing[drawing.length - 1];
        if (Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) < 2 || sh.chars > SIG_MAX) return;
        sh.chars = (sh.chars || 0) + 9;
        line(last, p);
        drawing.push(p);
      });
    });
    var end = function () { if (drawing) { drawing = null; sh.chars = sigPath(sh.strokes).length; } };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(function (k) { cv.addEventListener(k, end); });
  }
  function openSign(side) {
    var t = sideTeam(side), choices = signers(side);
    var sh = { kind: 'sign', tid: t ? t.id : null, side: side, strokes: [], chars: 0, useTyped: false, pickId: null, other: !choices.length, name: '', role: '' };
    if (choices.length === 1) sh.pickId = choices[0].id;
    sh.title = function () { return t ? 'Sign for ' + t.abbr : 'Referee signs'; };
    sh.note = t ? sideName(t) : '';
    function who() { return sh.pickId ? first(choices, function (c) { return c.id === sh.pickId; }) : null; }
    function name() { var w = who(); return w ? w.name : String(sh.name || '').trim(); }
    sh.body = function () {
      var h = '<div class="sk-sign-say">By signing, ' + (t ? 'I agree that this game sheet is correct' : 'I confirm this game sheet') + ': <b>' + esc(resultLine()) + '</b>.' +
        (t ? '' : ' My signature makes the result official.') + '</div>';
      if (choices.length) {
        h += '<div><div class="sk-lbl">' + (t ? 'Who is signing for ' + esc(t.abbr) : 'The referee') + '</div><div class="sk-chips sm" role="group" aria-label="Who is signing">' + choices.map(function (c) {
          var on = !sh.other && sh.pickId === c.id;
          return '<button type="button" class="sk-chip' + (on ? ' on' : '') + '" data-s="who" data-v="' + c.id + '" aria-pressed="' + on + '">' + esc(c.name) + (c.sub ? ' <small>' + esc(c.sub) + '</small>' : '') + '</button>';
        }).join('') + '<button type="button" class="sk-chip' + (sh.other ? ' on' : '') + '" data-s="who" data-v="other" aria-pressed="' + sh.other + '">Someone else…</button></div></div>';
      }
      if (sh.other) {
        h += '<div class="sk-form"><div class="sk-grid2"><label>' + (t ? 'Name' : 'The referee\'s name') + '<input data-f="name" value="' + esc(sh.name) + '" maxlength="80" autocomplete="off"></label>' +
          (t ? '<label>Title<input data-f="role" value="' + esc(sh.role) + '" maxlength="60" placeholder="e.g. Head coach" autocomplete="off"></label>' : '') + '</div></div>';
      }
      h += '<div><div class="sk-lbl">Signature <span>' + (sh.useTyped ? 'the typed name is the signature' : 'sign in the white box with a finger, a pen or the mouse') + '</span></div>' +
        '<div class="sk-pad-wrap">' + (sh.useTyped ? '<div class="sk-pad typed"><span id="sk-typed-sig">' + esc(name()) + '</span></div>' : '<canvas class="sk-pad" aria-label="Signature box"></canvas>') + '</div>' +
        '<div class="sk-pad-tools">' + (sh.useTyped ? '' : '<button type="button" class="sk-btn xs ghost" data-s="clear-sig">Clear</button>') +
        '<button type="button" class="sk-more" data-s="typed">' + (sh.useTyped ? 'Sign in the box instead' : 'Can\'t sign here? <span>Sign with the typed name</span>') + '</button></div></div>';
      return h;
    };
    sh.after = function () {
      if (!sh.useTyped) setupPad(sh);
      // once the signer is chosen, bring the signature box into view (on a phone it can be below a long list of names)
      if (sh.toPad) { sh.toPad = false; var w = sheetB.querySelector('.sk-pad-wrap'); if (w && w.scrollIntoView) w.scrollIntoView({ block: 'nearest' }); }
    };
    sh.foot = function () {
      return '<span class="sp"></span><button type="button" class="sk-btn sm ghost" data-s="cancel">Cancel</button><button type="button" class="sk-btn sm go" data-s="save">' + (t ? 'Sign' : 'Sign · make it official') + '</button>';
    };
    sh.click = function (a, b) {
      var v = b.getAttribute('data-v');
      if (a === 'who') {
        if (v === 'other') { sh.other = true; sh.pickId = null; sh.focus = 'input[data-f="name"]'; }
        else { sh.other = false; sh.pickId = Number(v); sh.toPad = true; }
      } else if (a === 'clear-sig') { sh.strokes = []; sh.chars = 0; }
      else if (a === 'typed') sh.useTyped = !sh.useTyped;
    };
    sh.input = function (e) {
      var f = e.target.getAttribute && e.target.getAttribute('data-f');
      if (!f) return;
      sh[f] = e.target.value;
      var ty = document.getElementById('sk-typed-sig');
      if (ty && f === 'name') ty.textContent = name();
    };
    sh.save = function () {
      var w = who(), nm = name();
      if (nm.length < 2) throw new Error(t ? 'Choose who is signing, or type their name.' : 'Choose the referee, or type their name.');
      if (!sh.useTyped && inkLength(sh.strokes) < 40) throw new Error('Sign in the white box, or sign with the typed name.');
      var body = { side: side, name: nm };
      if (t) { if (w) body.staff_id = w.id; else if (String(sh.role || '').trim()) body.title = String(sh.role).trim(); }
      else if (w) body.official_id = w.id;
      if (sh.useTyped) body.typed = 1; else body.signature = sigPath(sh.strokes);
      if (!t) {
        var so = state.signoffs || {}, missing = ['away', 'home'].filter(function (k) { return !so[k]; }).map(sideLabel);
        if (!window.confirm((missing.length ? 'Not signed yet: ' + missing.join(' and ') + '. ' : '') + 'Sign and make the result official? After this, only the league office can change the game.')) return;
      }
      closeSheet();
      send('/signoff', body, { at: Date.now() });
      toast(t ? 'Signed for ' + t.abbr : 'Signed. The result is official.', 'ok');
    };
    openSheet(sh);
  }

  // ---- incident report: from the referee or a linesman, for the league's discipline review
  var reportDraft = null;   // kept if the sheet is closed before sending
  function openReport() {
    var writers = (state.crew || []).length ? state.crew : (state.officials || []);
    var sh = reportDraft || { kind: 'report', tid: null, rkind: '', team: null, aboutType: 'team', aboutId: null, person: '', eventId: null, text: '', byId: null, byOther: !writers.length, byName: '', showAll: false };
    reportDraft = sh;
    sh.err = ''; sh.back = null; sh.typed = '';
    sh.title = function () { return 'Incident report'; };
    function aboutLabel() {
      if (sh.team === 0) return String(sh.person || '').trim();
      var t = teamById(sh.team);
      if (!t) return '';
      if (sh.aboutType === 'player') return pname(sh.aboutId);
      if (sh.aboutType === 'staff') { var s = first(t.staff || [], function (x) { return x.id === sh.aboutId; }); return s ? s.name : ''; }
      return t.city + ' ' + t.name;
    }
    // this game's penalties to the person (or the team) the report is about
    function penalties() {
      if (!sh.team) return [];
      return sortedEvents().filter(function (e) {
        if (e.type !== 'penalty' || e.pending || !/^\d+$/.test(String(e.id)) || e.team_id !== sh.team) return false;
        return sh.aboutType === 'player' ? e.player_id === sh.aboutId : sh.aboutType === 'staff' ? !e.player_id : true;
      });
    }
    sh.candidates = function () { return sh.team ? gridPlayers(teamById(sh.team), { showAll: sh.showAll }) : null; };
    sh.pick = function (pid) {
      if (sh.aboutType === 'player' && sh.aboutId === pid) { sh.aboutType = 'team'; sh.aboutId = null; } else { sh.aboutType = 'player'; sh.aboutId = pid; }
      sh.eventId = null;
    };
    sh.body = function () {
      var reps = state.reports || [], h = '<p class="sk-hint">For the referee or a linesman. The report goes straight to the league office for its discipline review. Teams don\'t see it.</p>';
      if (reps.length) h += '<ul class="sk-checks">' + reps.map(function (r) {
        return '<li class="info"><span>Sent: ' + esc(r.kind + (r.about ? ' · ' + r.about : '') + (r.reporter ? ' · from ' + r.reporter : '')) + (r.pending ? ' · sending…' : '') + '</span></li>';
      }).join('') + '</ul>';
      h += '<div><div class="sk-lbl">What happened</div><div class="sk-chips" role="group" aria-label="What happened">' + (state.reportKinds || []).map(function (k) {
        return '<button type="button" class="sk-chip' + (sh.rkind === k ? ' on' : '') + '" data-s="kind" data-v="' + esc(k) + '" aria-pressed="' + (sh.rkind === k) + '">' + esc(k) + '</button>';
      }).join('') + '</div></div>';
      h += '<div><div class="sk-lbl">Who it is about</div><div class="sk-chips" role="group" aria-label="Team">' + teams().map(function (t) {
        return '<button type="button" class="sk-chip team' + (sh.team === t.id ? ' on' : '') + '" style="--c:' + color(t.color) + '" data-s="team" data-v="' + t.id + '" aria-pressed="' + (sh.team === t.id) + '">' + esc(t.city + ' ' + t.name) + '</button>';
      }).join('') + '<button type="button" class="sk-chip' + (sh.team === 0 ? ' on' : '') + '" data-s="team" data-v="0" aria-pressed="' + (sh.team === 0) + '">Someone else</button></div></div>';
      if (sh.team === 0) {
        h += '<div class="sk-form"><label>Their name<input data-f="person" value="' + esc(sh.person) + '" maxlength="80" placeholder="e.g. A spectator" autocomplete="off"></label></div>';
      } else if (sh.team) {
        var t = teamById(sh.team), marks = {};
        if (sh.aboutType === 'player') marks[sh.aboutId] = '✓';
        h += '<div class="sk-chips sm" role="group" aria-label="The team or its staff"><button type="button" class="sk-chip' + (sh.aboutType === 'team' ? ' on' : '') + '" data-s="about" data-v="team" aria-pressed="' + (sh.aboutType === 'team') + '">The team or its bench</button>' +
          (t.staff || []).map(function (s) {
            var on = sh.aboutType === 'staff' && sh.aboutId === s.id;
            return '<button type="button" class="sk-chip' + (on ? ' on' : '') + '" data-s="about" data-v="' + s.id + '" aria-pressed="' + on + '">' + esc(s.name) + (s.role ? ' <small>' + esc(s.role) + '</small>' : '') + '</button>';
          }).join('') + '</div>' +
          '<div class="sk-lbl" style="margin:0">A player <span>tap the jersey number' + typedHtml(sh) + '</span></div>' + gridHtml(t, { showAll: sh.showAll, marks: marks, keep: sh.aboutType === 'player' ? [sh.aboutId] : [], goalies: 'first' });
        var pens = penalties();
        if (pens.length) {
          h += '<div><div class="sk-lbl">The penalty it is about <span>optional</span></div><div class="sk-chips sm" role="group" aria-label="Penalty">' + pens.map(function (e) {
            var on = sh.eventId === e.id;
            return '<button type="button" class="sk-chip' + (on ? ' on' : '') + '" data-s="pen" data-v="' + e.id + '" aria-pressed="' + on + '">' +
              esc(periodLabel(e.period) + ' ' + evTime(e.period, e.elapsed) + ' · ' + (e.player_id ? pname(e.player_id, true) : 'Bench') + ': ' + (e.infraction || 'Penalty') + ' (' + (Number(e.pim) || 0) + ' min)') + '</button>';
          }).join('') + '</div></div>';
        }
      }
      h += '<div class="sk-form"><label>What happened, in your words<textarea data-f="text" rows="6" maxlength="5000">' + esc(sh.text) + '</textarea></label></div>';
      h += '<div><div class="sk-lbl">Written by</div>' + (writers.length ? '<div class="sk-chips" role="group" aria-label="Written by">' + writers.map(function (o) {
        var on = !sh.byOther && sh.byId === o.id;
        return '<button type="button" class="sk-chip' + (on ? ' on' : '') + '" data-s="by" data-v="' + o.id + '" aria-pressed="' + on + '">' + esc(o.name) + ' <small>' + (o.role === 'linesman' ? 'Linesman' : 'Referee') + '</small></button>';
      }).join('') + '<button type="button" class="sk-chip' + (sh.byOther ? ' on' : '') + '" data-s="by" data-v="other" aria-pressed="' + sh.byOther + '">Someone else…</button></div>' : '') +
        (sh.byOther ? '<div class="sk-form"' + (writers.length ? ' style="margin-top:8px"' : '') + '><input data-f="byName" value="' + esc(sh.byName) + '" maxlength="80" placeholder="The official\'s name" aria-label="The official\'s name" autocomplete="off"></div>' : '') + '</div>';
      return h;
    };
    sh.foot = function () { return '<span class="sp"></span><button type="button" class="sk-btn sm ghost" data-s="cancel">Close</button><button type="button" class="sk-btn sm go" data-s="save">Send the report</button>'; };
    sh.click = function (a, b) {
      var v = b.getAttribute('data-v');
      if (a === 'kind') sh.rkind = sh.rkind === v ? '' : v;
      else if (a === 'team') { var n = Number(v); if (sh.team !== n) { sh.team = n; sh.aboutType = 'team'; sh.aboutId = null; sh.eventId = null; } if (!n) sh.focus = 'input[data-f="person"]'; }
      else if (a === 'about') { if (v === 'team') { sh.aboutType = 'team'; sh.aboutId = null; } else { sh.aboutType = 'staff'; sh.aboutId = Number(v); } sh.eventId = null; }
      else if (a === 'pick') sh.pick(Number(b.getAttribute('data-p')));
      else if (a === 'pen') { var id = Number(v); sh.eventId = sh.eventId === id ? null : id; }
      else if (a === 'by') { if (v === 'other') { sh.byOther = true; sh.byId = null; sh.focus = 'input[data-f="byName"]'; } else { sh.byOther = false; sh.byId = Number(v); } }
    };
    sh.input = function (e) { var f = e.target.getAttribute && e.target.getAttribute('data-f'); if (f) sh[f] = e.target.value; };
    sh.save = function () {
      var w = !sh.byOther && sh.byId ? first(writers, function (o) { return o.id === sh.byId; }) : null, by = w ? w.name : String(sh.byName || '').trim();
      if (!sh.rkind) throw new Error('Choose what happened.');
      if (sh.team === null) throw new Error('Choose who the report is about.');
      if (sh.team === 0 && String(sh.person || '').trim().length < 2) throw new Error('Type the name of the person it is about.');
      if (String(sh.text || '').trim().length < 10) throw new Error('Write what happened.');
      if (by.length < 2) throw new Error('Choose who is writing the report, or type their name.');
      var body = { kind: sh.rkind, body: String(sh.text).trim() };
      if (sh.team === 0) body.person_name = String(sh.person).trim();
      else if (sh.aboutType === 'player') body.player_id = sh.aboutId;
      else if (sh.aboutType === 'staff') body.staff_id = sh.aboutId;
      else body.team_id = sh.team;
      if (sh.eventId) body.event_id = sh.eventId;
      if (w) body.official_id = w.id; else body.reporter = by;
      reportDraft = null;
      closeSheet();
      send('/incident', body, { at: Date.now(), about: aboutLabel(), reporter: by });
      toast('Report sent to the league office', 'ok');
    };
    openSheet(sh);
  }

  // ---- set the clock, or go back into a period ended by mistake
  function openClock(mode) {
    var g = state.game, p = g.period || 1, len = periodLen(p);
    if (!runMode() && mode === 'set') return;
    var sh = { kind: 'clock', tid: null, mode: mode, active: 'time', fresh: true, digits: mode === 'resume' ? '' : secToDigits(Math.ceil(remainingNow())) };
    sh.title = function () { return mode === 'resume' ? 'Back into the ' + periodName(p) : 'Set the clock'; };
    sh.body = function () {
      return '<p class="sk-hint">' + (mode === 'resume' ? 'Type the time left in the ' + periodName(p) + '. The clock stays stopped until you start it.' : 'Type the time left in the ' + periodName(p) + ', as the arena clock shows it.') + '</p>' +
        '<div class="sk-time on"><div class="sk-time-row"><span class="sk-time-v' + (sh.digits ? '' : ' need') + '" aria-live="polite">' + (sh.digits ? esc(digitsText(sh.digits)) : 'Type the time') + '</span>' +
        '<span class="sk-hint">of ' + mmss(len) + '</span></div>' + keypad(false) + '</div>';
    };
    sh.foot = function () { return '<span class="sp"></span><button type="button" class="sk-btn sm ghost" data-s="cancel">Cancel</button><button type="button" class="sk-btn sm go" data-s="save">' + (mode === 'resume' ? 'Go back into it' : 'Set clock') + '</button>'; };
    sh.save = function () {
      if (!sh.digits) throw new Error('Type the time left on the clock.');
      var sec = digitsToSec(sh.digits);
      if (isNaN(sec)) throw new Error('The seconds can only go up to 59.');
      if (sec > len) throw new Error('The ' + periodName(p) + ' is only ' + mmss(len) + ' long.');
      closeSheet();
      clockAction(mode, sec);
    };
    openSheet(sh);
  }

  // ---- lineup: who dresses, their jersey numbers, and players added to the team
  function openLineup(tid) {
    var t = teamById(tid);
    // nums: jersey numbers changed here (player id -> number), saved with the lineup.
    // refs: players new to the system added from here, by the request that adds them (until they have an id).
    var sh = { kind: 'lineup', tid: tid, sel: dressedIds(t).slice(), nums: {}, numEdit: null, draft: '', refs: [] };
    function numOf(p) { return Object.prototype.hasOwnProperty.call(sh.nums, p.id) ? sh.nums[p.id] : String(p.number || ''); }
    function settle() {
      sh.refs = sh.refs.filter(function (r) {
        var pid = sentIds[r];
        if (pid) { if (sh.sel.indexOf(pid) < 0) sh.sel.push(pid); return false; }
        return queue.some(function (q) { return q.id === r; });   // gone with no id: it wasn't saved (a message said why)
      });
    }
    // the number being typed: kept when anything else in the sheet is tapped, or Enter
    function commitNum() {
      if (sh.numEdit == null) return;
      var pid = sh.numEdit, v = String(sh.draft || '').trim().replace(/^#\s*/, ''), p = player(pid);
      if (!/^\d{0,3}$/.test(v)) throw new Error('A jersey number is one to three digits.');
      sh.numEdit = null;
      if (!p) return;
      if (v === String(p.number || '')) delete sh.nums[pid]; else sh.nums[pid] = v;
    }
    sh.title = function () { return 'Lineup · ' + t.abbr; };
    sh.body = function () {
      t = teamById(tid);   // as it is now: a player added since the sheet opened is on it
      settle();
      var ps = t.roster.slice().sort(function (a, b) { return (isG(b) ? 1 : 0) - (isG(a) ? 1 : 0) || byNumber(a, b); }), nG = 0, nS = 0;
      var pend = queue.filter(function (q) { return q.path === '/players/add' && !q.body.player_id && Number(q.body.team_id) === t.id; });
      sh.sel.forEach(function (id) { var p = player(id); if (p) { if (isG(p)) nG++; else nS++; } });
      pend.forEach(function (q) { if (q.body.position === 'G') nG++; else nS++; });
      // two dressed players with one number
      var byNum = {}, clash = [];
      sh.sel.forEach(function (id) { var p = player(id), n = p ? numOf(p) : ''; if (n) (byNum[n] = byNum[n] || []).push(p.first + ' ' + p.last); });
      Object.keys(byNum).forEach(function (n) { if (byNum[n].length > 1) clash.push('#' + n + ' (' + byNum[n].join(', ') + ')'); });
      var h = '<div class="sk-lu-tools"><p class="sk-hint">Tap players to dress or scratch them.' + (t.canRoster ? ' Tap a number to change it.' : '') +
        ' Dressed: ' + plural(nS, 'skater') + ', ' + plural(nG, 'goalie') + '.</p>' +
        (t.canRoster ? '<button type="button" class="sk-btn xs ghost" data-s="add">＋ Add a player</button>' : '') + '</div>' +
        (clash.length ? '<p class="sk-warn" role="status">Dressed with the same number: ' + esc(clash.join('; ')) + '.</p>' : '') + suspHtml(t);
      return h + '<div class="sk-lus">' + ps.map(function (p) {
        var on = sh.sel.indexOf(p.id) >= 0, sub = [p.pos], n = numOf(p), ch = n !== String(p.number || ''), who = p.first + ' ' + p.last;
        if (ch) sub.push(p.number ? 'was #' + p.number : 'had no number');
        if (p.status === 'AP') sub.push('Affiliate' + (state.apLimit ? ': ' + (p.apGames || 0) + ' of ' + state.apLimit + ' games' : ''));
        else if (p.status && p.status !== 'active') sub.push(p.status);
        if (p.susp) sub.push('Suspended');
        var card = '<button type="button" class="sk-lu-p' + (on ? ' on' : '') + (p.susp ? ' susp' : '') + '" data-s="tog" data-p="' + p.id + '" aria-pressed="' + on + '">' +
          '<b' + (ch ? ' class="ch"' : '') + '>' + esc(n || '–') + '</b><span>' + esc(who) + desig(p) + '</span><small>' + esc(sub.join(' · ')) + '</small></button>';
        if (!t.canRoster) return card;
        return '<div class="sk-lu-c">' + card + (sh.numEdit === p.id
          ? '<input class="sk-lu-ni" data-n="' + p.id + '" value="' + esc(sh.draft) + '" inputmode="numeric" pattern="[0-9]*" maxlength="3" enterkeyhint="done" autocomplete="off" aria-label="Jersey number for ' + esc(who) + '">'
          : '<button type="button" class="sk-lu-n" data-s="num" data-p="' + p.id + '" aria-label="' + esc('Change the jersey number of ' + who + (n ? ' (#' + n + ')' : '')) + '"></button>') + '</div>';
      }).join('') + pend.map(function (q) {
        var b = q.body;
        return '<div class="sk-lu-p on pend"><b>' + esc(b.number || '–') + '</b><span>' + esc(b.first_name + ' ' + b.last_name) + '</span>' +
          '<small>' + esc((b.position || 'F') + ' · ' + (online ? 'Adding…' : 'Added when the connection is back')) + '</small></div>';
      }).join('') + '</div>';
    };
    sh.foot = function () {
      return '<button type="button" class="sk-btn sm ghost" data-s="reset">Active roster</button><span class="sp"></span><button type="button" class="sk-btn sm ghost" data-s="cancel">Cancel</button>' +
        '<button type="button" class="sk-btn sm blue" data-s="save">Save lineup</button>';
    };
    sh.click = function (a, b) {
      t = teamById(tid);
      if (a === 'num') {
        var np = Number(b.getAttribute('data-p')), pp = player(np);
        commitNum();
        sh.numEdit = np; sh.draft = pp ? numOf(pp) : ''; sh.focus = '.sk-lu-ni';
        return;
      }
      commitNum();
      if (a === 'reset') { sh.sel = defaultLineup(t); return; }
      if (a === 'add') {
        returnTo = sh;
        openAddPlayer(tid, {
          done: function (pid) { if (sh.sel.indexOf(pid) < 0) sh.sel.push(pid); },
          pending: function (qid) { sh.refs.push(qid); },
        });
        return;
      }
      if (a !== 'tog') return;
      var pid = Number(b.getAttribute('data-p')), i = sh.sel.indexOf(pid), p = player(pid);
      if (i >= 0) { sh.sel.splice(i, 1); return; }
      if (p.susp && !window.confirm(p.first + ' ' + p.last + ' is suspended for this game (' + p.susp.note + '). Dress them anyway?')) return;
      if (p.status === 'AP' && state.apLimit && (p.apGames || 0) >= state.apLimit &&
        !window.confirm(p.first + ' ' + p.last + ' has played ' + p.apGames + ' of ' + state.apLimit + ' affiliate games allowed. Dress them anyway?')) return;
      sh.sel.push(pid);
    };
    sh.input = function (e) {
      if (!e.target.hasAttribute || !e.target.hasAttribute('data-n')) return;
      var v = e.target.value.replace(/[^0-9]/g, '').slice(0, 3);
      if (v !== e.target.value) e.target.value = v;
      sh.draft = v;
    };
    sh.enter = function () { commitNum(); };
    sh.escape = function () { if (sh.numEdit == null) return false; sh.numEdit = null; return true; };   // Esc: put the number back
    sh.save = function () {
      t = teamById(tid);
      commitNum();
      settle();
      var nums = {}, anyNum = false;
      Object.keys(sh.nums).forEach(function (k) { var p = player(k); if (p && String(p.number || '') !== sh.nums[k]) { nums[k] = sh.nums[k]; anyNum = true; } });
      var body = { team_id: tid, player_ids: sh.sel.slice() };
      if (sh.refs.length) body.added = sh.refs.slice();
      closeSheet();
      if (anyNum) send('/numbers', { team_id: tid, numbers: nums });
      send('/lineup', body);
      toast(t.abbr + ' lineup' + (anyNum ? ' and numbers' : '') + ' saved', 'ok');
    };
    openSheet(sh);
  }

  // ---- add a player to a team: someone already in the system, or someone new to the league
  function foldName(s) {
    s = String(s || '').toLowerCase();
    return (s.normalize ? s.normalize('NFD').replace(/[̀-ͯ]/g, '') : s).replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function cleanName(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
  // Opened from a sheet: o.done(id) when someone is chosen (already in the system: the opener can
  // use them at once); o.pending(request id) for someone new, who has an id once the server has them.
  function openAddPlayer(tid, o) {
    o = o || {};
    var t = teamById(tid);
    var sh = { kind: 'addp', tid: tid, q: '', found: null, looking: false, failed: '', seq: 0, timer: null, chosen: null, isNew: false,
      first: '', last: '', pos: 'F', num: '', status: 'active', same: [], other: false, focus: 'input[data-f="q"]' };
    var STATUS = { AP: 'affiliate (AP)', injured: 'injured', suspended: 'suspended' };
    function facts(x) { return [x.pos, x.born ? 'born ' + x.born : '', x.hometown || ''].filter(Boolean).join(' · '); }
    function where(x) {
      if (x.blocked) return x.blocked;
      if (x.here) return 'On the ' + t.abbr + ' roster' + (x.number ? ' as #' + x.number : '') + (STATUS[x.status] ? ', ' + STATUS[x.status] : '');
      if (x.team) return 'With ' + x.team + ' this season';
      if (x.lastWith) return 'Last with ' + x.lastWith;
      return 'Not on a roster yet';
    }
    function rowHtml(x, i, act) {
      var off = !!x.blocked;
      return '<button type="button" class="sk-ap-r' + (off ? ' off' : '') + '" data-s="' + act + '" data-i="' + i + '"' + (off ? ' disabled' : '') + '>' +
        '<b>' + esc(x.first + ' ' + x.last) + (x.susp ? ' <span class="sk-desig susp">SUSP</span>' : '') + '</b><small>' + esc(facts(x)) + '</small>' +
        '<small class="w">' + esc(where(x)) + '</small>' + (off ? '' : '<i>' + (x.here ? 'Dress' : 'Choose') + '</i>') + '</button>';
    }
    function listHtml() {
      var q = cleanName(sh.q), h = '';
      if (q.length < 2) h += '<p class="sk-hint">Type two letters or more of their first or last name.</p>';
      else if (sh.failed) h += '<p class="sk-hint">' + esc(sh.failed) + '</p>';
      else if (!sh.found) h += '<p class="sk-hint">Looking…</p>';
      else if (!sh.found.length) h += '<p class="sk-hint">Nobody by that name in the system.</p>';
      if (q.length >= 2 && sh.found && sh.found.length) h += '<div class="sk-ap-list">' + sh.found.map(function (x, i) { return rowHtml(x, i, 'res'); }).join('') + '</div>';
      return h + '<button type="button" class="sk-ap-new" data-s="new">＋ ' + (q.length >= 2 ? 'Someone new to the league: add “' + esc(q) + '”' : 'Someone new to the league') + '</button>';
    }
    function paint() { var l = document.getElementById('sk-ap-list'); if (l && cur === sh) l.innerHTML = listHtml(); }
    function search() {
      clearTimeout(sh.timer);
      var q = cleanName(sh.q), my = ++sh.seq;
      sh.found = null; sh.failed = '';
      paint();
      if (q.length < 2) return;
      sh.timer = setTimeout(function () {
        fetch(API + '/players?team=' + tid + '&q=' + encodeURIComponent(q), { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
          .then(parse).then(function (res) {
            if (my !== sh.seq) return;
            if (res.ok) sh.found = res.j.players || []; else sh.failed = (res.j && res.j.error) || 'The search didn\'t work. Try again.';
            paint();
          }).catch(function (e) {
            if (my !== sh.seq) return;
            sh.failed = e && e.auth ? 'You are signed out: sign in again to search the league\'s players.' : 'No connection: the league\'s players can\'t be searched right now. You can still add someone new.';
            paint();
          });
      }, 250);
    }
    function sameAs(first, last) {
      var f = foldName(first), l = foldName(last);
      return (sh.found || []).filter(function (x) { return foldName(x.first) === f && foldName(x.last) === l; });
    }
    function chip(k, v, label, on) { return '<button type="button" class="sk-chip' + (on ? ' on' : '') + '" data-s="' + k + '" data-v="' + v + '" aria-pressed="' + on + '">' + label + '</button>'; }
    function numStatusHtml() {
      return '<div class="sk-form"><label>Jersey number<input data-f="num" value="' + esc(sh.num) + '" inputmode="numeric" pattern="[0-9]*" maxlength="3" autocomplete="off" enterkeyhint="done" placeholder="None yet"></label></div>' +
        '<div><div class="sk-lbl">On the ' + esc(t.abbr) + ' roster as</div><div class="sk-chips" role="group" aria-label="On the roster as">' +
        chip('st', 'active', 'Active player', sh.status === 'active') + chip('st', 'AP', 'Affiliate (AP)', sh.status === 'AP') + '</div>' +
        '<p class="sk-hint sk-ap-why">' + (sh.status === 'AP'
          ? 'Called up for a game at a time: not dressed by default in the next games' + (state.apLimit ? ', and each game counts toward the ' + state.apLimit + ' allowed' : '') + '.'
          : 'They join the team: dressed by default in the next games, like the rest of the roster.') + '</p></div>';
    }
    sh.title = function () { return 'Add a player · ' + t.abbr; };
    sh.body = function () {
      if (sh.chosen) {
        var x = sh.chosen;
        return '<div class="sk-ap-who"><div><b>' + esc(x.first + ' ' + x.last) + '</b><small>' + esc(facts(x)) + '</small><small>' + esc(where(x)) + '</small></div>' +
          '<button type="button" class="sk-btn xs ghost" data-s="back">Change</button></div>' + numStatusHtml();
      }
      if (sh.isNew) {
        return (sh.same.length ? '<div class="sk-warn"><p>Already in the system with that name. Is it them?</p><div class="sk-ap-list">' +
            sh.same.map(function (x, i) { return rowHtml(x, i, 'same'); }).join('') + '</div>' +
            '<button type="button" class="sk-check' + (sh.other ? ' on' : '') + '" data-s="other" role="switch" aria-checked="' + sh.other + '"><span class="box"></span>No: someone else with the same name</button></div>' : '') +
          '<div class="sk-form sk-ap-names"><label>First name<input data-f="first" value="' + esc(sh.first) + '" maxlength="60" autocomplete="off" autocapitalize="words" spellcheck="false"></label>' +
          '<label>Last name<input data-f="last" value="' + esc(sh.last) + '" maxlength="60" autocomplete="off" autocapitalize="words" spellcheck="false"></label></div>' +
          '<div><div class="sk-lbl">Position</div><div class="sk-chips" role="group" aria-label="Position">' +
          [['F', 'Forward'], ['C', 'C'], ['LW', 'LW'], ['RW', 'RW'], ['D', 'Defence'], ['G', 'Goalie']].map(function (k) { return chip('pos', k[0], k[1], sh.pos === k[0]); }).join('') + '</div></div>' +
          numStatusHtml();
      }
      return '<div class="sk-form"><label>Already in the system?<input type="search" data-f="q" value="' + esc(sh.q) + '" placeholder="Type their name" autocomplete="off" autocapitalize="words" spellcheck="false" enterkeyhint="search"></label></div>' +
        '<div id="sk-ap-list" aria-live="polite">' + listHtml() + '</div>';
    };
    sh.foot = function () {
      var detail = sh.chosen || sh.isNew;
      return (detail ? '<button type="button" class="sk-btn sm ghost" data-s="back">Back</button>' : '') + '<span class="sp"></span>' +
        '<button type="button" class="sk-btn sm ghost" data-s="cancel">Cancel</button>' +
        (detail ? '<button type="button" class="sk-btn sm go" data-s="save">Add and dress</button>' : '');
    };
    function choose(x) {
      if (!x || x.blocked) return;
      if (x.here) {   // already on the roster: just dressed
        if (o.done) o.done(x.id);
        closeSheet();
        return;
      }
      if (x.susp && !window.confirm(x.first + ' ' + x.last + ' is suspended for this game. Add them anyway?')) return;
      sh.chosen = x; sh.isNew = false; sh.num = x.number || ''; sh.status = 'active'; sh.focus = 'input[data-f="num"]';
    }
    sh.click = function (a, b) {
      var i = Number(b.getAttribute('data-i'));
      if (a === 'res') choose((sh.found || [])[i]);
      else if (a === 'same') choose(sh.same[i]);
      else if (a === 'new') {
        // "Jordan Smith" fills both names; one word is taken as the last name
        var w = cleanName(sh.q).split(' ');
        sh.isNew = true; sh.chosen = null; sh.same = []; sh.other = false;
        sh.first = w.length > 1 ? w[0] : ''; sh.last = w.length > 1 ? w.slice(1).join(' ') : w[0] || '';
        sh.focus = sh.first ? 'input[data-f="num"]' : 'input[data-f="first"]';
      }
      else if (a === 'back') { sh.chosen = null; sh.isNew = false; sh.same = []; sh.focus = 'input[data-f="q"]'; }
      else if (a === 'st' || a === 'pos') sh[a === 'st' ? 'status' : 'pos'] = b.getAttribute('data-v');
      else if (a === 'other') sh.other = !sh.other;
    };
    sh.input = function (e) {
      var f = e.target.getAttribute && e.target.getAttribute('data-f');
      if (!f) return;
      if (f === 'num') { var v = e.target.value.replace(/[^0-9]/g, '').slice(0, 3); if (v !== e.target.value) e.target.value = v; }
      sh[f] = e.target.value;
      if (f === 'q') search();
    };
    sh.enter = function (el) {
      if (el.getAttribute('data-f') === 'q') { sh.focus = null; try { el.blur(); } catch (e) { /* fine */ } return; }
      sh.save();
    };
    sh.save = function () {
      var num = String(sh.num || '').trim().replace(/^#\s*/, ''), qid;
      if (!/^\d{0,3}$/.test(num)) throw new Error('A jersey number is one to three digits.');
      if (sh.chosen) {
        var x = sh.chosen;
        send('/players/add', { team_id: tid, player_id: x.id, number: num, status: sh.status },
          { player: { first: x.first, last: x.last, pos: x.pos, number: num || x.number || '' } });
        if (o.done) o.done(x.id);
        closeSheet();
        toast(x.first + ' ' + x.last + ' added to ' + t.abbr + ' and dressed', 'ok');
        return;
      }
      if (!sh.isNew) return;
      var fn = cleanName(sh.first), ln = cleanName(sh.last);
      if (!fn || !ln) throw new Error('Type their first and last name.');
      var same = sameAs(fn, ln);
      if (same.length && !sh.other) { sh.same = same; throw new Error(fn + ' ' + ln + ' is already in the system: tap them to add them, or choose "someone else".'); }
      qid = send('/players/add', { team_id: tid, first_name: fn, last_name: ln, position: sh.pos, number: num, status: sh.status, new_person: sh.other ? 1 : 0 });
      if (o.pending) o.pending(qid);
      closeSheet();
      toast(fn + ' ' + ln + ' added to ' + t.abbr + (online ? ' and dressed' : '. They show once the connection is back'), 'ok');
    };
    openSheet(sh);
  }
  // "Add a player" from a sheet that picks players (a goal, a penalty): the one added is picked
  function addFrom(sh) {
    returnTo = sh;
    openAddPlayer(sh.tid, {
      done: function (pid) { try { sh.pick(pid); } catch (e) { sh.err = e.message || String(e); } },
      pending: function (qid) { sh.awaitRef = qid; },
    });
  }

  // ---- end of the game: check the game sheet, then make it final
  function goalsByPeriod() {
    var maxP = Math.max(3, state.game.period || 1), out = [];
    state.events.forEach(function (e) { if (e.type === 'goal' && e.period > maxP) maxP = e.period; });
    for (var p = 1; p <= maxP; p++) {
      var a = 0, h = 0;
      state.events.forEach(function (e) { if (e.type === 'goal' && e.period === p) { if (e.team_id === state.home.id) h++; else a++; } });
      out.push(periodLabel(p) + ' ' + a + '–' + h);
    }
    return out.join(' · ');
  }
  function finalChecks(sh) {
    var g = state.game, out = [], tied = g.home_score === g.away_score, p = g.period || 1;
    if (sh.type !== 'SO' && tied) out.push({ k: 'bad', text: 'The score is tied. Choose Shootout and its winner, or keep playing.' });
    if (sh.type === 'SO' && !tied) out.push({ k: 'bad', text: 'A shootout only decides a tied game, and this one is ' + g.away_score + '–' + g.home_score + '.' });
    if (sh.type === 'SO' && !sh.so) out.push({ k: 'warn', text: 'Pick the team that won the shootout.' });
    if (sh.type === 'REG' && p >= 4) out.push({ k: 'warn', text: 'Overtime was played. Did it end in overtime?' });
    if (sh.type === 'OT' && p < 4) out.push({ k: 'warn', text: 'No overtime period was started.' });
    if (p < 3) out.push({ k: 'warn', text: 'Only ' + plural(p, 'period') + ' played.' });
    var miss = goalsWithoutScorer();
    if (miss.length) out.push({ k: 'warn', text: plural(miss.length, 'goal') + ' without a scorer.', btn: '<button type="button" class="sk-btn xs ghost" data-s="fix" data-v="' + esc(miss[0].id) + '">Fix</button>' });
    teams().forEach(function (t) {
      var gid = currentGoalie(t.id);
      if (gid === undefined) out.push({ k: 'warn', text: 'No goalie recorded for ' + t.abbr + '.', btn: '<button type="button" class="sk-btn xs ghost" data-s="set-goalie" data-v="' + t.id + '">Set goalie</button>' });
      else if (gid === null) out.push({ k: 'info', text: t.abbr + ' finished with an empty net.' });
      if (!shotsFor(t.id)) out.push({ k: 'warn', text: 'No shots recorded for ' + t.abbr + '.' });
    });
    out.push({ k: '', text: 'Goals by period: ' + goalsByPeriod() });
    out.push({ k: '', text: 'Shots: ' + teams().map(function (t) { return t.abbr + ' ' + shotsFor(t.id); }).join(' · ') });
    out.push({ k: '', text: 'Penalties: ' + teams().map(function (t) {
      var ps = state.events.filter(function (e) { return e.type === 'penalty' && e.team_id === t.id; }), pim = 0;
      ps.forEach(function (e) { pim += Number(e.pim) || 0; });
      return t.abbr + ' ' + ps.length + ' (' + pim + ' min)';
    }).join(' · ') });
    return out;
  }
  function openFinal() {
    var g = state.game;
    if (g.status !== 'live') return;
    if (runMode() && g.clockRunning) clockAction('stop');
    var sh = { kind: 'final', tid: null, live: true, so: null };
    sh.type = g.home_score === g.away_score ? 'SO' : (g.period || 1) >= 4 ? 'OT' : 'REG';
    sh.title = function () { return 'End game'; };
    sh.body = function () {
      var gg = state.game;
      var h = '<div class="sk-fin-score">' + esc(state.away.abbr) + ' ' + gg.away_score + ' – ' + gg.home_score + ' ' + esc(state.home.abbr) + '</div>' +
        '<div><div class="sk-lbl">Decided in</div><div class="sk-chips" role="group" aria-label="Decided in">' + [['REG', 'Regulation'], ['OT', 'Overtime'], ['SO', 'Shootout']].map(function (x) {
          return '<button type="button" class="sk-chip' + (sh.type === x[0] ? ' on' : '') + '" data-s="type" data-v="' + x[0] + '" aria-pressed="' + (sh.type === x[0]) + '">' + x[1] + '</button>';
        }).join('') + '</div></div>';
      if (sh.type === 'SO') h += '<div><div class="sk-lbl">Shootout winner <span>gets one more goal on the final score</span></div><div class="sk-chips" role="group" aria-label="Shootout winner">' + teams().map(function (t) {
        return '<button type="button" class="sk-chip team' + (sh.so === t.id ? ' on' : '') + '" style="--c:' + color(t.color) + '" data-s="so" data-v="' + t.id + '" aria-pressed="' + (sh.so === t.id) + '">' + esc(t.city + ' ' + t.name) + '</button>';
      }).join('') + '</div></div>';
      return h + '<ul class="sk-checks">' + finalChecks(sh).map(function (c) { return '<li' + (c.k ? ' class="' + c.k + '"' : '') + '><span>' + esc(c.text) + '</span>' + (c.btn || '') + '</li>'; }).join('') + '</ul>';
    };
    sh.foot = function () { return '<span class="sp"></span><button type="button" class="sk-btn sm ghost" data-s="cancel">Cancel</button><button type="button" class="sk-btn sm go" data-s="save">🏁 Make it final</button>'; };
    sh.click = function (a, b) {
      var v = b.getAttribute('data-v');
      if (a === 'type') sh.type = v;
      else if (a === 'so') sh.so = Number(v);
      else if (a === 'fix') { var e = eventById(v); if (e) { returnTo = sh; openEvent(e.id); } }
      else if (a === 'set-goalie') { returnTo = sh; openGoalie(Number(v), {}); }
    };
    sh.save = function () {
      var bad = first(finalChecks(sh), function (c) { return c.k === 'bad'; });
      if (bad) throw new Error(bad.text);
      if (sh.type === 'SO' && !sh.so) throw new Error('Pick the team that won the shootout.');
      closeSheet();
      send('/final', { final_type: sh.type, so_winner_team_id: sh.type === 'SO' ? sh.so : null });
      toast('Final: ' + state.away.abbr + ' ' + state.game.away_score + ', ' + state.home.abbr + ' ' + state.game.home_score, 'ok');
      openStars(true);
    };
    openSheet(sh);
  }

  // ---- help
  function openHelp() {
    var sh = { kind: 'help', tid: null };
    sh.title = function () { return 'How to score a game'; };
    sh.body = function () {
      return '<ol class="sk-help">' +
        '<li><b>Before the game:</b> check both lineups and the starting goalies, choose who keeps time, then tap <b>Start game</b> at the opening face-off.</li>' +
        '<li><b>Lineups:</b> tap <b>Edit lineup</b> to dress or scratch players, or tap a jersey number to change it. Someone missing? <b>＋ Add a player</b> finds them in the system, or adds someone new to the league. They join the team\'s roster.</li>' +
        '<li><b>Clock:</b> start and stop it with the big button (or the space bar). Tap the clock to correct it. At 0:00 the period ends by itself. Using the arena clock instead? Type each time from the scoreboard.</li>' +
        '<li><b>Goals and penalties:</b> tap the team\'s button, then the jersey numbers. The clock stops and the time fills in for you. Unsure who scored? Tap <b>Scorer not reported yet</b> and fill it in later.</li>' +
        '<li><b>Shots:</b> tap <b>＋ Shot</b> for the team. A second scorekeeper can count shots on another device with <b>Shots only</b>.</li>' +
        '<li><b>Mistakes:</b> every goal, penalty and goalie change shows <b>Undo</b> for a few seconds. After that, tap it in the game log to change or delete it.</li>' +
        '<li><b>No Wi-Fi?</b> Keep scoring. Changes are kept on this device and sent when the connection is back; the top right shows how many are waiting. Don\'t clear the browser until they are sent.</li>' +
        '<li><b>End of the game:</b> tap <b>End game</b>, check the summary, tap <b>Make it final</b>, then pick the three stars.</li>' +
        '<li><b>Game sheet:</b> a coach of each team signs on the screen, then the referee. The referee\'s signature makes the result official, and after that only the league office can change the game. ' +
        'The referee or a linesman can send the league an <b>Incident report</b> from the same screen.</li></ol>' +
        '<h3 class="sk-help-h">Keyboard</h3>' + keysList();
    };
    sh.foot = function () { return '<span class="sp"></span><button type="button" class="sk-btn sm blue" data-s="cancel">Got it</button>'; };
    sh.save = function () { closeSheet(); };
    openSheet(sh);
  }

  function openEvent(id) {
    var e = eventById(id);
    if (!e) return;
    if (e.pending) { toast('Still sending this one. Try again in a moment.', 'quiet'); return; }
    if (e.type === 'goal') openGoal(e.team_id, e);
    else if (e.type === 'penalty') openPenalty(e.team_id, e);
    else openGoalie(e.team_id, { ev: e });
  }

  // ------------------------------------------------------------------ events: the main screen
  // the actions that change the game's result: refused at once when the server says this user can't
  var SCORING = { start: 1, clock: 1, 'set-clock': 1, resume: 1, 'end-period': 1, 'next-period': 1, 'prev-period': 1, 'end-game': 1, goal: 1, shot: 1, unshot: 1,
    penalty: 1, goalie: 1, pull: 1, 'back-in': 1, 'fix-scorers': 1, edit: 1, lineup: 1, starter: 1, reopen: 1, 'toi-apply': 1 };
  function onAct(e) {
    var b = e.target.closest ? e.target.closest('[data-act],[data-tab]') : null;
    if (!b || !state || b.disabled) return;
    if (b.hasAttribute('data-tab')) { tab = b.getAttribute('data-tab'); setPref('tab', tab); renderPanel(); return; }
    var a = b.getAttribute('data-act'), tid = Number(b.getAttribute('data-t')) || null, v = b.getAttribute('data-v'), g = state.game;
    // a tapped button gives the keyboard back to the page, so the space bar keeps working the clock
    if (e.detail && b.blur && b.tagName !== 'A') b.blur();
    if (state.lock && SCORING[a]) { toast(state.lock, 'err'); return; }   // e.g. the referee signed the game sheet
    switch (a) {
      case 'signoff': openSignoff(); break;
      case 'report': openReport(); break;
      case 'start':
        if (window.confirm('Start the game now? The clock is set for the ' + periodName(1) + '.')) {
          send('/start', { clock_mode: preClock }, { at: Date.now() });
          toast('Game on! Good luck.', 'ok');
        }
        break;
      case 'pre-clock': preClock = v === 'arena' ? 'arena' : 'run'; setPref('clockmode', preClock); renderMain(); break;
      case 'lineup': openLineup(tid); break;
      case 'starter': openGoalie(tid, { mode: 'starter' }); break;
      case 'clock': clockAction(g.clockRunning ? 'stop' : 'start'); break;
      case 'set-clock': if (g.status === 'live' && !g.intermission) openClock('set'); break;
      case 'resume': openClock('resume'); break;
      case 'end-period':
        if (runMode() && remainingNow() > 0 && !window.confirm('End the ' + periodName(g.period) + ' with ' + mmss(Math.ceil(remainingNow())) + ' left on the clock?')) break;
        clockAction('end-period');
        break;
      case 'next-period': clockAction('next-period'); break;
      case 'prev-period':
        if (window.confirm('Go back to the ' + periodName((g.period || 2) - 1) + '?')) clockAction('prev-period');
        break;
      case 'end-game': openFinal(); break;
      case 'goal': openGoal(tid); break;
      case 'shot': shot(tid, 1); break;
      case 'unshot': shot(tid, -1); break;
      case 'penalty': openPenalty(tid); break;
      case 'goalie': openGoalie(tid, {}); break;
      case 'pull': pullGoalie(tid, false); break;
      case 'back-in': pullGoalie(tid, true); break;
      case 'fix-scorers': { var m = goalsWithoutScorer()[0]; if (m) openEvent(m.id); break; }
      case 'edit': openEvent(b.getAttribute('data-id')); break;
      case 'stars': openStars(false); break;
      case 'reopen':
        if (window.confirm('Reopen this game? It goes back to live until you make it final again.' +
          (g.official || Object.keys(state.signoffs || {}).length ? ' The signatures come off the game sheet, and it is signed again after the game.' : ''))) send('/reopen', {});
        break;
      case 'toggle-view':
        view = view === 'shots' ? 'full' : 'shots';
        setPref('view-' + GAME, view);
        render();
        window.scrollTo(0, 0);
        break;
      case 'fullscreen': toggleFs(); break;
      case 'help': openHelp(); break;
      case 'timemode': timeMode = v === 'elapsed' ? 'elapsed' : 'remaining'; setPref('timemode', timeMode); render(); break;
      case 'pref':
        if (b.getAttribute('data-k') === 'autostop') { autoStop = !autoStop; setPref('autostop', autoStop ? '1' : '0'); }
        else { trackShooters = !trackShooters; setPref('shooters', trackShooters ? '1' : '0'); }
        renderPanel();
        break;
      case 'clockmode':
        if (v === g.clockMode) break;
        if (!window.confirm(v === 'arena' ? 'Switch to the arena clock? You will type each time from the scoreboard, and the website stops showing the clock.' :
          'Run the clock on this screen? Set it to the arena clock\'s time, then start it.')) break;
        send('/meta', { clock_mode: v }, { at: Date.now() });
        break;
      case 'toi-apply': applyToi(tid); break;
    }
  }
  function onChange(e) {
    var t = e.target, k;
    if (!state || !t.getAttribute) return;
    if ((k = t.getAttribute('data-meta'))) {
      var body = {};
      body[k] = k === 'attendance' ? (t.value === '' ? null : Math.max(0, Math.round(Number(t.value) || 0))) : t.value;
      send('/meta', body);
      toast('Saved', 'quiet');
    } else if (state.lock && (t.hasAttribute('data-shots') || t.hasAttribute('data-pstat'))) {
      toast(state.lock, 'err');
      renderPanel();   // put the number back
    } else if ((k = t.getAttribute('data-shots'))) {
      var parts = k.split(':');
      send('/shots', { team_id: Number(parts[0]), period: Number(parts[1]), shots: Math.max(0, Math.min(200, Math.round(Number(t.value) || 0))) });
    } else if ((k = t.getAttribute('data-pstat'))) {
      var b = { player_id: Number(t.getAttribute('data-pid')) };
      if (k === 'shots') b.shots = t.value === '' ? '' : Math.max(0, Math.round(Number(t.value) || 0));
      else {
        var sec = t.value.trim() === '' ? '' : parseTime(t.value);
        if (sec == null) { toast('Type time on ice like 18:32', 'err'); return; }
        b.toi = sec;
      }
      send('/pstats', b);
    }
  }
  function applyToi(tid) {
    var t = teamById(tid), ta = document.querySelector('[data-toi="' + tid + '"]');
    if (!t || !ta) return;
    var n = 0, bad = [];
    ta.value.split(/\n+/).forEach(function (line) {
      line = line.trim();
      if (!line) return;
      var m = line.match(/^#?(\d{1,3})\D+?(\d{1,2}[:.]\d{2}|\d{3,4})\s*$/);
      var p = m && first(t.roster, function (r) { return String(r.number) === m[1]; });
      var sec = m && parseTime(m[2]);
      if (!p || sec == null) { bad.push(line); return; }
      send('/pstats', { player_id: p.id, toi: sec });
      n++;
    });
    toast('Time on ice saved for ' + plural(n, 'player') + (bad.length ? '. Not understood: ' + bad.slice(0, 3).join(' | ') : ''), bad.length ? 'err' : 'ok');
  }

  function mainKey(e) {
    if (!state) return;
    var tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
      if (lastUndo) { e.preventDefault(); var u = lastUndo; clearToast(); u(); }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '?') { e.preventDefault(); openHelp(); return; }
    var g = state.game;
    if (g.status !== 'live') return;
    if (e.key === ' ' || e.code === 'Space') {
      if (tag === 'button' || tag === 'a' || !runMode() || g.intermission) return;
      e.preventDefault();
      clockAction(g.clockRunning ? 'stop' : 'start');
      return;
    }
    var k = String(e.key || '').toLowerCase();
    if (k === 'v' || k === 'h') {
      e.preventDefault();
      var t = k === 'v' ? state.away : state.home;
      if (e.shiftKey) openGoal(t.id); else shot(t.id, 1);
    }
  }
  function sheetKey(e) {
    var sh = cur, tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (e.key === 'Enter' && tag === 'input' && sh.enter) {
        e.preventDefault();
        sh.err = '';
        try { sh.enter(e.target); } catch (err) { sh.err = err.message || String(err); }
        if (cur === sh) renderSheet();
      }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter' && tag === 'button') return;   // the focused button does its job
    var handled = true;
    sh.err = '';
    try {
      if (e.key === 'Enter') { if (sh.save) sh.save(); }
      else if (/^[0-9]$/.test(e.key)) { if (sh.active === 'time') timeKey(sh, e.key); else typeDigit(sh, e.key); }
      else if (e.key === 'Backspace') {
        if (sh.typed) sh.typed = sh.typed.slice(0, -1);
        else if (sh.active === 'time') timeKey(sh, 'back');
        else if (sh.clearActive) sh.clearActive();
        else handled = false;
      } else handled = false;
    } catch (err) { sh.err = err.message || String(err); }
    if (handled) { e.preventDefault(); if (cur === sh) renderSheet(); }
  }

  // ------------------------------------------------------------------ connection, live stream, screen
  function updateConn() {
    var c = document.getElementById('conn'), t = document.getElementById('conn-t');
    if (!c || !t) return;
    var n = queue.length, cls = '', txt;
    if (signedOut) { cls = 'off'; txt = 'Signed out' + (n ? ' · ' + n + ' waiting' : ''); }
    else if (!online) { cls = 'off'; txt = 'Offline' + (n ? ' · ' + n + ' saved here' : ''); }
    else if (n) { cls = 'sync'; txt = 'Sending ' + n + '…'; }
    else if (!streamUp) { cls = 'sync'; txt = 'Reconnecting…'; }
    else txt = 'Live · synced';
    c.className = 'sk-conn' + (cls ? ' ' + cls : '');
    t.textContent = txt;
  }
  function connectStream() {
    if (!window.EventSource) { streamUp = true; return; }
    var es = new EventSource('/api/live?games=' + GAME);
    es.addEventListener('open', function () { streamUp = true; updateConn(); refresh(); flush(); });
    es.addEventListener('error', function () { streamUp = false; updateConn(); });
    es.addEventListener('game', function () {
      if (flushing || queue.length) return;   // our own changes bring the fresh state back with them
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(refresh, 250);
    });
  }
  function fsEnabled() { return !!(document.fullscreenEnabled || document.webkitFullscreenEnabled); }
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement; }
  function toggleFs() {
    var d = document.documentElement, r;
    try {
      if (fsElement()) r = (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else r = (d.requestFullscreen || d.webkitRequestFullscreen).call(d);
      if (r && r.catch) r.catch(function () {});
    } catch (e) { /* not allowed here */ }
  }
  var wakeLock = null;
  function wake() {   // keep a tablet's screen on while scoring
    try {
      if (!navigator.wakeLock || wakeLock || document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(function (l) {
        wakeLock = l;
        l.addEventListener('release', function () { wakeLock = null; });
      }).catch(function () {});
    } catch (e) { /* unsupported */ }
  }
  function tick() {
    if (!state || state.game.status !== 'live' || !runMode()) return;
    var g = state.game, rem = remainingNow(), c = document.getElementById('sk-clock');
    if (c) c.textContent = mmss(Math.ceil(rem));
    if (g.clockRunning && !g.intermission && rem <= 0 && !ending) {
      ending = true;
      var p = g.period;
      clockAction('end-period');
      toast('End of the ' + periodName(p), 'ok');
      setTimeout(function () { ending = false; }, 2000);
      return;
    }
    var now = nowGT(), pens = boxAt(now);
    if (pens.map(function (x) { return x.e.id; }).join(',') !== penKey) { renderMain(); return; }   // a penalty ran out
    pens.forEach(function (x) {
      var el = document.querySelector('[data-pen="' + x.e.id + '"]');
      if (el) el.textContent = mmss(Math.ceil(x.end - now));
    });
  }

  // ------------------------------------------------------------------ wiring
  app.addEventListener('click', onAct);
  if (topBar) topBar.addEventListener('click', onAct);
  app.addEventListener('change', onChange);
  app.addEventListener('focusout', function () {
    setTimeout(function () { if (mainStale) renderMain(); if (panelStale) renderPanel(); }, 0);
  });
  sheetEl.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-s]') : null;
    if (!b || !cur || b.disabled) return;
    var a = b.getAttribute('data-s'), sh = cur;
    if (a === 'close' || a === 'cancel') { closeSheet(); return; }
    sh.err = '';
    try {
      if (a === 'save') { if (sh.save) sh.save(b.getAttribute('data-v')); }
      else if (a === 'time') { if (sh.active === 'time') sh.active = sh.afterTime ? sh.afterTime() : null; else { sh.active = 'time'; sh.fresh = true; } }
      else if (a === 'key') timeKey(sh, b.getAttribute('data-v'));
      else if (a === 'per') { sh.period = Number(b.getAttribute('data-v')); if (sh.onTime) sh.onTime(); }
      else if (a === 'all') sh.showAll = !sh.showAll;
      else if (sh.click) sh.click(a, b);
    } catch (err) { sh.err = err.message || String(err); }
    if (cur === sh) renderSheet();
  });
  sheetEl.addEventListener('input', function (e) { if (cur && cur.input) cur.input(e); });
  sheetEl.addEventListener('cancel', function (e) {   // Esc
    e.preventDefault();
    if (cur && cur.escape && cur.escape()) { renderSheet(); return; }   // e.g. a jersey number being typed: put it back
    closeSheet();
  });
  document.addEventListener('keydown', function (e) {
    if (cur && sheetEl.open) sheetKey(e); else mainKey(e);
  });
  document.addEventListener('fullscreenchange', function () { if (state) updateTop(); });
  document.addEventListener('webkitfullscreenchange', function () { if (state) updateTop(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') { wake(); refresh(); flush(); } });
  window.addEventListener('online', function () { online = true; flush(); });
  window.addEventListener('beforeunload', function (e) { if (queue.length) { e.preventDefault(); e.returnValue = ''; } });

  setInterval(tick, 250);
  refresh().then(function () { flush(); });
  connectStream();
  wake();
})();
