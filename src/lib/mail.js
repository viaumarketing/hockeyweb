'use strict';
// Email. With RESEND_API_KEY set, mail goes out through Resend (resend.com) from MAIL_FROM; without
// it nothing is sent and each message waits in the league office's outbox (Office → Email), so
// sign-ups and password resets can be tried before a mail service is set up.
const { all, get, run: loud, quiet } = require('../db');
// the email log is read by no cached page: writing it leaves the data version alone
const run = (sql, ...p) => quiet(() => loud(sql, ...p));
const { getSettings } = require('./settings');

// RESEND_API_URL is for the tests, which use a stand-in on this machine
const API = () => process.env.RESEND_API_URL || 'https://api.resend.com/emails';
const KEEP_DAYS = 90;

const configured = () => !!process.env.RESEND_API_KEY;
const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
// replies go to the league's contact address, when it has one
const replyTo = () => { const c = String(getSettings().contact_email || '').trim(); return EMAIL.test(c) ? c : null; };
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// a display name for a From line: no quotes, angle brackets or line breaks
const displayName = v => String(v || '').replace(/["<>\r\n\\]/g, '').trim().slice(0, 80);

// "League <office@league.ca>": MAIL_FROM may be a whole From line or just the address (the league's
// name is put in front). Resend's own test address sends only to the Resend account's owner.
function fromLine() {
  const name = displayName(getSettings().league_name) || 'Hockey League';
  const v = String(process.env.MAIL_FROM || '').trim();
  if (/<[^<>\s@]+@[^<>\s@]+>$/.test(v)) return v;
  if (/^[^<>\s@]+@[^<>\s@]+$/.test(v)) return `"${name}" <${v}>`;
  return `"${name}" <onboarding@resend.dev>`;
}

// The start of every link in an email: the league's own address (Settings: Site URL), else the
// address Railway gives the site, else the address this request came to. The address a visitor's
// browser sent is trusted only when nothing else is known, so a forged one can't send a stranger's
// password link to another site.
function linkOrigin(req) {
  const s = getSettings();
  if (/^https?:\/\/[^/\s]+/i.test(s.site_url || '')) return s.site_url.trim().replace(/\/+$/, '');
  const rail = String(process.env.RAILWAY_PUBLIC_DOMAIN || '').trim().toLowerCase();
  if (/^[a-z0-9.-]+$/.test(rail)) return `https://${rail}`;
  return req ? `${req.protocol}://${req.get('host')}` : 'http://localhost:' + (process.env.PORT || 3000);
}

// One simple layout for every message: a heading, a few lines, an optional button, a footnote.
// Values are escaped here; callers pass plain text. sections: [{ title, items }], short lists under
// their own headings (the daily report). unsubscribe: the address of the page that stops this kind
// of email (alerts the reader asked for), linked at the bottom.
function compose({ heading, lines = [], sections = [], button, after = [], unsubscribe }) {
  const s = getSettings();
  const brand = /^#[0-9a-f]{3,8}$/i.test(s.primary_color || '') ? s.primary_color : '#0b1f3a';
  const accent = /^#[0-9a-f]{3,8}$/i.test(s.accent_color || '') ? s.accent_color : '#c8102e';
  const p = t => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#1e293b">${esc(t)}</p>`;
  const sec = x => `<h2 style="margin:22px 0 8px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:${brand}">${esc(x.title)}</h2>
<ul style="margin:0 0 6px;padding:0 0 0 20px">${x.items.map(i => `<li style="margin:0 0 8px;font-size:15px;line-height:1.5;color:#1e293b">${esc(i)}</li>`).join('')}</ul>`;
  const html = `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:${brand};color:#ffffff;padding:16px 24px;font-size:16px;font-weight:bold">${esc(s.league_name)}</td></tr>
<tr><td style="padding:26px 24px 10px">
<h1 style="margin:0 0 16px;font-size:22px;color:#0f172a">${esc(heading)}</h1>
${lines.map(p).join('\n')}
${sections.map(sec).join('\n')}
${button ? `<p style="margin:22px 0"><a href="${esc(button.url)}" style="display:inline-block;background:${accent};color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:8px">${esc(button.label)}</a></p>
<p style="margin:0 0 14px;font-size:12px;line-height:1.5;color:#64748b">If the button doesn't work, copy this address into your browser:<br><span style="word-break:break-all">${esc(button.url)}</span></p>` : ''}
${after.map(p).join('\n')}
</td></tr>
<tr><td style="padding:14px 24px 22px;font-size:12px;color:#94a3b8">${esc(s.league_name)}${s.contact_email ? ' · ' + esc(s.contact_email) : ''}${unsubscribe ? `<br>You get these emails because you turned them on in your account. <a href="${esc(unsubscribe)}" style="color:#64748b">Stop these emails</a>` : ''}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [heading, '', ...lines.flatMap(l => [l, '']), ...sections.flatMap(x => [x.title.toUpperCase(), ...x.items.map(i => `- ${i}`), '']), ...(button ? [`${button.label}: ${button.url}`, ''] : []), ...after.flatMap(l => [l, '']), '— ' + s.league_name,
    ...(unsubscribe ? ['', `You get these emails because you turned them on in your account. Stop them: ${unsubscribe}`] : [])].join('\n');
  return { html, text };
}

const pending = new Set();   // sends in flight (tests wait for them)

// Many emails at once (alerts) go out one after another, a little apart, inside the mail service's
// limit on how fast a site may send (2 a second at Resend)
const gap = () => Math.max(0, Number(process.env.MAIL_GAP_MS ?? 550) || 0);
let line = Promise.resolve();
function inLine(fn) {
  const p = line.then(fn);
  line = p.then(() => new Promise(r => setTimeout(r, gap())), () => {});
  return p;
}

// Send one message (or keep it in the outbox). Returns the log row's id at once; the send itself
// finishes in the background and its result is written to the log. paced: one of many sent at once.
function send({ to, subject, heading, lines, sections, button, after, kind = null, userId = null, unsubscribe = null, paced = false }) {
  const addr = String(to || '').trim();
  if (!EMAIL.test(addr)) return null;
  const { html, text } = compose({ heading: heading || subject, lines, sections, button, after, unsubscribe });
  const now = Date.now();
  run('DELETE FROM email_log WHERE created_at < ?', now - KEEP_DAYS * 86400000);
  if (!configured()) {
    return Number(run('INSERT INTO email_log (to_addr, subject, kind, status, body_text, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      addr, subject, kind, 'outbox', text, userId, now).lastInsertRowid);
  }
  const id = Number(run('INSERT INTO email_log (to_addr, subject, kind, status, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    addr, subject, kind, 'sending', userId, now).lastInsertRowid);
  // a mail app's own "unsubscribe" button uses these (one click, RFC 8058)
  const headers = unsubscribe ? { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : null;
  const deliver = async () => {
    try {
      const r = await fetch(API(), {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: fromLine(), to: [addr], subject, html, text, ...(replyTo() ? { reply_to: replyTo() } : {}), ...(headers ? { headers } : {}) }),
        signal: AbortSignal.timeout(15000),
      });
      if (r.ok) return run("UPDATE email_log SET status = 'sent' WHERE id = ?", id);
      let why = `HTTP ${r.status}`;
      try { const j = await r.json(); if (j && j.message) why += `: ${String(j.message).slice(0, 300)}`; } catch { /* no details */ }
      run("UPDATE email_log SET status = 'failed', error = ? WHERE id = ?", why, id);
      console.error(`email to ${addr.replace(/^(.).*@/, '$1…@')} failed: ${why}`);
    } catch (e) {
      run("UPDATE email_log SET status = 'failed', error = ? WHERE id = ?", String(e && e.message || e).slice(0, 300), id);
    }
  };
  const p = (paced ? inLine(deliver) : deliver()).finally(() => pending.delete(p));
  pending.add(p);
  return id;
}
const settled = () => Promise.all([...pending]);

function recent(limit = 100) {
  return all('SELECT * FROM email_log ORDER BY id DESC LIMIT ?', limit);
}
function counts() {
  const since = Date.now() - 7 * 86400000;
  const r = get(`SELECT SUM(status = 'sent') AS sent, SUM(status = 'failed') AS failed, SUM(status = 'outbox') AS outbox
    FROM email_log WHERE created_at >= ?`, since) || {};
  return { sent: r.sent || 0, failed: r.failed || 0, outbox: r.outbox || 0 };
}

module.exports = { EMAIL, configured, fromLine, linkOrigin, compose, send, settled, recent, counts, esc };
