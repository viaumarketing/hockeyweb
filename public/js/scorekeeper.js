/* Live scorekeeper console.
 * - Every change is queued locally (localStorage) and sent in order, so a flaky rink Wi-Fi
 *   connection never loses a goal: queued changes are shown immediately and retried.
 * - Several devices can score the same game (e.g. one on shots, one on goals): each listens
 *   to the live stream and refreshes when another device changes something.
 */
(function () {
  'use strict';
  var root = document.getElementById('sk');
  if (!root) return;
  var API = root.getAttribute('data-api');
  var GAME = Number(root.getAttribute('data-game'));
  var app = document.getElementById('app');
  var QKEY = 'hw-sk-queue-' + GAME;

  var state = null;
  var receivedAt = 0;
  var queue = loadQueue();
  var flushing = false;
  var online = true;
  var streamUp = false;
  var dirty = false; // unsaved form in the lower panel
  var tab = localStorage.getItem('hw-sk-tab') || 'log';
  var timeMode = localStorage.getItem('hw-sk-timemode') || 'remaining';
  var trackShooters = localStorage.getItem('hw-sk-shooters') === '1';
  var retryTimer = null;
  var endingPeriod = false;

  // ------------------------------------------------------------------ utils
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function mmss(sec) {
    sec = Math.max(0, Math.round(sec));
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }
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
  function periodLabel(p) {
    p = Number(p);
    if (!p) return '';
    return ['', '1st', '2nd', '3rd'][p] || (p === 4 ? 'OT' : (p - 3) + 'OT');
  }
  function periodLen(p) {
    var arr = state.game.periodLengths || [];
    return arr[p] || arr[arr.length - 1] || 1200;
  }
  function gameTime(period, elapsed) {
    var t = 0;
    for (var p = 1; p < period; p++) t += periodLen(p);
    return t + elapsed;
  }
  function el(html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }
  function toast(msg, ok) {
    var t = document.createElement('div');
    t.className = 'sk-toast' + (ok ? ' ok' : '');
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, ok ? 2200 : 4500);
  }
  function teamById(id) { id = Number(id); return state.home.id === id ? state.home : state.away.id === id ? state.away : null; }
  function other(id) { return Number(id) === state.home.id ? state.away : state.home; }
  function player(id) {
    id = Number(id);
    if (!id) return null;
    var all = state.home.roster.concat(state.away.roster);
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }
  function pname(id, short) {
    var p = player(id);
    if (!p) return id ? 'Player #' + id : '';
    return (p.number ? '#' + p.number + ' ' : '') + (short ? p.first.charAt(0) + '. ' : p.first + ' ') + p.last;
  }

  // -------------------------------------------------------------- clock
  function remainingNow() {
    var g = state.game;
    if (g.clockRemaining == null) return g.periodLength;
    if (!g.clockRunning) return g.clockRemaining;
    return Math.max(0, g.clockRemaining - (Date.now() - receivedAt) / 1000);
  }
  function elapsedNow() {
    if (state.game.status !== 'live') return 0;
    return Math.max(0, Math.min(state.game.periodLength, Math.round(state.game.periodLength - remainingNow())));
  }
  function nowGameTime() { return gameTime(state.game.period || 1, elapsedNow()); }
  function fmtEventTime(period, elapsed) {
    return timeMode === 'remaining' ? mmss(periodLen(period) - elapsed) : mmss(elapsed);
  }

  // -------------------------------------------------------------- queue
  function loadQueue() {
    try { return JSON.parse(localStorage.getItem(QKEY) || '[]'); } catch (e) { return []; }
  }
  function saveQueue() {
    try { localStorage.setItem(QKEY, JSON.stringify(queue)); } catch (e) { /* storage full */ }
  }
  function send(path, body, opt) {
    var item = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), path: path, body: body || {}, opt: opt || {} };
    queue.push(item);
    saveQueue();
    applyOptimistic(item);
    render();
    flush();
  }
  function flush() {
    if (flushing || !queue.length) { updateConn(); return; }
    flushing = true;
    updateConn();
    var item = queue[0];
    fetch(API + item.path, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(item.body),
    }).then(function (r) {
      var ct = r.headers.get('content-type') || '';
      if (r.redirected || ct.indexOf('json') < 0) { var e = new Error('auth'); e.auth = true; throw e; }
      return r.json().then(function (j) { return { ok: r.ok, status: r.status, j: j }; });
    }).then(function (res) {
      online = true;
      queue.shift();
      saveQueue();
      if (res.ok && res.j.state) {
        setState(res.j.state);
      } else {
        toast((res.j && res.j.error) || 'That change was rejected');
        refresh();
      }
      flushing = false;
      flush();
    }).catch(function (e) {
      flushing = false;
      if (e && e.auth) {
        toast('Your session expired — sign in again in another tab, then come back. Changes are kept.');
      } else {
        online = false;
      }
      updateConn();
      clearTimeout(retryTimer);
      retryTimer = setTimeout(flush, 3000);
    });
  }
  function refresh() {
    return fetch(API + '/state', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) {
        if (r.redirected || (r.headers.get('content-type') || '').indexOf('json') < 0) throw new Error('auth');
        return r.json();
      })
      .then(function (j) { online = true; if (j.state) setState(j.state); })
      .catch(function () { online = false; updateConn(); });
  }
  function setState(s) {
    state = s;
    receivedAt = Date.now();
    for (var i = 0; i < queue.length; i++) applyOptimistic(queue[i]);
    render();
  }

  // Apply a queued change locally so the scorekeeper sees it instantly (and while offline).
  function applyOptimistic(item) {
    if (!state) return;
    var b = item.body, g = state.game, now = Date.now();
    switch (item.path) {
      case '/clock':
        if (item.opt.clock) {
          var c = item.opt.clock;
          g.clockRunning = c.running;
          g.clockRemaining = c.running ? Math.max(0, c.remaining - (now - c.at) / 1000) : c.remaining;
          receivedAt = now;
          if (c.period) { g.period = c.period; g.periodLength = periodLen(c.period); g.periodLabel = periodLabel(c.period); }
          g.intermission = !!c.intermission;
        }
        break;
      case '/shots':
        if (b.delta != null) {
          bumpTeamShots(b.team_id, b.period, b.delta);
          if (b.player_id) bumpPlayerShots(b.player_id, b.team_id, b.delta);
        } else {
          var row2 = state.shots.filter(function (r) { return r.team_id === b.team_id && r.period === b.period; })[0];
          if (row2) row2.shots = b.shots; else state.shots.push({ team_id: b.team_id, period: b.period, shots: b.shots });
        }
        break;
      case '/events':
        if (!state.events.some(function (e) { return e._q === item.id; })) {
          state.events.push(Object.assign({ id: 'q' + item.id, _q: item.id, pending: true }, b));
          if (b.type === 'goal') {
            if (b.team_id === state.home.id) g.home_score++; else g.away_score++;
            if (b.add_shot) { bumpTeamShots(b.team_id, b.period, 1); if (b.player_id) bumpPlayerShots(b.player_id, b.team_id, 1); }
          }
        }
        break;
      case '/pstats': {
        var ps = pstat(b.player_id, true);
        if ('shots' in b) ps.shots = b.shots === '' || b.shots == null ? null : Number(b.shots);
        if ('toi' in b) ps.toi = b.toi === '' || b.toi == null ? null : Number(b.toi);
        break;
      }
      case '/start':
        g.status = 'live'; g.period = 1; g.clockRemaining = periodLen(1); g.clockRunning = false; g.periodLength = periodLen(1);
        break;
      case '/final':
        g.status = 'final'; g.final_type = b.final_type; g.clockRunning = false;
        break;
      case '/reopen':
        g.status = 'live';
        break;
      default:
        if (/^\/events\/\d+\/delete$/.test(item.path)) {
          var eid = Number(item.path.split('/')[2]);
          state.events = state.events.filter(function (e) {
            if (e.id === eid && e.type === 'goal') { if (e.team_id === state.home.id) g.home_score--; else g.away_score--; }
            return e.id !== eid;
          });
        } else if (/^\/events\/\d+$/.test(item.path)) {
          var id = Number(item.path.split('/')[2]);
          state.events.forEach(function (e) { if (e.id === id) Object.assign(e, b, { pending: true }); });
        }
    }
  }

  // -------------------------------------------------------------- derived
  function sortedEvents() {
    return state.events.slice().sort(function (a, b) {
      return a.period - b.period || a.elapsed - b.elapsed || (typeof a.id === 'number' && typeof b.id === 'number' ? a.id - b.id : 0);
    });
  }
  function currentGoalie(teamId) {
    var cur;
    sortedEvents().forEach(function (e) { if (e.type === 'goalie' && e.team_id === teamId) cur = e; });
    return cur; // undefined = none set, cur.player_id null = empty net
  }
  function bumpTeamShots(teamId, period, d) {
    var row = state.shots.filter(function (r) { return r.team_id === teamId && r.period === period; })[0];
    if (row) row.shots = Math.max(0, row.shots + d);
    else state.shots.push({ team_id: teamId, period: period, shots: Math.max(0, d) });
  }
  function pstat(pid, create) {
    pid = Number(pid);
    var r = state.pstats.filter(function (x) { return x.player_id === pid; })[0];
    if (!r && create) { var pl = player(pid); r = { player_id: pid, team_id: pl ? teamOfPlayer(pid) : null, shots: null, toi: null }; state.pstats.push(r); }
    return r || null;
  }
  function bumpPlayerShots(pid, teamId, d) {
    var r = pstat(pid, true);
    r.team_id = teamId;
    r.shots = Math.max(0, (r.shots || 0) + d);
  }
  function teamOfPlayer(pid) {
    pid = Number(pid);
    if (state.home.roster.some(function (p) { return p.id === pid; })) return state.home.id;
    if (state.away.roster.some(function (p) { return p.id === pid; })) return state.away.id;
    return null;
  }
  function onIce(eventId) {
    return state.onIce.filter(function (o) { return o.event_id === eventId; });
  }
  function badges(p) {
    if (!p) return '';
    var h = '';
    if (p.letter) h += ' <span class="sk-desig">' + esc(p.letter) + '</span>';
    if (p.status === 'AP') h += ' <span class="sk-desig ap">AP</span>';
    if (p.susp) h += ' <span class="sk-desig susp" title="' + esc(p.susp.why) + '">SUSP</span>';
    return h;
  }
  function suspNote(p) {
    if (!p || !p.susp) return '';
    return ' <span style="color:#f87171;font-size:12px;font-weight:700">Suspended · ' + esc(p.susp.note) + '</span>';
  }
  // who can't play or coach in this game: suspended players and staff of both teams
  function suspendedHtml(t) {
    var rows = t.roster.filter(function (p) { return p.susp; }).map(function (p) { return esc((p.number ? '#' + p.number + ' ' : '') + p.first + ' ' + p.last) + ' <span style="color:#94a3b8">(' + esc(p.susp.note) + ')</span>'; })
      .concat((t.staffSusp || []).map(function (m) { return esc(m.who) + ' <span style="color:#94a3b8">(' + esc(m.note) + ')</span>'; }));
    if (!rows.length) return '';
    return '<div class="sk-susp"><b>' + esc(t.abbr) + ' suspended:</b> ' + rows.join(' · ') + '</div>';
  }
  function apNote(p) {
    if (!p || p.status !== 'AP') return '';
    var lim = state.apLimit;
    var n = p.apGames || 0;
    var over = lim && n >= lim;
    return ' <span style="color:' + (over ? '#f87171' : '#94a3b8') + ';font-size:12px">AP ' + n + (lim ? '/' + lim : '') + ' GP' + (over ? ' — limit reached' : '') + '</span>';
  }
  function lastRealGoalie(teamId) {
    var id = null;
    sortedEvents().forEach(function (e) { if (e.type === 'goalie' && e.team_id === teamId && e.player_id) id = e.player_id; });
    return id;
  }
  function shotsFor(teamId, period) {
    return state.shots.reduce(function (n, r) { return n + (r.team_id === teamId && (period == null || r.period === period) ? r.shots : 0); }, 0);
  }
  // The length a penalty got (minor, major...): by id, or on its minutes for penalties from before lengths existed.
  function penClasses() { return (state.pen && state.pen.classes) || []; }
  function penClass(e) {
    var all = penClasses(), i;
    for (i = 0; i < all.length; i++) if (e.penalty_class_id && all[i].id === e.penalty_class_id) return all[i];
    for (i = 0; i < all.length; i++) if (all[i].minutes === e.pim && all[i].active) return all[i];
    for (i = 0; i < all.length; i++) if (all[i].minutes === e.pim) return all[i];
    return null;
  }
  // Penalties currently being served (approximate: minors end on a power-play goal against).
  function activePenalties() {
    var now = nowGameTime();
    var evs = sortedEvents();
    var out = [];
    evs.forEach(function (e) {
      if (e.type !== 'penalty' || !e.pim) return;
      var start = gameTime(e.period, e.elapsed);
      var end = start + e.pim * 60;
      var minor = e.pim === 2 || e.pim === 4;
      if (minor) {
        for (var i = 0; i < evs.length; i++) {
          var x = evs[i];
          if (x.type !== 'goal' || x.team_id === e.team_id || x.strength !== 'PP') continue;
          var t = gameTime(x.period, x.elapsed);
          if (t > start && t < end) {
            if (e.pim === 4 && t - start < 120) end = t + 120; else end = t;
            break;
          }
        }
      }
      var cls = penClass(e);
      if (now >= start && now < end) out.push({ e: e, left: end - now, counts: cls ? cls.pp : e.pim !== 10 && e.pim < 20 });
    });
    return out;
  }
  function manpower() {
    var pens = activePenalties();
    var h = 0, a = 0;
    pens.forEach(function (p) { if (!p.counts) return; if (p.e.team_id === state.home.id) h++; else a++; });
    // count at most two players in the box per team for strength purposes
    return { home: 5 - Math.min(2, h), away: 5 - Math.min(2, a), pens: pens };
  }

  // -------------------------------------------------------------- render
  function render() {
    if (!state) return;
    var g = state.game;
    var board = boardHtml();
    var boardEl = document.getElementById('sk-board-wrap');
    if (!boardEl) {
      app.innerHTML = '<div id="sk-board-wrap"></div><div class="sk-panel"><div class="tabs" role="tablist" id="sk-tabs"></div><div class="sk-panel-b" id="sk-panel"></div></div>';
      boardEl = document.getElementById('sk-board-wrap');
    }
    boardEl.innerHTML = board;
    renderTabs();
    var panel = document.getElementById('sk-panel');
    var ae = document.activeElement;
    var typing = ae && panel.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
    if (!panel.innerHTML || (!dirty && !typing)) panel.innerHTML = panelHtml();
    tick();
    updateConn();
    document.title = (g.status === 'live' ? '🔴 ' : '') + state.away.abbr + ' ' + g.away_score + ' – ' + g.home_score + ' ' + state.home.abbr + ' · Scorekeeper';
  }

  function teamCard(t, label, mp) {
    var g = state.game;
    var live = g.status === 'live';
    var score = t.id === state.home.id ? g.home_score : g.away_score;
    var cg = currentGoalie(t.id);
    var pulled = cg && !cg.player_id;
    var strength = t.id === state.home.id ? mp.home : mp.away;
    var opp = t.id === state.home.id ? mp.away : mp.home;
    var sit = '';
    if (live && strength > opp) sit = '<span class="badge badge-live" style="background:#16a34a">Power play ' + strength + 'v' + opp + '</span>';
    else if (live && strength < opp) sit = '<span class="badge" style="background:#d97706;color:#fff">Shorthanded ' + strength + 'v' + opp + '</span>';
    var box = mp.pens.filter(function (p) { return p.e.team_id === t.id; }).map(function (p) {
      return '<div class="sk-goalie" style="background:#1f1405"><span>⏱ ' + esc(p.e.player_id ? pname(p.e.player_id, true) : 'Bench') + ' <span style="color:#94a3b8">' + esc(p.e.infraction || '') + ' ' + p.e.pim + '</span></span><b data-pen="' + p.e.id + '">' + mmss(Math.ceil(p.left)) + '</b></div>';
    }).join('');
    var dis = live ? '' : ' disabled';
    return '<section class="sk-team" style="--tc:' + esc(t.color) + '">' +
      '<div class="sk-team-h"><img src="' + esc(t.logo) + '" alt=""><div class="nm"><small>' + label + '</small>' + esc(t.city) + '<br>' + esc(t.name) + '</div><div class="sc">' + score + '</div></div>' +
      (sit ? '<div>' + sit + '</div>' : '') +
      '<button class="sk-btn goal big" data-act="goal" data-team="' + t.id + '"' + dis + '>🚨 Goal</button>' +
      '<div class="sk-btns"><button class="sk-btn pen" data-act="penalty" data-team="' + t.id + '"' + dis + '>Penalty</button><button class="sk-btn ghost" data-act="goalie" data-team="' + t.id + '"' + dis + '>Goalie</button></div>' +
      '<div class="sk-shots"><button class="sk-btn red" data-act="shot" data-d="-1" data-team="' + t.id + '"' + dis + ' aria-label="Remove shot">−</button>' +
      '<div class="v"><b>' + shotsFor(t.id) + '</b><span>Shots · ' + esc(periodLabel(g.period || 1)) + ': ' + shotsFor(t.id, g.period || 1) + '</span></div>' +
      '<button class="sk-btn blue" data-act="shot" data-d="1" data-team="' + t.id + '"' + dis + ' aria-label="Add shot">+</button></div>' +
      '<div class="sk-goalie"><span>🥅 ' + (cg ? (pulled ? '<b style="color:#f87171">EMPTY NET</b>' : '<b>' + esc(pname(cg.player_id)) + '</b>') : '<span style="color:#94a3b8">No goalie set</span>') + '</span>' +
      (live ? '<button class="sk-btn sm ' + (pulled ? 'blue' : 'ghost') + '" data-act="pull" data-team="' + t.id + '">' + (pulled ? 'Goalie back' : 'Pull goalie') + '</button>' : '') + '</div>' +
      box +
      '</section>';
  }

  function midCard(g, mp) {
    var h = '<section class="sk-mid">';
    if (g.status === 'scheduled' || g.status === 'postponed') {
      h += '<div class="sk-status">' + (g.status === 'postponed' ? 'Postponed' : 'Pre-game') + '</div>' +
        '<div class="sk-period">Puck drop ' + esc(g.time ? g.time : '') + '</div>' +
        '<div class="sk-clock" style="cursor:default">' + mmss(periodLen(1)) + '</div>' +
        '<button class="sk-btn goal big" data-act="start-game">▶ Start game</button>' +
        '<p class="small" style="color:#94a3b8;margin:0">Starting loads both teams\' active rosters as the lineups (leaving out suspended players) and sets the usual starting goalies. Adjust them in the Lineups tab.</p>' +
        suspendedHtml(state.away) + suspendedHtml(state.home);
    } else if (g.status === 'final') {
      h += '<div class="sk-status">Game over</div>' +
        '<div class="sk-period" style="color:#4ade80">' + esc(g.final_type && g.final_type !== 'REG' ? 'Final / ' + g.final_type : 'Final') + '</div>' +
        '<div class="sk-clock" style="cursor:default;font-size:56px">' + g.away_score + ' – ' + g.home_score + '</div>' +
        '<p class="small" style="color:#94a3b8;margin:0">Stats, standings and the public site are updated. You can still edit events below.</p>' +
        '<button class="sk-btn sm ghost" data-act="reopen">Reopen game</button>';
    } else if (g.status === 'cancelled') {
      h += '<div class="sk-status">Cancelled</div>';
    } else {
      var run = g.clockRunning;
      h += '<div class="sk-status">● Live</div>' +
        '<div class="sk-period">' + (g.intermission ? 'End of ' + esc(periodLabel(g.period)) : esc(periodLabel(g.period)) + (g.period <= 3 ? ' Period' : '')) + '</div>' +
        '<div class="sk-clock' + (run ? ' run' : '') + '" id="sk-clock" data-act="set-clock" title="Tap to set the clock">' + mmss(Math.ceil(remainingNow())) + '</div>';
      if (g.intermission) {
        h += '<button class="sk-btn big blue" data-act="next-period">▶ Start ' + esc(periodLabel(g.period + 1)) + '</button>';
      } else {
        h += '<button class="sk-btn big ' + (run ? 'red' : 'goal') + '" data-act="clock-toggle">' + (run ? '■ Stop clock' : '▶ Start clock') + '</button>';
      }
      h += '<div class="sk-row"><button class="sk-btn sm ghost" data-act="prev-period">◀ Prev period</button><button class="sk-btn sm ghost" data-act="' + (g.intermission ? 'next-period' : 'end-period') + '">' + (g.intermission ? 'Next period ▶' : 'End period') + '</button></div>';
      var sh = state.home, sa = state.away;
      h += '<div class="small" style="color:#cbd5e1">SOG ' + esc(sa.abbr) + ' ' + shotsFor(sa.id) + ' · ' + esc(sh.abbr) + ' ' + shotsFor(sh.id) + '</div>';
      h += '<button class="sk-btn sm red" data-act="final">End game…</button>';
      h += '<div class="small" style="color:#64748b">Space bar = start/stop clock</div>';
    }
    return h + '</section>';
  }

  var TABS = [['log', 'Event log'], ['lineup', 'Lineups'], ['players', 'Player stats'], ['shots', 'Shots by period'], ['info', 'Game info']];
  function renderTabs() {
    var n = state.events.length;
    document.getElementById('sk-tabs').innerHTML = TABS.map(function (t) {
      return '<button role="tab" data-tab="' + t[0] + '" aria-selected="' + (tab === t[0]) + '">' + t[1] + (t[0] === 'log' ? ' (' + n + ')' : '') + '</button>';
    }).join('');
  }

  function panelHtml() {
    if (tab === 'lineup') return lineupHtml();
    if (tab === 'shots') return shotsHtml();
    if (tab === 'info') return infoHtml();
    if (tab === 'players') return playersHtml();
    return logHtml();
  }

  // Shots on goal and time on ice for each dressed player
  function playersHtml() {
    var intro = '<p class="small" style="color:#94a3b8;margin:0 0 10px">Shots count up automatically when shooters are tracked (turn it on in Game info) and when a goal is recorded. ' +
      'Type time on ice as 18:32. Each box saves when you leave it.</p>';
    return intro + '<div class="sk-lu">' + [state.away, state.home].map(function (t) {
      var ids = t.lineup.length ? t.lineup : t.roster.map(function (p) { return p.id; });
      var ps = ids.map(player).filter(Boolean).filter(function (p) { return p.pos !== 'G'; });
      ps.sort(function (a, b) { return (parseInt(a.number, 10) || 999) - (parseInt(b.number, 10) || 999); });
      var tot = 0;
      var rows = ps.map(function (p) {
        var r = pstat(p.id) || {};
        tot += r.shots || 0;
        return '<tr><td style="text-align:right;color:#94a3b8">' + esc(p.number) + '</td><td style="text-align:left">' + esc(p.first + ' ' + p.last) + badges(p) + '</td>' +
          '<td><input type="number" min="0" inputmode="numeric" data-pstat="shots" data-pid="' + p.id + '" value="' + (r.shots == null ? '' : r.shots) + '" aria-label="Shots ' + esc(p.last) + '"></td>' +
          '<td><input type="text" inputmode="numeric" data-pstat="toi" data-pid="' + p.id + '" value="' + (r.toi == null ? '' : mmss(r.toi)) + '" placeholder="0:00" aria-label="Time on ice ' + esc(p.last) + '" style="width:76px"></td></tr>';
      }).join('');
      return '<div><h3 style="display:flex;align-items:center;gap:8px"><img src="' + esc(t.logo) + '" alt="" width="28" height="28">' + esc(t.abbr) +
        ' <span style="color:#94a3b8;font-size:13px;font-weight:600">' + tot + ' of ' + shotsFor(t.id) + ' team shots credited</span></h3>' +
        '<table class="sk-shots-tbl"><tr><th>#</th><th style="text-align:left">Player</th><th>SOG</th><th>TOI</th></tr>' + rows + '</table>' +
        '<details style="margin-top:10px"><summary style="cursor:pointer;color:#93c5fd;font-size:13px">Paste time on ice for ' + esc(t.abbr) + '</summary>' +
        '<form class="sk-form" data-form="toi-paste" data-team="' + t.id + '" style="margin-top:8px"><textarea name="lines" rows="5" placeholder="One player per line: number then time\n9 18:32\n17 21:05"></textarea>' +
        '<button type="submit" class="sk-btn sm blue" style="margin-top:8px">Apply</button></form></details></div>';
    }).join('') + '</div>';
  }

  function logHtml() {
    var evs = sortedEvents().reverse();
    if (!evs.length) return '<div class="sk-empty">No events yet. Goals, penalties and goalie changes appear here — newest first.</div>';
    var score = { h: state.game.home_score, a: state.game.away_score };
    return '<div class="small" style="color:#64748b;margin-bottom:6px">Times shown as ' + (timeMode === 'remaining' ? 'clock time remaining' : 'time elapsed') + ' in the period.</div><ul class="sk-log">' + evs.map(function (e) {
      var t = teamById(e.team_id) || {};
      var txt;
      if (e.type === 'goal') {
        var as = [e.assist1_id, e.assist2_id].filter(Boolean).map(function (id) { return pname(id, true); });
        txt = '<b>' + esc(e.player_id ? pname(e.player_id) : 'Unknown scorer') + '</b> <span style="color:#94a3b8">' + (as.length ? '(' + esc(as.join(', ')) + ')' : 'unassisted') + '</span>' + (e.strength && e.strength !== 'EV' ? ' <span class="badge" style="background:#334155;color:#fff">' + esc(e.strength) + '</span>' : '');
        var oi = typeof e.id === 'number' ? onIce(e.id) : [];
        if (oi.length) {
          var nums = function (tid) { return oi.filter(function (o) { return o.team_id === tid; }).map(function (o) { var p = player(o.player_id); return p && p.number ? '#' + p.number : '?'; }).join(' '); };
          txt += '<div style="color:#64748b;font-size:12px;margin-top:2px">On ice: ' + esc(t.abbr) + ' ' + esc(nums(e.team_id)) + ' · ' + esc(other(e.team_id).abbr) + ' ' + esc(nums(other(e.team_id).id)) + '</div>';
        } else if (typeof e.id === 'number') {
          txt += '<div style="color:#475569;font-size:12px;margin-top:2px">No on-ice players (+/-) recorded</div>';
        }
      } else if (e.type === 'penalty') {
        var pc = penClass(e);
        txt = esc(e.player_id ? pname(e.player_id) : 'Bench') + ' — ' + esc(e.infraction || 'Penalty') + ' <span style="color:#94a3b8">' + (pc ? esc(pc.name) + ' · ' : '') + e.pim + ' min</span>';
      } else {
        txt = e.player_id ? 'In net: <b>' + esc(pname(e.player_id)) + '</b>' : '<b style="color:#f87171">Goalie pulled</b> (empty net)';
      }
      return '<li' + (e.pending ? ' style="opacity:.6"' : '') + '><span class="tm">' + esc(periodLabel(e.period)) + ' ' + fmtEventTime(e.period, e.elapsed) + '</span>' +
        '<span class="tag ' + e.type + '">' + (e.type === 'goalie' ? 'Goalie' : e.type) + '</span>' +
        '<span><span class="ab" style="--tc:' + esc(t.color || '#334155') + '">' + esc(t.abbr || '') + '</span> ' + txt + (e.pending ? ' <span style="color:#fbbf24">· sending…</span>' : '') + '</span>' +
        '<span class="acts">' + (e.pending ? '' : '<button data-act="edit" data-id="' + e.id + '">Edit</button><button data-act="del" data-id="' + e.id + '" aria-label="Delete">✕</button>') + '</span></li>';
    }).join('') + '</ul>';
  }

  function lineupHtml() {
    return '<div class="sk-lu">' + [state.away, state.home].map(function (t) {
      var inLu = {};
      t.lineup.forEach(function (id) { inLu[id] = true; });
      var goalies = t.roster.filter(function (p) { return p.pos === 'G'; });
      var start = sortedEvents().filter(function (e) { return e.type === 'goalie' && e.team_id === t.id; })[0];
      return '<form class="sk-form" data-form="lineup" data-team="' + t.id + '">' +
        '<h3 style="display:flex;align-items:center;gap:8px"><img src="' + esc(t.logo) + '" alt="" width="28" height="28">' + esc(t.city + ' ' + t.name) + ' <span style="color:#94a3b8;font-size:13px;font-weight:600">' + t.lineup.length + ' dressed</span></h3>' +
        suspendedHtml(t) +
        '<label style="margin-bottom:10px">Starting goalie<select name="starter" data-starter="' + t.id + '"><option value="">— none —</option>' +
        goalies.map(function (p) { return '<option value="' + p.id + '"' + (start && start.player_id === p.id ? ' selected' : '') + '>' + esc(pname(p.id)) + '</option>'; }).join('') + '</select></label>' +
        t.roster.map(function (p) {
          return '<label class="lu-p' + (p.susp ? ' is-susp' : '') + '"><input type="checkbox" name="p" value="' + p.id + '"' + (inLu[p.id] ? ' checked' : '') + '><span class="n">' + esc(p.number) + '</span> ' + esc(p.first + ' ' + p.last) + badges(p) + ' <span style="color:#64748b">' + esc(p.pos) + (['active', 'AP'].indexOf(p.status) < 0 ? ' · ' + esc(p.status) : '') + '</span>' + apNote(p) + suspNote(p) + '</label>';
        }).join('') +
        '<div style="display:flex;gap:8px;margin-top:10px"><button type="button" class="sk-btn sm ghost" data-act="lu-all">Select active</button><button type="submit" class="sk-btn sm blue">Save lineup</button></div>' +
        '</form>';
    }).join('') + '</div>';
  }

  function shotsHtml() {
    var maxP = Math.max(3, state.game.period || 1);
    state.shots.forEach(function (r) { if (r.period > maxP) maxP = r.period; });
    var head = '<tr><th></th>';
    for (var p = 1; p <= maxP; p++) head += '<th>' + periodLabel(p) + '</th>';
    head += '<th>Total</th></tr>';
    var rows = [state.away, state.home].map(function (t) {
      var r = '<tr><th style="text-align:left"><span class="ab" style="display:inline-block;padding:2px 8px;border-radius:6px;color:#fff;background:' + esc(t.color) + '">' + esc(t.abbr) + '</span></th>';
      for (var p = 1; p <= maxP; p++) r += '<td><input type="number" min="0" inputmode="numeric" data-shots="' + t.id + ':' + p + '" value="' + shotsFor(t.id, p) + '" aria-label="' + esc(t.abbr) + ' shots ' + periodLabel(p) + '"></td>';
      return r + '<td><b>' + shotsFor(t.id) + '</b></td></tr>';
    }).join('');
    return '<table class="sk-shots-tbl">' + head + rows + '</table><p class="small" style="color:#64748b">Changes save as soon as you leave a box. The +/− buttons add to the current period.</p>';
  }

  function infoHtml() {
    var g = state.game;
    var opts = function (sel) {
      return '<option value="">— none —</option>' + [state.away, state.home].map(function (t) {
        var ids = t.lineup.length ? t.lineup : t.roster.map(function (p) { return p.id; });
        return '<optgroup label="' + esc(t.city + ' ' + t.name) + '">' + ids.map(function (id) {
          return '<option value="' + id + '"' + (sel === id ? ' selected' : '') + '>' + esc(pname(id)) + '</option>';
        }).join('') + '</optgroup>';
      }).join('');
    };
    return '<form class="sk-form" data-form="meta">' +
      '<div class="grid3">' +
      '<label>⭐ First star<select name="star1_id">' + opts(g.star1_id) + '</select></label>' +
      '<label>⭐ Second star<select name="star2_id">' + opts(g.star2_id) + '</select></label>' +
      '<label>⭐ Third star<select name="star3_id">' + opts(g.star3_id) + '</select></label>' +
      '</div><div class="grid2" style="margin-top:12px">' +
      '<label>Attendance<input type="number" min="0" name="attendance" value="' + esc(g.attendance == null ? '' : g.attendance) + '"></label>' +
      '<label>Officials<input type="text" name="officials" value="' + esc(g.officials || '') + '" placeholder="Referees / linesmen"></label>' +
      '</div><label style="margin-top:12px">Game notes (shown on the game page)<textarea name="notes" rows="3">' + esc(g.notes || '') + '</textarea></label>' +
      '<div style="margin-top:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button type="submit" class="sk-btn sm blue">Save game info</button>' +
      '<span style="color:#94a3b8;font-size:13px">Event times: </span><div class="seg">' +
      '<label><input type="radio" name="tm" value="remaining"' + (timeMode === 'remaining' ? ' checked' : '') + ' data-timemode><span>Clock remaining</span></label>' +
      '<label><input type="radio" name="tm" value="elapsed"' + (timeMode === 'elapsed' ? ' checked' : '') + ' data-timemode><span>Time elapsed</span></label></div></div>' +
      '<label style="flex-direction:row;align-items:center;gap:10px;margin-top:14px;text-transform:none;letter-spacing:0;font-size:14px;color:#e2e8f0"><input type="checkbox" data-shooters' + (trackShooters ? ' checked' : '') + ' style="width:20px;height:20px"> Track who takes each shot (the + button asks for the shooter\'s number) — on this device</label>' +
      '</form>';
  }

  // -------------------------------------------------------------- live clock tick
  function tick() {
    if (!state) return;
    var c = document.getElementById('sk-clock');
    if (!c) return;
    var rem = remainingNow();
    c.textContent = mmss(Math.ceil(rem));
    if (state.game.status === 'live' && state.game.clockRunning && rem <= 0 && !endingPeriod) {
      endingPeriod = true;
      clockAction('end-period');
      toast('End of the ' + periodLabel(state.game.period) + ' period', true);
      setTimeout(function () { endingPeriod = false; }, 3000);
    }
  }
  var penKey = '';
  function boardHtml() {
    var mp = manpower();
    penKey = mp.pens.map(function (p) { return p.e.id; }).join(',');
    return '<div class="sk-board">' + teamCard(state.away, 'Visitor', mp) + midCard(state.game, mp) + teamCard(state.home, 'Home', mp) + '</div>';
  }
  setInterval(function () {
    tick();
    if (!state || state.game.status !== 'live') return;
    // penalty countdowns: update the numbers, and redraw when one starts or expires
    var mp = manpower();
    var key = mp.pens.map(function (p) { return p.e.id; }).join(',');
    if (key !== penKey) { var w = document.getElementById('sk-board-wrap'); if (w) w.innerHTML = boardHtml(); tick(); return; }
    mp.pens.forEach(function (p) {
      var b = document.querySelector('[data-pen="' + p.e.id + '"]');
      if (b) b.textContent = mmss(Math.ceil(p.left));
    });
  }, 250);

  function clockAction(action, value) {
    var g = state.game, now = Date.now();
    var rem = remainingNow();
    var snap;
    if (action === 'start') {
      snap = { running: true, remaining: rem, at: now };
      send('/clock', { action: 'set', value: Math.round(rem) }, { clock: { running: false, remaining: Math.round(rem), at: now } });
      send('/clock', { action: 'start' }, { clock: snap });
      return;
    }
    if (action === 'stop') {
      var r = Math.ceil(rem);
      send('/clock', { action: 'stop' }, { clock: { running: false, remaining: r, at: now } });
      send('/clock', { action: 'set', value: r }, { clock: { running: false, remaining: r, at: now } });
      return;
    }
    if (action === 'set') { send('/clock', { action: 'set', value: value }, { clock: { running: g.clockRunning, remaining: value, at: now } }); return; }
    if (action === 'end-period') { send('/clock', { action: 'end-period' }, { clock: { running: false, remaining: 0, at: now, intermission: true } }); return; }
    if (action === 'next-period' || action === 'prev-period') {
      var p = action === 'next-period' ? Math.min(12, (g.period || 0) + 1) : Math.max(1, (g.period || 1) - 1);
      send('/clock', { action: action }, { clock: { running: false, remaining: periodLen(p), at: now, period: p } });
    }
  }

  // -------------------------------------------------------------- dialogs
  var dlg = document.getElementById('dlg');
  var dlgForm = document.getElementById('dlg-form');
  var dlgSubmit = null;

  function playerOptions(team, sel, filter, emptyLabel) {
    var ids = team.lineup.length ? team.lineup.slice() : team.roster.map(function (p) { return p.id; });
    var ps = ids.map(player).filter(Boolean).filter(filter || function () { return true; });
    ps.sort(function (a, b) { return (parseInt(a.number, 10) || 999) - (parseInt(b.number, 10) || 999); });
    // keep the selected player even if they are no longer in the lineup
    if (sel && !ps.some(function (p) { return p.id === sel; }) && player(sel)) ps.unshift(player(sel));
    return (emptyLabel != null ? '<option value="">' + esc(emptyLabel) + '</option>' : '') + ps.map(function (p) {
      return '<option value="' + p.id + '"' + (p.id === sel ? ' selected' : '') + '>' + esc((p.number ? '#' + p.number + '  ' : '') + p.first + ' ' + p.last + (p.pos === 'G' ? ' (G)' : '')) + '</option>';
    }).join('');
  }
  function periodTimeFields(period, elapsed) {
    var maxP = Math.max(3, state.game.period || 1, period);
    var opts = '';
    for (var p = 1; p <= maxP + 1; p++) opts += '<option value="' + p + '"' + (p === period ? ' selected' : '') + '>' + periodLabel(p) + '</option>';
    var shown = timeMode === 'remaining' ? mmss(periodLen(period) - elapsed) : mmss(elapsed);
    return '<div class="grid2"><label>Period<select name="period">' + opts + '</select></label>' +
      '<label>' + (timeMode === 'remaining' ? 'Clock (time remaining)' : 'Time elapsed') + '<input type="text" name="time" value="' + shown + '" inputmode="numeric" required></label></div>';
  }
  function readPeriodTime(fd) {
    var period = Number(fd.get('period')) || 1;
    var t = parseTime(fd.get('time'));
    if (t == null) throw new Error('Enter the time like 12:34');
    var len = periodLen(period);
    if (t > len) throw new Error('Time is longer than the period (' + mmss(len) + ')');
    return { period: period, elapsed: timeMode === 'remaining' ? len - t : t };
  }
  function openDlg(title, team, body, onSubmit, okLabel) {
    document.getElementById('dlg-h').innerHTML = (team ? '<img src="' + esc(team.logo) + '" alt="">' : '') + esc(title);
    document.getElementById('dlg-h').style.setProperty('--tc', team ? team.color : '#334155');
    document.getElementById('dlg-b').innerHTML = body;
    document.getElementById('dlg-ok').textContent = okLabel || 'Save';
    document.getElementById('dlg-ok').style.display = '';
    dlgSubmit = onSubmit;
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    var first = dlg.querySelector('select, input');
    if (first) setTimeout(function () { first.focus(); }, 30);
  }
  function closeDlg() { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); dlgSubmit = null; }
  // Picking an infraction selects the length it usually gets (Fighting → Major).
  dlg.addEventListener('input', function (e) {
    if (e.target.name !== 'infraction' || !state || !state.pen) return;
    var v = e.target.value.trim().toLowerCase();
    var t = state.pen.types.filter(function (x) { return x.name.toLowerCase() === v; })[0];
    var r = t && t.class_id && dlg.querySelector('input[name=cls][value="' + t.class_id + '"]');
    if (r) r.checked = true;
  });
  dlg.addEventListener('click', function (e) {
    var sb = e.target.closest('[data-shooter]');
    if (sb && shooterCtx) {
      var pid = Number(sb.getAttribute('data-shooter')) || null;
      send('/shots', { team_id: shooterCtx.teamId, period: state.game.period || 1, delta: shooterCtx.delta, player_id: pid });
      if (navigator.vibrate) navigator.vibrate(15);
      shooterCtx = null;
      closeDlg();
      return;
    }
    if (e.target.closest('[data-close]')) closeDlg();
    if (e.target === dlg) closeDlg();
  });
  dlgForm.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!dlgSubmit) return closeDlg();
    try {
      dlgSubmit(new FormData(dlgForm));
      closeDlg();
    } catch (err) { toast(err.message); }
  });
  dlgForm.addEventListener('change', function (e) {
    if (['player_id', 'assist1_id', 'assist2_id'].indexOf(e.target.name) >= 0 && e.target.value) {
      var cb = dlgForm.querySelector('input[name=on_ice_for][value="' + e.target.value + '"]');
      if (cb) cb.checked = true;
    }
    if (e.target.name === 'final_type') {
      var so = dlgForm.querySelector('[data-so]');
      if (so) so.style.display = e.target.value === 'SO' ? '' : 'none';
    }
  });

  function suggestStrength(teamId) {
    var mp = manpower();
    var mine = teamId === state.home.id ? mp.home : mp.away;
    var theirs = teamId === state.home.id ? mp.away : mp.home;
    var og = currentGoalie(other(teamId).id);
    if (og && !og.player_id) return 'EN';
    if (mine > theirs) return 'PP';
    if (mine < theirs) return 'SH';
    return 'EV';
  }

  function skatersOf(team) {
    var ids = team.lineup.length ? team.lineup : team.roster.map(function (p) { return p.id; });
    var ps = ids.map(player).filter(Boolean).filter(function (p) { return p.pos !== 'G'; });
    ps.sort(function (a, b) { return (parseInt(a.number, 10) || 999) - (parseInt(b.number, 10) || 999); });
    return ps;
  }
  function onIceField(team, name, selected) {
    return '<div class="sk-oi"><div class="sk-oi-h"><span class="ab" style="background:' + esc(team.color) + '">' + esc(team.abbr) + '</span> skaters on the ice</div><div class="seg sm">' +
      skatersOf(team).map(function (p) {
        return '<label title="' + esc(p.first + ' ' + p.last) + '"><input type="checkbox" name="' + name + '" value="' + p.id + '"' + (selected.indexOf(p.id) >= 0 ? ' checked' : '') + '><span>' + esc(p.number || p.last.slice(0, 3)) + '</span></label>';
      }).join('') + '</div></div>';
  }
  var shooterCtx = null;
  function shooterDialog(teamId, delta) {
    var t = teamById(teamId);
    var ps = skatersOf(t);
    if (delta < 0) ps = ps.filter(function (p) { var r = pstat(p.id); return r && r.shots > 0; });
    shooterCtx = { teamId: t.id, delta: delta };
    var body = '<div class="sk-pad">' + ps.map(function (p) {
      return '<button type="button" class="sk-btn ghost" data-shooter="' + p.id + '">' + esc(p.number || '?') + '<small>' + esc(p.last) + '</small></button>';
    }).join('') + '</div>' +
      '<button type="button" class="sk-btn sm ghost" data-shooter="0" style="width:100%">' + (delta > 0 ? 'Not sure — count a team shot only' : 'Remove from the team total only') + '</button>';
    openDlg((delta > 0 ? 'Shot on goal · ' : 'Remove a shot · ') + t.abbr, t, body, null, 'Close');
    document.getElementById('dlg-ok').style.display = 'none';
  }

  function goalDialog(teamId, ev) {
    var t = teamById(teamId);
    var period = ev ? ev.period : (state.game.period || 1);
    var elapsed = ev ? ev.elapsed : elapsedNow();
    var strength = ev ? (ev.strength || 'EV') : suggestStrength(t.id);
    var notG = function (p) { return p.pos !== 'G' || (ev && (ev.player_id === p.id || ev.assist1_id === p.id || ev.assist2_id === p.id)); };
    var body = '<label>Scored by<select name="player_id">' + playerOptions(t, ev ? ev.player_id : null, null, '— unknown —') + '</select></label>' +
      '<div class="grid2"><label>Primary assist<select name="assist1_id">' + playerOptions(t, ev ? ev.assist1_id : null, notG, '— none —') + '</select></label>' +
      '<label>Secondary assist<select name="assist2_id">' + playerOptions(t, ev ? ev.assist2_id : null, notG, '— none —') + '</select></label></div>' +
      '<label>Strength<div class="seg">' + [['EV', 'Even'], ['PP', 'Power play'], ['SH', 'Shorthanded'], ['EN', 'Empty net'], ['PS', 'Penalty shot']].map(function (s) {
        return '<label><input type="radio" name="strength" value="' + s[0] + '"' + (s[0] === strength ? ' checked' : '') + '><span>' + s[1] + '</span></label>';
      }).join('') + '</div></label>' + periodTimeFields(period, elapsed) +
      (ev ? '' : '<label class="sk-inline"><input type="checkbox" name="add_shot" value="1" checked> Count the goal as a shot on goal (+1 SOG for the team and the scorer)</label>');
    var oi = ev ? onIce(ev.id) : [];
    var sel = function (tid) { return oi.filter(function (o) { return o.team_id === tid; }).map(function (o) { return o.player_id; }); };
    body += '<details class="sk-oi-wrap"' + (localStorage.getItem('hw-sk-oi') === '0' ? '' : ' open') + '><summary>On the ice (for plus/minus) — optional</summary>' +
      onIceField(t, 'on_ice_for', sel(t.id)) + onIceField(other(t.id), 'on_ice_against', sel(other(t.id).id)) + '</details>';
    openDlg((ev ? 'Edit goal · ' : 'Goal · ') + t.abbr, t, body, function (fd) {
      var pt = readPeriodTime(fd);
      var b = { type: 'goal', team_id: t.id, period: pt.period, elapsed: pt.elapsed, player_id: Number(fd.get('player_id')) || null, assist1_id: Number(fd.get('assist1_id')) || null, assist2_id: Number(fd.get('assist2_id')) || null, strength: fd.get('strength') || 'EV' };
      if (b.player_id && (b.player_id === b.assist1_id || b.player_id === b.assist2_id)) throw new Error('The scorer can\'t also get an assist');
      if (b.assist1_id && b.assist1_id === b.assist2_id) throw new Error('Pick two different assists');
      b.on_ice_for = fd.getAll('on_ice_for').map(Number);
      b.on_ice_against = fd.getAll('on_ice_against').map(Number);
      if (b.on_ice_for.length > 6 || b.on_ice_against.length > 6) throw new Error('At most 6 players on the ice per team');
      if (!ev && fd.get('add_shot')) b.add_shot = true;
      var det = dlg.querySelector('.sk-oi-wrap');
      if (det) localStorage.setItem('hw-sk-oi', det.open ? '1' : '0');
      if (ev) send('/events/' + ev.id, b); else { send('/events', b); toast('🚨 Goal ' + t.abbr + (b.player_id ? ' — ' + pname(b.player_id, true) : ''), true); }
    }, ev ? 'Save goal' : '🚨 Record goal');
  }

  function penaltyDialog(teamId, ev) {
    var t = teamById(teamId);
    var period = ev ? ev.period : (state.game.period || 1);
    var elapsed = ev ? ev.elapsed : elapsedNow();
    var cur = ev ? penClass(ev) : null;
    var opts = penClasses().filter(function (c) { return c.active || (cur && c.id === cur.id); });
    if (!cur && !ev && opts.length) cur = opts[0];
    var lengths = opts.length
      ? opts.map(function (c) {
        return '<label><input type="radio" name="cls" value="' + c.id + '"' + (cur && cur.id === c.id ? ' checked' : '') + '><span>' + esc(c.name) + ' ' + c.minutes + '</span></label>';
      }).join('') + (ev && !cur ? '<label><input type="radio" name="cls" value="" checked><span>' + ev.pim + ' min</span></label>' : '')
      : [2, 4, 5, 10, 20].map(function (m) { return '<label><input type="radio" name="pim" value="' + m + '"' + ((ev ? ev.pim : 2) === m ? ' checked' : '') + '><span>' + m + ' min</span></label>'; }).join('');
    var body = '<label>Player<select name="player_id">' + playerOptions(t, ev ? ev.player_id : null, null, 'Bench / team penalty') + '</select></label>' +
      '<label>Infraction<input type="text" name="infraction" list="infractions" required value="' + esc(ev ? ev.infraction : '') + '" placeholder="Start typing… e.g. Tripping"></label>' +
      '<label>Penalty<div class="seg">' + lengths + '</div></label>' + periodTimeFields(period, elapsed);
    openDlg((ev ? 'Edit penalty · ' : 'Penalty · ') + t.abbr, t, body, function (fd) {
      var pt = readPeriodTime(fd);
      var b = { type: 'penalty', team_id: t.id, period: pt.period, elapsed: pt.elapsed, player_id: Number(fd.get('player_id')) || null, infraction: String(fd.get('infraction') || '').trim() };
      if (!b.infraction) throw new Error('Enter the infraction');
      if (fd.get('cls')) b.penalty_class_id = Number(fd.get('cls'));
      else b.pim = Number(fd.get('pim')) || (ev ? ev.pim : 2);
      if (ev) send('/events/' + ev.id, b); else send('/events', b);
    }, ev ? 'Save penalty' : 'Record penalty');
  }

  function goalieDialog(teamId, ev) {
    var t = teamById(teamId);
    var period = ev ? ev.period : (state.game.period || 1);
    var elapsed = ev ? ev.elapsed : elapsedNow();
    var cur = ev ? ev.player_id : null;
    var goalies = t.roster.filter(function (p) { return p.pos === 'G'; });
    var others = t.roster.filter(function (p) { return p.pos !== 'G'; });
    var opt = function (p) { return '<option value="' + p.id + '"' + (cur === p.id ? ' selected' : '') + '>' + esc(pname(p.id)) + '</option>'; };
    var body = '<label>Goalie now in net<select name="player_id">' +
      '<option value="">🥅 Empty net (goalie pulled)</option>' +
      '<optgroup label="Goalies">' + goalies.map(opt).join('') + '</optgroup>' +
      (others.length ? '<optgroup label="Emergency (skaters)">' + others.map(opt).join('') + '</optgroup>' : '') +
      '</select></label>' + periodTimeFields(period, elapsed) +
      '<p class="small" style="color:#94a3b8;margin:0">Goalie changes drive minutes, shots against, save % and the win/loss decision.</p>';
    openDlg((ev ? 'Edit goalie change · ' : 'Goalie change · ') + t.abbr, t, body, function (fd) {
      var pt = readPeriodTime(fd);
      var b = { type: 'goalie', team_id: t.id, period: pt.period, elapsed: pt.elapsed, player_id: Number(fd.get('player_id')) || null };
      if (ev) send('/events/' + ev.id, b); else send('/events', b);
    });
    if (!ev) {
      var sel = dlg.querySelector('select[name=player_id]');
      var cg = currentGoalie(t.id);
      var backup = goalies.filter(function (p) { return !cg || p.id !== cg.player_id; })[0];
      if (backup) sel.value = String(backup.id);
    }
  }

  function finalDialog() {
    var g = state.game;
    var tied = g.home_score === g.away_score;
    var sug = g.suggestedFinal || 'REG';
    var body = '<div style="text-align:center;font-family:var(--display);font-size:42px;font-weight:800">' + esc(state.away.abbr) + ' ' + g.away_score + ' – ' + g.home_score + ' ' + esc(state.home.abbr) + '</div>' +
      '<label>Game decided in<div class="seg">' + [['REG', 'Regulation'], ['OT', 'Overtime'], ['SO', 'Shootout']].map(function (s) {
        return '<label><input type="radio" name="final_type" value="' + s[0] + '"' + (s[0] === sug ? ' checked' : '') + '><span>' + s[1] + '</span></label>';
      }).join('') + '</div></label>' +
      '<label data-so style="' + (sug === 'SO' ? '' : 'display:none') + '">Shootout winner<div class="seg">' + [state.away, state.home].map(function (t) {
        return '<label><input type="radio" name="so_winner_team_id" value="' + t.id + '"><span>' + esc(t.city + ' ' + t.name) + '</span></label>';
      }).join('') + '</div></label>' +
      (tied && sug !== 'SO' ? '<p style="color:#fbbf24;margin:0">⚠ The score is tied. Choose Shootout and the winner, or record the deciding goal first.</p>' : '') +
      '<p class="small" style="color:#94a3b8;margin:0">Ending the game stops the clock, publishes the final everywhere and updates standings, stats and goalie decisions.</p>';
    openDlg('End game', null, body, function (fd) {
      var ft = fd.get('final_type') || 'REG';
      var so = Number(fd.get('so_winner_team_id')) || null;
      if (ft === 'SO' && !so) throw new Error('Pick the shootout winner');
      if (ft !== 'SO' && g.home_score === g.away_score) throw new Error('The score is tied — a winner is needed (or choose Shootout)');
      send('/final', { final_type: ft, so_winner_team_id: so });
      toast('Final! Pick the three stars in Game info.', true);
      setTab('info');
    }, '🏁 Make it final');
  }

  function setClockDialog() {
    var g = state.game;
    if (g.clockRunning) clockAction('stop');
    var body = '<label>Time remaining in the ' + esc(periodLabel(g.period)) + '<input type="text" name="clock" value="' + mmss(Math.ceil(remainingNow())) + '" inputmode="numeric" required style="font-size:32px;text-align:center"></label>' +
      '<p class="small" style="color:#94a3b8;margin:0">Type 1234 or 12:34. Use this to match the arena clock.</p>';
    openDlg('Set clock', null, body, function (fd) {
      var t = parseTime(fd.get('clock'));
      if (t == null || t > g.periodLength) throw new Error('Enter a time up to ' + mmss(g.periodLength));
      clockAction('set', t);
    }, 'Set clock');
  }

  // -------------------------------------------------------------- events
  function setTab(t) {
    tab = t;
    dirty = false;
    localStorage.setItem('hw-sk-tab', t);
    renderTabs();
    document.getElementById('sk-panel').innerHTML = panelHtml();
  }

  document.addEventListener('click', function (e) {
    var tb = e.target.closest('#sk-tabs [data-tab]');
    if (tb) return setTab(tb.getAttribute('data-tab'));
    var b = e.target.closest('[data-act]');
    if (!b || !state || b.disabled) return;
    if (dlg.contains(b)) return;
    var act = b.getAttribute('data-act');
    var teamId = Number(b.getAttribute('data-team'));
    var g = state.game;
    switch (act) {
      case 'start-game':
        if (confirm('Start the game? It will show as LIVE on the website.')) send('/start', {});
        break;
      case 'clock-toggle': clockAction(g.clockRunning ? 'stop' : 'start'); break;
      case 'set-clock': setClockDialog(); break;
      case 'end-period':
        if (confirm('End the ' + periodLabel(g.period) + ' period?')) clockAction('end-period');
        break;
      case 'next-period': clockAction('next-period'); break;
      case 'prev-period':
        if (g.period > 1 && confirm('Go back to the ' + periodLabel(g.period - 1) + '? The clock resets to the full period length.')) clockAction('prev-period');
        break;
      case 'goal': goalDialog(teamId); break;
      case 'penalty': penaltyDialog(teamId); break;
      case 'goalie': goalieDialog(teamId); break;
      case 'pull': {
        var cg = currentGoalie(teamId);
        var pulled = cg && !cg.player_id;
        var back = lastRealGoalie(teamId);
        if (pulled && !back) return goalieDialog(teamId);
        send('/events', { type: 'goalie', team_id: teamId, period: g.period || 1, elapsed: elapsedNow(), player_id: pulled ? back : null });
        toast(pulled ? 'Goalie back in net' : 'Goalie pulled — extra attacker', true);
        break;
      }
      case 'shot': {
        var d = Number(b.getAttribute('data-d'));
        if (trackShooters) { shooterDialog(teamId, d); break; }
        send('/shots', { team_id: teamId, period: g.period || 1, delta: d });
        if (navigator.vibrate) navigator.vibrate(15);
        break;
      }
      case 'final': finalDialog(); break;
      case 'reopen':
        if (confirm('Reopen this game? It will show as live again until you end it.')) send('/reopen', {});
        break;
      case 'edit': {
        var ev = state.events.filter(function (x) { return String(x.id) === b.getAttribute('data-id'); })[0];
        if (!ev) return;
        if (ev.type === 'goal') goalDialog(ev.team_id, ev);
        else if (ev.type === 'penalty') penaltyDialog(ev.team_id, ev);
        else goalieDialog(ev.team_id, ev);
        break;
      }
      case 'del': {
        var ev2 = state.events.filter(function (x) { return String(x.id) === b.getAttribute('data-id'); })[0];
        if (ev2 && confirm('Delete this ' + ev2.type + '?')) send('/events/' + ev2.id + '/delete', {});
        break;
      }
      case 'lu-all': {
        var f = b.closest('form');
        var t = teamById(f.getAttribute('data-team'));
        f.querySelectorAll('input[name=p]').forEach(function (cb) {
          var p = player(cb.value);
          cb.checked = !!p && t.roster.some(function (r) { return r.id === p.id && r.status === 'active' && !r.susp; });
        });
        dirty = true;
        break;
      }
    }
  });

  document.addEventListener('input', function (e) { if (e.target.closest('#sk-panel form')) dirty = true; });
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.hasAttribute && t.hasAttribute('data-timemode')) {
      timeMode = t.value;
      localStorage.setItem('hw-sk-timemode', timeMode);
      return;
    }
    if (t.hasAttribute && t.hasAttribute('data-shooters')) {
      trackShooters = t.checked;
      localStorage.setItem('hw-sk-shooters', trackShooters ? '1' : '0');
      toast(trackShooters ? 'Shooter tracking on: + now asks who shot' : 'Shooter tracking off', true);
      return;
    }
    if (t.hasAttribute && t.hasAttribute('data-pstat')) {
      var field = t.getAttribute('data-pstat');
      var body = { player_id: Number(t.getAttribute('data-pid')) };
      if (field === 'shots') body.shots = t.value === '' ? null : Math.max(0, Math.round(Number(t.value) || 0));
      else {
        var sec = t.value.trim() === '' ? null : parseTime(t.value);
        if (t.value.trim() !== '' && sec == null) { toast('Time on ice looks like 18:32'); return; }
        body.toi = sec;
      }
      send('/pstats', body);
      return;
    }
    if (t.hasAttribute && t.hasAttribute('data-shots')) {
      var parts = t.getAttribute('data-shots').split(':');
      send('/shots', { team_id: Number(parts[0]), period: Number(parts[1]), shots: Math.max(0, Number(t.value) || 0) });
      dirty = false;
      return;
    }
    if (t.hasAttribute && t.hasAttribute('data-starter')) {
      send('/starter', { team_id: Number(t.getAttribute('data-starter')), player_id: Number(t.value) || null });
      dirty = false;
    }
  });
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f === dlgForm) return;
    var kind = f.getAttribute('data-form');
    if (!kind) return;
    e.preventDefault();
    var fd = new FormData(f);
    if (kind === 'lineup') {
      var luTeam = teamById(f.getAttribute('data-team'));
      var picked = fd.getAll('p').map(Number);
      var susp = luTeam.roster.filter(function (r) { return r.susp && picked.indexOf(r.id) >= 0; });
      if (susp.length && !confirm(susp.map(function (r) { return r.first + ' ' + r.last; }).join(', ') + (susp.length === 1 ? ' is' : ' are') + ' suspended for this game. Dress anyway?')) return;
      send('/lineup', { team_id: Number(f.getAttribute('data-team')), player_ids: picked });
      toast('Lineup saved', true);
    } else if (kind === 'toi-paste') {
      var team = teamById(f.getAttribute('data-team'));
      var n = 0, bad = [];
      String(fd.get('lines') || '').split(/\n+/).forEach(function (line) {
        line = line.trim();
        if (!line) return;
        var m = line.match(/^#?(\d{1,3})\D+?(\d{1,2}[:.]\d{2}|\d{3,4})\s*$/);
        var p = m && team.roster.filter(function (r) { return String(r.number) === m[1]; })[0];
        var sec = m && parseTime(m[2]);
        if (!p || sec == null) { bad.push(line); return; }
        send('/pstats', { player_id: p.id, toi: sec });
        n++;
      });
      toast('Time on ice saved for ' + n + ' player' + (n === 1 ? '' : 's') + (bad.length ? ' — not understood: ' + bad.slice(0, 3).join(' | ') : ''), !bad.length);
    } else if (kind === 'meta') {
      send('/meta', {
        star1_id: Number(fd.get('star1_id')) || null, star2_id: Number(fd.get('star2_id')) || null, star3_id: Number(fd.get('star3_id')) || null,
        attendance: fd.get('attendance') === '' ? null : Number(fd.get('attendance')), officials: fd.get('officials'), notes: fd.get('notes'),
      });
      toast('Game info saved', true);
    }
    dirty = false;
  });
  document.addEventListener('keydown', function (e) {
    if (!state || dlg.open) return;
    var tag = (e.target.tagName || '').toLowerCase();
    if (['input', 'select', 'textarea'].indexOf(tag) >= 0) return;
    if (e.code === 'Space' && state.game.status === 'live' && !state.game.intermission) {
      e.preventDefault();
      clockAction(state.game.clockRunning ? 'stop' : 'start');
    }
  });
  window.addEventListener('beforeunload', function (e) {
    if (queue.length) { e.preventDefault(); e.returnValue = ''; }
  });
  window.addEventListener('online', flush);

  // -------------------------------------------------------------- connection + stream
  function updateConn() {
    var c = document.getElementById('conn');
    var t = document.getElementById('conn-t');
    if (!c) return;
    c.classList.toggle('off', !online || !streamUp);
    if (!online) t.textContent = 'Offline' + (queue.length ? ' · ' + queue.length + ' change' + (queue.length === 1 ? '' : 's') + ' saved on this device' : '');
    else if (queue.length) t.textContent = 'Syncing ' + queue.length + '…';
    else if (!streamUp) t.textContent = 'Reconnecting…';
    else t.textContent = 'Live · synced';
  }
  var refreshTimer = null;
  function connectStream() {
    if (!window.EventSource) return;
    var es = new EventSource('/api/live?games=' + GAME);
    es.addEventListener('open', function () { streamUp = true; updateConn(); refresh(); flush(); });
    es.addEventListener('error', function () { streamUp = false; updateConn(); });
    es.addEventListener('game', function () {
      if (flushing || queue.length) return; // our own POST responses carry the fresh state
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(function () { if (!dlg.open) refresh(); else refreshTimer = setTimeout(refresh, 1500); }, 250);
    });
  }

  // keep a tablet's screen awake while scoring
  function wake() {
    try { if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(function () {}); } catch (e) { /* unsupported */ }
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') { wake(); refresh(); } });

  refresh().then(function () { flush(); });
  connectStream();
  wake();
})();
