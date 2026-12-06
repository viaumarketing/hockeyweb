'use strict';
// Small helpers shared by the admin route files.
const multer = require('multer');
const history = require('../lib/history');

function forbid(msg) { const e = new Error(msg || 'You do not have permission to do that.'); e.status = 403; return e; }
function notFound() { const e = new Error('Not found'); e.status = 404; return e; }
// The message for the next page goes in a cookie it reads once, not in the address, so a link
// can't put words on the league office's pages.
function back(res, url, msg, isErr) {
  res.append('Set-Cookie', `hw_flash=${encodeURIComponent((isErr ? 'e' : 'o') + String(msg).slice(0, 600))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=120`);
  res.redirect(url);
}
const str = v => (v == null ? '' : String(v).trim());
const nul = v => (str(v) === '' ? null : str(v));
const csvFiles = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } });
// next() bound: what an import saves is still the user's in the change history
const csvUpload = { single: field => (req, res, next) => csvFiles.single(field)(req, res, history.bind(next)) };

// Run an action; on a user error (4xx) go back with the message instead of an error page.
function attempt(res, url, fn) {
  try {
    return fn();
  } catch (e) {
    if (e.status && e.status < 500) { back(res, url, e.message, true); return undefined; }
    throw e;
  }
}

module.exports = { forbid, notFound, back, str, nul, csvUpload, attempt };
