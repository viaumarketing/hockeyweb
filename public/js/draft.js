// Live draft board: listens for draft updates and refreshes the board, runs the pick clock,
// and in a team's draft room turns the pick buttons on only when it's that team's turn.
(function () {
  'use strict';
  var root = document.querySelector('[data-draft-live]');
  if (!root) return;
  var id = root.getAttribute('data-draft-live');
  var src = root.getAttribute('data-fragment');
  var myTeam = root.getAttribute('data-my-team') || '';
  var isAdmin = root.getAttribute('data-admin') === '1';
  var view = root.getAttribute('data-view') || 'round';
  var wasMine = null;

  function mmss(s) {
    s = Math.max(0, Math.ceil(s));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  function tick() {
    document.querySelectorAll('[data-countdown]').forEach(function (el) {
      var rem = parseFloat(el.getAttribute('data-remaining'));
      if (isNaN(rem)) return;
      if (!el._t0) el._t0 = Date.now();
      var left = el.getAttribute('data-run') === '1' ? rem - (Date.now() - el._t0) / 1000 : rem;
      el.textContent = left <= 0 ? "Time's up" : mmss(left);
      el.classList.toggle('low', left > 0 && left <= 30);
      el.classList.toggle('out', left <= 0);
    });
  }

  function board() { return root.querySelector('[data-draft-board]'); }

  var LABELS = { setup: 'Not started', paused: 'Paused', complete: 'Complete' };
  function sync() {
    var b = board();
    if (!b) return;
    var status = b.getAttribute('data-status');
    document.querySelectorAll('[data-draft-made]').forEach(function (el) { el.textContent = b.getAttribute('data-made'); });
    document.querySelectorAll('[data-draft-state]').forEach(function (el) {
      if (el.getAttribute('data-was') === status) return;
      el.setAttribute('data-was', status);
      el.innerHTML = status === 'live' ? '<span class="live-dot"></span> Live now' : (LABELS[status] || status);
    });
    if (!root.hasAttribute('data-room')) return;
    var live = b.getAttribute('data-status') === 'live';
    var paused = b.getAttribute('data-status') === 'paused';
    var cur = b.getAttribute('data-current');
    var mine = live && !!myTeam && b.getAttribute('data-current-team') === myTeam;
    var canPick = !!cur && (mine || (isAdmin && (live || paused)));
    root.classList.toggle('my-turn', mine);
    document.querySelectorAll('[data-pick-form]').forEach(function (f) {
      var inp = f.querySelector('input[name=pick_id]');
      if (inp) inp.value = cur || '';
      f.querySelectorAll('button').forEach(function (btn) { btn.disabled = !canPick; });
    });
    var taken = {};
    (b.getAttribute('data-taken') || '').split(',').forEach(function (x) { if (x) taken[x] = 1; });
    var players = {};
    (b.getAttribute('data-players') || '').split(',').forEach(function (x) { if (x) players[x] = 1; });
    document.querySelectorAll('[data-prospect]').forEach(function (row) {
      row.classList.toggle('taken', !!taken[row.getAttribute('data-prospect')] || !!players[row.getAttribute('data-player') || '-']);
    });
    var note = document.querySelector('[data-turn-note]');
    if (note) {
      note.textContent = mine ? "You're on the clock. Make your pick below."
        : isAdmin && cur ? 'You can enter the pick for the team on the clock.'
        : live ? 'Waiting for your turn. The buttons turn on when you are on the clock.'
        : paused ? 'The draft is paused.' : b.getAttribute('data-status') === 'complete' ? 'The draft is complete.' : 'The draft has not started yet.';
    }
    if (mine && wasMine === false) {
      try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) { /* ignore */ }
      document.title = "⏱ You're on the clock! " + document.title.replace(/^⏱ You're on the clock! /, '');
    } else if (!mine) {
      document.title = document.title.replace(/^⏱ You're on the clock! /, '');
    }
    wasMine = mine;
  }

  var busy = false, again = false;
  function refresh() {
    if (busy) { again = true; return; }
    busy = true;
    var url = src + (src.indexOf('?') >= 0 ? '&' : '?') + 'fragment=board&view=' + encodeURIComponent(view);
    fetch(url, { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : null; }).then(function (html) {
      if (!html) return;
      var old = board();
      var tmp = document.createElement('div');
      tmp.innerHTML = html.trim();
      var nb = tmp.firstElementChild;
      if (!nb) return;
      var prevLast = old ? old.getAttribute('data-last') : '';
      if (old) old.replaceWith(nb); else root.appendChild(nb);
      if (nb.getAttribute('data-last') && nb.getAttribute('data-last') !== prevLast) {
        var lp = nb.querySelector('[data-last-pick]');
        if (lp) lp.classList.add('flash');
      }
      sync();
      tick();
    }).catch(function () { /* try again on the next update */ }).then(function () {
      busy = false;
      if (again) { again = false; refresh(); }
    });
  }

  var es;
  function connect() {
    if (!window.EventSource) return;
    es = new EventSource('/api/live?draft=' + encodeURIComponent(id));
    es.addEventListener('draft', function () { refresh(); });
    es.addEventListener('open', function () { refresh(); });
  }
  connect();
  // safety net in case an update is missed (e.g. a laptop waking from sleep)
  setInterval(refresh, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
  setInterval(tick, 250);
  sync();
  tick();

  // room: quick filter for the prospect list
  var filter = document.querySelector('[data-prospect-filter]');
  if (filter) {
    filter.addEventListener('input', function () {
      var q = filter.value.trim().toLowerCase();
      document.querySelectorAll('[data-prospect]').forEach(function (row) {
        row.style.display = !q || row.textContent.toLowerCase().indexOf(q) >= 0 ? '' : 'none';
      });
    });
  }
  var hideTaken = document.querySelector('[data-hide-taken]');
  if (hideTaken) {
    var apply = function () { root.classList.toggle('hide-taken', hideTaken.checked); };
    hideTaken.addEventListener('change', apply);
    apply();
  }
})();
