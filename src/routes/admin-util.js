'use strict';
// Small helpers shared by the admin route files.
const multer = require('multer');

function forbid(msg) { const e = new Error(msg || 'You do not have permission to do that.'); e.status = 403; return e; }
function notFound() { const e = new Error('Not found'); e.status = 404; return e; }
function back(res, url, msg, isErr) { res.redirect(`${url}${url.includes('?') ? '&' : '?'}${isErr ? 'err' : 'ok'}=${encodeURIComponent(msg)}`); }
const str = v => (v == null ? '' : String(v).trim());
const nul = v => (str(v) === '' ? null : str(v));
const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } });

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
