/* HockeyWeb public site: navigation, tabs, sortable tables and LIVE scoring. */
(function () {
  'use strict';

  // ---------- navigation ----------
  // On a phone the menu opens under the header (wherever its bottom edge is: the scoreboard sits
  // above it at the top of the page), so the button that opened it stays there to close it.
  var tog = document.querySelector('[data-nav-toggle]');
  var nav = document.querySelector('[data-nav]');
  if (tog && nav) {
    var head = tog.closest('header');
    var setNav = function (o) {
      if (o && head) nav.style.top = Math.max(0, Math.round(head.getBoundingClientRect().bottom)) + 'px';
      nav.classList.toggle('open', o);
      tog.setAttribute('aria-expanded', String(o));
      tog.setAttribute('aria-label', o ? 'Close menu' : 'Menu');
      tog.textContent = o ? '\u2715' : '\u2630';
      document.body.style.overflow = o ? 'hidden' : '';
    };
    tog.addEventListener('click', function () { setNav(!nav.classList.contains('open')); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && nav.classList.contains('open')) { setNav(false); tog.focus(); }
    });
    window.addEventListener('resize', function () { if (nav.classList.contains('open') && window.innerWidth > 900) setNav(false); });
  }
  // the scores page's date strip scrolls on a phone: it opens with the chosen day in the middle
  document.querySelectorAll('.datestrip').forEach(function (strip) {
    var on = strip.querySelector('a.on');
    if (!on || strip.scrollWidth <= strip.clientWidth) return;
    strip.scrollLeft += on.getBoundingClientRect().left - strip.getBoundingClientRect().left - (strip.clientWidth - on.offsetWidth) / 2;
  });
  document.querySelectorAll('[data-menu] > button').forEach(function (b) {
    b.addEventListener('click', function (e) {
      var li = b.parentElement;
      var o = li.classList.toggle('open');
      b.setAttribute('aria-expanded', String(o));
      e.stopPropagation();
    });
  });
  document.addEventListener('click', function (e) {
    document.querySelectorAll('[data-menu].open').forEach(function (li) { if (!li.contains(e.target)) li.classList.remove('open'); });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') document.querySelectorAll('[data-menu].open').forEach(function (li) { li.classList.remove('open'); });
  });

  // ---------- tabs ----------
  var selectedTabs = {};
  function initTabs(root) {
    root.querySelectorAll('[data-tabs]').forEach(function (tabs, i) {
      var scope = tabs.parentElement;
      var btns = tabs.querySelectorAll('[data-tab]');
      function select(key) {
        btns.forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === key)); });
        scope.querySelectorAll('[data-panel]').forEach(function (p) {
          if (p.parentElement === scope) p.hidden = p.dataset.panel !== key;
        });
        selectedTabs[i] = key;
      }
      btns.forEach(function (btn) { btn.addEventListener('click', function () { select(btn.dataset.tab); }); });
      if (selectedTabs[i]) select(selectedTabs[i]);
    });
  }

  // ---------- sortable tables ----------
  function cellVal(td, type) {
    var t = (td ? td.textContent : '').trim();
    if (type === 's') return t.toLowerCase();
    var n = parseFloat(t.replace(/[^0-9.+\-]/g, ''));
    return isNaN(n) ? -Infinity : n;
  }
  function initSort(root) {
    root.querySelectorAll('table[data-sortable]').forEach(function (tbl) {
      tbl.querySelectorAll('th[data-sort]').forEach(function (th) {
        th.tabIndex = 0;
        th.title = th.title || 'Sort by ' + th.textContent.trim();
        th.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); th.click(); }
        });
        th.addEventListener('click', function () {
          var idx = Array.prototype.indexOf.call(th.parentElement.children, th);
          var type = th.dataset.sort;
          var dir = th.dataset.dir ? (th.dataset.dir === 'desc' ? 'asc' : 'desc') : (type === 's' ? 'asc' : 'desc');
          var tb = tbl.tBodies[0];
          var rows = Array.prototype.slice.call(tb.rows);
          rows.sort(function (a, b) {
            var x = cellVal(a.cells[idx], type), y = cellVal(b.cells[idx], type);
            var c = x < y ? -1 : x > y ? 1 : 0;
            return dir === 'asc' ? c : -c;
          });
          tbl.querySelectorAll('th').forEach(function (x) { x.classList.remove('sorted'); x.removeAttribute('aria-sort'); if (x !== th) delete x.dataset.dir; });
          th.classList.add('sorted');
          th.dataset.dir = dir;
          th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : 'descending');
          rows.forEach(function (r, i) {
            Array.prototype.forEach.call(r.cells, function (c, ci) { c.classList.toggle('sorted', ci === idx); });
            var rk = r.querySelector('td.rank');
            if (rk) rk.textContent = String(i + 1);
            r.classList.remove('cut');
            tb.appendChild(r);
          });
        });
      });
    });
  }

  initTabs(document);
  initSort(document);

  // ---------- schedules open at today ----------
  // A season's schedule starts months back: jump to today's games (or the next ones), unless the
  // address names a place on the page. Done again once fonts and logos have loaded, unless the
  // visitor has scrolled by then.
  var jump = document.querySelector('[data-jump]');
  if (jump && !location.hash && jump.offsetParent !== null) {
    var root = document.documentElement, moved = false;
    var go = function () {
      if (moved) return;
      var was = root.style.scrollBehavior;
      root.style.scrollBehavior = 'auto';
      jump.scrollIntoView({ block: jump.tagName === 'TR' ? 'center' : 'start' });
      root.style.scrollBehavior = was;
    };
    ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(function (ev) { window.addEventListener(ev, function () { moved = true; }, { passive: true }); });
    go();
    window.addEventListener('load', go);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(go);
  }

  // ---------- the scoreboard strip starts at today ----------
  document.querySelectorAll('[data-ticker]').forEach(function (track) {
    var mark = track.querySelector('[data-tk-today]');
    if (mark) track.scrollLeft = mark.offsetLeft - track.offsetLeft;
  });

  // ---------- countdown (team sites) ----------
  document.querySelectorAll('[data-countdown]').forEach(function (el) {
    var target = Number(el.dataset.countdown);
    function upd() {
      var d = Math.max(0, Math.floor((target - Date.now()) / 1000));
      var parts = [Math.floor(d / 86400), Math.floor(d % 86400 / 3600), Math.floor(d % 3600 / 60), d % 60];
      el.querySelectorAll('b').forEach(function (b, i) { b.textContent = String(parts[i]).padStart(2, '0'); });
    }
    upd();
    setInterval(upd, 1000);
  });

  // ---------- print (game sheets) ----------
  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('[data-print]')) window.print();
  });

  // ---------- forms sent once ----------
  // form[data-once]: a second press while the first is on its way (a double click) isn't sent. The
  // page the first one opens shows something once (backup codes), or uses up a sign-in code.
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || !f.hasAttribute || !f.hasAttribute('data-once')) return;
    if (f.hasAttribute('data-sent')) { e.preventDefault(); return; }
    f.setAttribute('data-sent', '');
  });
  // back on the page with the browser's back button: it can be sent again
  window.addEventListener('pageshow', function () {
    document.querySelectorAll('form[data-sent]').forEach(function (f) { f.removeAttribute('data-sent'); });
  });

  // ---------- file uploads (league office) ----------
  // A file that's too big is caught before the form is sent, so nothing typed is lost.
  document.addEventListener('change', function (e) {
    var el = e.target;
    if (!el || el.type !== 'file' || !el.files || !el.files[0]) return;
    var limit = /image/.test(el.accept || '') ? 5 : 2, f = el.files[0];
    if (f.size > limit * 1048576) {
      window.alert('"' + f.name + '" is ' + (f.size / 1048576).toFixed(1) + ' MB. The limit is ' + limit + ' MB: pick a smaller file.');
      el.value = '';
    }
  });

  // ---------- LIVE scoring ----------
  var state = {};
  function mmss(s) { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function remaining(st) {
    var r = st.clock.remaining;
    if (r == null) return null;
    if (st.clock.running) r = Math.max(0, r - Math.floor((Date.now() - st._rx) / 1000));
    return r;
  }
  function statusText(st) {
    if (st.status === 'final') return st.finalType && st.finalType !== 'REG' ? 'Final/' + st.finalType : 'Final';
    if (st.status === 'live') {
      if (st.intermission) return 'End ' + st.periodLabel;
      var r = remaining(st);
      return (st.periodLabel || '1st') + (r != null ? ' ' + mmss(r) : '');
    }
    if (st.status === 'postponed') return 'Postponed';
    if (st.status === 'cancelled') return 'Cancelled';
    return st.timeText;
  }
  function setText(el, v) {
    v = String(v);
    if (el.textContent !== v) { el.textContent = v; return true; }
    return false;
  }
  function flash(el) {
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  }
  function render(st, animate) {
    var started = st.status === 'live' || st.status === 'final';
    document.querySelectorAll('[data-game="' + st.id + '"]').forEach(function (card) {
      if (card.classList.contains('tk') || card.classList.contains('game-card')) card.classList.toggle('is-live', st.status === 'live');
      card.querySelectorAll('[data-f="status"]').forEach(function (e) { setText(e, statusText(st)); });
      if (!started) return;
      card.querySelectorAll('[data-f="home"]').forEach(function (e) { if (setText(e, st.home.score) && animate) flash(e); });
      card.querySelectorAll('[data-f="away"]').forEach(function (e) { if (setText(e, st.away.score) && animate) flash(e); });
      card.querySelectorAll('[data-f="hsog"]').forEach(function (e) { setText(e, st.home.shots); });
      card.querySelectorAll('[data-f="asog"]').forEach(function (e) { setText(e, st.away.shots); });
    });
  }
  function tick() {
    Object.keys(state).forEach(function (id) {
      var st = state[id];
      if (st.status !== 'live' || !st.clock.running) return;
      document.querySelectorAll('[data-game="' + id + '"] [data-f="status"]').forEach(function (e) { setText(e, statusText(st)); });
    });
  }
  setInterval(tick, 1000);

  function toast(st) {
    var lg = st.lastGoal;
    if (!lg) return;
    var el = document.createElement('a');
    el.className = 'goal-toast';
    el.href = (document.querySelector('[data-game-page]') ? location.pathname : '/games/' + st.id);
    el.innerHTML = '<span class="gt-b">Goal!</span><span class="gt-t"><b>' + esc(lg.team) + '</b> · ' + esc(lg.scorer) + (lg.strength && lg.strength !== 'EV' ? ' (' + esc(lg.strength) + ')' : '') +
      '<br><small>' + esc(st.away.abbr) + ' ' + st.away.score + ' – ' + st.home.score + ' ' + esc(st.home.abbr) + ' · ' + esc(lg.period) + '</small></span>';
    document.body.appendChild(el);
    setTimeout(function () { el.classList.add('show'); }, 20);
    setTimeout(function () { el.classList.remove('show'); setTimeout(function () { el.remove(); }, 400); }, 6000);
  }

  var page = document.querySelector('[data-game-page]');
  var refreshTimer = null;
  function refreshFragment() {
    if (!page) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () {
      fetch(page.dataset.fragmentUrl, { headers: { 'X-Requested-With': 'fetch' } })
        .then(function (r) { return r.ok ? r.text() : null; })
        .then(function (html) {
          if (!html) return;
          // the score panel and the box score are swapped one by one; the video between them stays
          var t = document.createElement('div');
          t.innerHTML = html;
          var parts = t.querySelectorAll('[data-part]');
          if (!parts.length) page.innerHTML = html;
          [].forEach.call(parts, function (np) {
            var cur = page.querySelector('[data-part="' + np.getAttribute('data-part') + '"]');
            if (cur) cur.parentNode.replaceChild(np, cur);
          });
          initTabs(page);
          initSort(page);
          Object.keys(state).forEach(function (id) { render(state[id]); });
        });
    }, 350);
  }

  // ---------- the game's video ----------
  // Loaded again when the camera starts or stops, the game starts or ends, or a replay is ready;
  // swapped only when it changed, so a video that's playing goes on.
  var vbox = document.querySelector('[data-video]'), vBusy = false;
  function reloadVideo() {
    if (!vbox || vBusy || !window.fetch) return;
    vBusy = true;
    fetch(vbox.getAttribute('data-video-url') + location.search, { headers: { 'X-Requested-With': 'fetch' }, credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.text() : null; })
      .then(function (html) {
        vBusy = false;
        if (!html) return;
        var t = document.createElement('div');
        t.innerHTML = html;
        var nv = t.querySelector('[data-video]');
        if (!nv) return;
        if (nv.getAttribute('data-video-key') === vbox.getAttribute('data-video-key')) { vbox.setAttribute('data-video-status', nv.getAttribute('data-video-status')); return; }
        vbox.parentNode.replaceChild(nv, vbox);
        vbox = nv;
      }, function () { vBusy = false; });
  }
  if (vbox) {
    // without live updates (or if one is missed), look again now and then while waiting for video
    setInterval(function () {
      var k = vbox.getAttribute('data-video-key') || '', s = vbox.getAttribute('data-video-status');
      if (document.hidden || /^(live|replay)/.test(k) || (k.indexOf('none') === 0 && /final|cancelled|postponed/.test(s))) return;
      reloadVideo();
    }, 90000);
  }

  var ids = {};
  document.querySelectorAll('[data-game]').forEach(function (e) { ids[e.dataset.game] = 1; });
  var list = Object.keys(ids).slice(0, 100);
  if (list.length && window.EventSource && window.fetch) {
    var q = list.join(',');
    fetch('/api/live/state?ids=' + q).then(function (r) { return r.json(); }).then(function (arr) {
      arr.forEach(function (st) { st._rx = Date.now(); state[st.id] = st; render(st); });
    }).catch(function () {});
    var es = new EventSource('/api/live?games=' + q);
    es.addEventListener('game', function (e) {
      var st = JSON.parse(e.data);
      st._rx = Date.now();
      state[st.id] = st;
      render(st, true);
      if (st.event && st.event.kind === 'goal') toast(st);
      if (page && String(st.id) === page.dataset.gamePage) refreshFragment();
      if (vbox && String(st.id) === vbox.getAttribute('data-video') && st.status !== vbox.getAttribute('data-video-status')) reloadVideo();
    });
    es.addEventListener('video', function (e) {
      var d = JSON.parse(e.data);
      if (vbox && String(d.id) === vbox.getAttribute('data-video')) reloadVideo();
    });
  }
})();
