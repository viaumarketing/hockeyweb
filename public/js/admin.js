/* League office pages: small helpers shared by the forms (ES5, no build step). */
(function () {
  'use strict';
  var each = function (list, fn) { Array.prototype.forEach.call(list, fn); };
  var hasErr = !!document.querySelector('.alert-err');

  // ---------- a refused save keeps what was typed ----------
  // Each post remembers its form's fields for a moment. When the next page shows an error, the
  // same form gets them back, so nothing has to be typed again. Passwords and files are never kept.
  var KEY = 'hw-form';
  var posts = function () { return Array.prototype.filter.call(document.forms, function (f) { return (f.getAttribute('method') || '').toLowerCase() === 'post'; }); };
  try {
    var saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    sessionStorage.removeItem(KEY);
    if (saved && hasErr && saved.p === location.pathname && Date.now() - saved.t < 10 * 60 * 1000) {
      var f = posts()[saved.i];
      if (f && (f.getAttribute('action') || '') === saved.a) restore(f, saved.v);
    }
  } catch (e) { /* storage off: nothing to restore */ }
  function restore(f, vals) {
    var used = {};
    vals.forEach(function (x) {
      var els = Array.prototype.filter.call(f.elements, function (el) { return el.name === x[0]; });
      if (x.length === 3) {   // checkbox or radio: [name, value, checked]
        each(els, function (el) { if (el.value === x[1]) el.checked = x[2]; });
        return;
      }
      var n = used[x[0]] || 0, el = els.filter(function (e) { return e.type !== 'checkbox' && e.type !== 'radio'; })[n];
      used[x[0]] = n + 1;
      if (!el) return;
      if (el.multiple && x[1] instanceof Array) each(el.options, function (o) { o.selected = x[1].indexOf(o.value) >= 0; });
      else el.value = x[1];
    });
  }
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || (f.getAttribute('method') || '').toLowerCase() !== 'post') return;
    var vals = [];
    each(f.elements, function (el) {
      var t = (el.type || '').toLowerCase();
      if (!el.name || el.disabled || /^(password|file|hidden|submit|button|reset)$/.test(t) || /password/i.test(el.name)) return;
      if (t === 'checkbox' || t === 'radio') vals.push([el.name, el.value, el.checked]);
      else if (el.multiple) vals.push([el.name, Array.prototype.filter.call(el.options, function (o) { return o.selected; }).map(function (o) { return o.value; })]);
      else vals.push([el.name, el.value]);
    });
    try { sessionStorage.setItem(KEY, JSON.stringify({ t: Date.now(), p: location.pathname, i: posts().indexOf(f), a: f.getAttribute('action') || '', v: vals })); } catch (e2) { /* full or off */ }
  });

  // ---------- unsaved changes ----------
  // form[data-guard]: say when there are changes not saved yet, and ask before leaving the page.
  each(document.querySelectorAll('form[data-guard]'), function (f) {
    var dirty = false;
    var fields = function () { return f.id ? document.querySelectorAll('[form="' + f.id + '"]') : f.elements; };
    var mark = function () {
      dirty = true;
      each(document.querySelectorAll('.dirty-note'), function (n) { n.hidden = false; });
    };
    each(fields(), function (el) { el.addEventListener('change', mark); el.addEventListener('input', mark); });
    f.addEventListener('submit', function () { dirty = false; });
    window.addEventListener('beforeunload', function (e) {
      if (!dirty) return;
      e.preventDefault();
      e.returnValue = '';
    });
    // the remove buttons save the page too, so they don't count as leaving it
    each(document.querySelectorAll('button[form="' + f.id + '"]'), function (b) { b.addEventListener('click', function () { setTimeout(function () { dirty = false; }, 0); }); });
  });

  // ---------- find a player already in the system ----------
  each(document.querySelectorAll('[data-player-search]'), function (inp) {
    var form = inp.form, list = inp.parentNode.querySelector('.ac-list'), hidden = form.querySelector('[data-player-id]');
    var picked = form.querySelector('.ac-picked'), go = form.querySelector('[data-needs-player]');
    var timer = null, items = [], active = -1, seq = 0;
    var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    function choose(p) {
      hidden.value = p.id;
      inp.value = p.name;
      picked.hidden = false;
      picked.textContent = 'Adding ' + p.name + (p.pos ? ', ' + p.pos : '') + (p.born ? ', born ' + p.born : '') + (p.team ? ' (now with ' + p.team + ')' : p.last ? ' (last with ' + p.last + ')' : '');
      if (go) go.disabled = false;
      close();
    }
    function close() { list.hidden = true; active = -1; }
    function render() {
      if (!items.length) { list.innerHTML = '<div class="ac-empty">Nobody by that name yet: add them as a new player below.</div>'; list.hidden = false; return; }
      list.innerHTML = items.map(function (p, i) {
        var note = p.here ? 'already on this roster' : p.team ? 'now with ' + p.team : p.last ? 'last with ' + p.last : 'no team yet';
        return '<button type="button" role="option" class="ac-item' + (i === active ? ' on' : '') + '" data-i="' + i + '"' + (p.here ? ' disabled' : '') + '><b>' + esc(p.name) + '</b> <span>' + esc([p.pos, p.born, p.hometown].filter(Boolean).join(' · ')) + '</span><em>' + esc(note) + '</em></button>';
      }).join('');
      list.hidden = false;
    }
    inp.addEventListener('input', function () {
      hidden.value = '';
      picked.hidden = true;
      if (go) go.disabled = true;
      clearTimeout(timer);
      var q = inp.value.trim();
      if (q.length < 2) { close(); return; }
      timer = setTimeout(function () {
        var mine = ++seq;
        fetch(inp.getAttribute('data-player-search') + '&q=' + encodeURIComponent(q), { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
          .then(function (r) { return r.json(); })
          .then(function (rows) { if (mine !== seq) return; items = rows; active = -1; render(); })
          .catch(function () { /* offline: the new-player form still works */ });
      }, 180);
    });
    list.addEventListener('click', function (e) {
      var b = e.target.closest('.ac-item');
      if (b && !b.disabled) choose(items[Number(b.getAttribute('data-i'))]);
    });
    inp.addEventListener('keydown', function (e) {
      if (list.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        var n = items.length, d = e.key === 'ArrowDown' ? 1 : -1;
        for (var k = 0; k < n; k++) { active = (active + d + n) % n; if (!items[active].here) break; }
        render();
      } else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(items[active]); }
      else if (e.key === 'Escape') close();
    });
    document.addEventListener('click', function (e) { if (!inp.parentNode.contains(e.target)) close(); });
  });

  // ---------- the schedule opens at today ----------
  // Done again once fonts and logos have loaded (rows above may grow), unless the page was scrolled by then.
  var today = document.querySelector('[data-today]');
  if (today && !location.hash) {
    var root = document.documentElement;
    var touched = false, go = function () {
      if (touched) return;
      var was = root.style.scrollBehavior;
      root.style.scrollBehavior = 'auto';   // a jump, not a long glide down the season
      today.scrollIntoView({ block: 'center' });
      root.style.scrollBehavior = was;
    };
    each(['wheel', 'touchstart', 'keydown', 'mousedown'], function (ev) { window.addEventListener(ev, function () { touched = true; }, { passive: true }); });
    go();
    window.addEventListener('load', go);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(go);
  }

  // ---------- the menu on a phone ----------
  var side = document.querySelector('[data-adm-side]');
  if (side) {
    var shut = function () { side.classList.remove('open'); document.body.classList.remove('adm-menu-open'); };
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') shut(); });
    document.addEventListener('click', function (e) {
      if (side.classList.contains('open') && !side.contains(e.target) && !e.target.closest('[data-adm-toggle]')) shut();
    });
    each(side.querySelectorAll('[data-adm-close]'), function (b) { b.addEventListener('click', shut); });
    each(document.querySelectorAll('[data-adm-toggle]'), function (b) {
      b.addEventListener('click', function () { document.body.classList.toggle('adm-menu-open', side.classList.contains('open')); });
    });
  }
})();

// Copy a camera's address or stream key (or backup codes); show a stream key that's hidden; print
document.addEventListener('click', function (e) {
  if (e.target.closest && e.target.closest('[data-print]')) { window.print(); return; }
  var b = e.target.closest && e.target.closest('[data-copy], [data-reveal]');
  if (!b) return;
  var box = b.parentNode;
  if (b.hasAttribute('data-reveal')) {
    var sec = box.querySelector('[data-secret]');
    if (!sec) return;
    sec.classList.toggle('shown');
    b.textContent = sec.classList.contains('shown') ? 'Hide' : 'Show';
    return;
  }
  var src = box.querySelector('[data-copy-src]');
  if (!src || !navigator.clipboard) return;
  navigator.clipboard.writeText(src.textContent.trim()).then(function () {
    b.textContent = 'Copied';
    setTimeout(function () { b.textContent = 'Copy'; }, 1500);
  }, function () { b.textContent = 'Select and copy it'; });
});
