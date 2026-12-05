'use strict';
// League office: game video. Connecting the video service, the camera at each rink (and the
// address and stream key its encoder sends to), who can watch, and the recordings: which game
// each one shows, hiding or deleting one.
const express = require('express');
const { all, get, run, tx } = require('../db');
const { requireRole } = require('../lib/auth');
const { getSettings, setSettings } = require('../lib/settings');
const st = require('../lib/stats');
const fmt = require('../lib/format');
const video = require('../lib/video');
const mail = require('../lib/mail');
const { back, str, forbid, notFound } = require('./admin-util');

const router = express.Router();
const adminOnly = requireRole('admin');

// A camera's setup (its stream key among it): the office, and the managers of the teams that play
// at its rink, who often run the camera
function canSeeCamera(user, cam) {
  if (user.role === 'admin') return true;
  return user.role === 'team' && !!user.team_id && !!get('SELECT 1 FROM teams WHERE id = ? AND camera_id = ?', user.team_id, cam.id);
}
function cameraOr404(id) {
  const c = video.camera(Number(id));
  if (!c) throw notFound();
  return c;
}
// the teams a camera streams the home games of (each team has one camera)
function setTeams(cameraId, ids) {
  const keep = [...new Set((Array.isArray(ids) ? ids : ids ? [ids] : []).map(Number).filter(Boolean))];
  tx(() => {
    run('UPDATE teams SET camera_id = NULL WHERE camera_id = ?', cameraId);
    for (const id of keep) run('UPDATE teams SET camera_id = ? WHERE id = ?', cameraId, id);
  });
  return keep.length;
}
const recordingRows = (where, ...p) => all(`SELECT v.*, c.name AS camera_name FROM videos v LEFT JOIN cameras c ON c.id = v.camera_id ${where}`, ...p).map(v => ({
  ...v, game: v.game_id ? st.decorateGames(all('SELECT * FROM games WHERE id = ?', v.game_id))[0] || null : null,
}));

router.get('/video', adminOnly, (req, res) => {
  const counts = get(`SELECT COUNT(*) AS n, COALESCE(SUM(status = 'ready' AND hidden = 0 AND game_id IS NOT NULL), 0) AS ready,
    COALESCE(SUM(game_id IS NULL AND status != 'error'), 0) AS unassigned, COALESCE(SUM(status IN ('recording', 'processing')), 0) AS saving,
    COALESCE(SUM(status = 'error'), 0) AS failed FROM videos`);
  const teams = st.teamsMap().rows.filter(t => t.active);
  res.render('admin/video', {
    title: 'Video', vs: video.status(), cams: video.cameraList(), origin: mail.linkOrigin(req), counts,
    recent: recordingRows('ORDER BY v.started_at DESC, v.id DESC LIMIT 8'),
    noCamera: teams.filter(t => !t.camera_id),
  });
});

router.post('/video/access', adminOnly, (req, res) => {
  const v = str(req.body.video_access), to = req.body.from === 'passes' ? '/admin/passes' : '/admin/video';
  if (!video.ACCESS.includes(v)) return back(res, to, 'Choose who can watch', true);
  setSettings({ video_access: v });
  const sell = require('../lib/passes').onSale();
  back(res, to, v === 'free' ? 'Everyone can watch game video.' : v === 'account' ? 'Fans need a free account to watch game video.'
    : `Fans need a video pass to watch game video.${sell ? '' : " Passes can't be bought until Stripe is connected (Passes & Sales): until then only games marked free can be watched."}`, v === 'paid' && !sell);
});

router.post('/video/connect', adminOnly, async (req, res) => {
  if (!video.configured()) return back(res, '/admin/video', 'Add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_STREAM_TOKEN to the site\'s variables first (see the steps on this page).', true);
  try {
    const r = await video.connectService(mail.linkOrigin(req));
    const bits = ['Cloudflare Stream is connected'];
    if (r.connected) bits.push(`${r.connected} camera${r.connected === 1 ? '' : 's'} got ${r.connected === 1 ? 'its' : 'their'} stream key`);
    if (r.failed.length) bits.push(`couldn't connect ${r.failed.join('; ')}`);
    if (r.hookError) bits.push(`but it won't send notices when replays are ready (${r.hookError}), so the site checks for them every few minutes instead`);
    back(res, '/admin/video', bits.join(', ') + '.', !!(r.failed.length));
  } catch (e) {
    back(res, '/admin/video', `Couldn't connect: ${e.message}`, true);
  }
});

// ---------- cameras ----------
router.post('/video/cameras', adminOnly, async (req, res) => {
  const name = str(req.body.name).slice(0, 80);
  if (!name) return back(res, '/admin/video#add', 'Give the camera a name, usually the rink', true);
  const id = Number(run('INSERT INTO cameras (name, provider, state, created_at) VALUES (?, ?, ?, ?)', name, 'none', 'off', Date.now()).lastInsertRowid);
  setTeams(id, req.body.team);
  if (!video.configured()) return back(res, `/admin/video/cameras/${id}`, `Camera added. It gets its stream key once Cloudflare Stream is connected.`);
  try {
    await video.connectCamera(video.camera(id));
    back(res, `/admin/video/cameras/${id}`, 'Camera added. Give the address and stream key below to whoever runs the camera at the rink.');
  } catch (e) {
    back(res, `/admin/video/cameras/${id}`, `Camera added, but Cloudflare couldn't make its stream key: ${e.message}`, true);
  }
});

router.get('/video/cameras/:id', (req, res) => {
  const c = cameraOr404(req.params.id);
  if (!canSeeCamera(req.user, c)) throw forbid();
  const tz = getSettings().timezone, today = fmt.todayISO(tz);
  const games = st.decorateGames(video.cameraGames(c.id, fmt.addDays(today, -1), fmt.addDays(today, 120)).filter(g => g.status !== 'final')).slice(0, 8);
  res.render('admin/camera', {
    title: c.name, c, on: video.isOn(c), ingest: video.parseIngest(c), teams: video.teamsOf(c.id), games, vs: video.status(),
    allTeams: st.teamsMap().rows.filter(t => t.active || t.camera_id === c.id),
    recordings: recordingRows('WHERE v.camera_id = ? ORDER BY v.started_at DESC, v.id DESC LIMIT 12', c.id),
  });
});

router.post('/video/cameras/:id', async (req, res) => {
  const c = cameraOr404(req.params.id);
  const url = `/admin/video/cameras/${c.id}`;
  const a = req.body.action;
  // a team manager whose rink it is may check it; everything else is the office's
  if (!canSeeCamera(req.user, c) || (a !== 'check' && req.user.role !== 'admin')) throw forbid();
  try {
    if (a === 'save') {
      const name = str(req.body.name).slice(0, 80);
      if (!name) return back(res, url, 'Give the camera a name', true);
      run('UPDATE cameras SET name = ? WHERE id = ?', name, c.id);
      const n = setTeams(c.id, req.body.team);
      return back(res, url, `Saved. It streams the home games of ${n} team${n === 1 ? '' : 's'}.`);
    }
    if (a === 'connect') {
      if (!video.configured()) return back(res, url, 'Connect Cloudflare Stream first (Video page).', true);
      await video.connectCamera(c);
      return back(res, url, 'Connected to Cloudflare Stream. Give the address and stream key below to whoever runs the camera.');
    }
    if (a === 'key') {
      if (!video.configured()) return back(res, url, 'Connect Cloudflare Stream first (Video page).', true);
      await video.newKey(c);
      return back(res, url, 'New stream key made. The old one no longer works: update the encoder at the rink.');
    }
    if (a === 'check') {
      if (c.provider !== 'cloudflare') return back(res, url, 'Only cameras connected to Cloudflare Stream can be checked.', true);
      const s = await video.refreshCamera(c);
      return back(res, url, s === 'on' ? 'The camera is sending video now.' : "The camera isn't sending video right now.");
    }
    if (a === 'delete') {
      await video.deleteCamera(c);
      return back(res, '/admin/video', `Camera "${c.name}" removed. Its replays stay on their game pages.`);
    }
  } catch (e) {
    return back(res, url, e.message, true);
  }
  back(res, url, 'Nothing to do', true);
});

// ---------- recordings ----------
const SHOWS = { all: '', unassigned: "WHERE v.game_id IS NULL AND v.status != 'error'", hidden: 'WHERE v.hidden = 1', failed: "WHERE v.status = 'error'" };
router.get('/video/replays', adminOnly, (req, res) => {
  const show = Object.hasOwn(SHOWS, req.query.show) ? req.query.show : 'all';
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1), per = 50;
  const total = get(`SELECT COUNT(*) AS n FROM videos v ${SHOWS[show]}`).n;
  const rows = recordingRows(`${SHOWS[show]} ORDER BY v.started_at DESC, v.id DESC LIMIT ? OFFSET ?`, per, (page - 1) * per);
  // games a recording can be moved to: around its date
  const tz = getSettings().timezone;
  for (const v of rows) {
    const d = v.started_at ? fmt.localParts(v.started_at, tz).date : fmt.todayISO(tz);
    v.choices = st.decorateGames(all("SELECT * FROM games WHERE date BETWEEN ? AND ? AND status != 'cancelled' ORDER BY date, time", fmt.addDays(d, -2), fmt.addDays(d, 2)));
  }
  res.render('admin/replays', { title: 'Recordings', rows, show, page, per, total });
});

router.post('/video/replays/:id', adminOnly, async (req, res) => {
  const v = get('SELECT * FROM videos WHERE id = ?', Number(req.params.id));
  if (!v) throw notFound();
  const to = `/admin/video/replays${req.body.show && Object.hasOwn(SHOWS, req.body.show) && req.body.show !== 'all' ? '?show=' + req.body.show : ''}`;
  const a = req.body.action;
  if (a === 'assign') {
    const gid = Number(req.body.game_id) || null;
    if (gid && !get('SELECT 1 FROM games WHERE id = ?', gid)) return back(res, to, 'That game was not found', true);
    video.assignVideo(v, gid);
    return back(res, to, gid ? 'The recording now shows on that game\'s page.' : "The recording isn't linked to a game now.");
  }
  if (a === 'hide' || a === 'show') {
    video.setHidden(v, a === 'hide');
    return back(res, to, a === 'hide' ? 'Hidden: fans no longer see this recording.' : 'Fans can see this recording again.');
  }
  if (a === 'delete') {
    if (v.provider === 'demo') return back(res, to, 'Sample replays come back on their own: hide one instead.', true);
    try { await video.deleteVideo(v); } catch (e) { return back(res, to, `Couldn't delete it: ${e.message}`, true); }
    return back(res, to, 'Recording deleted, here and at Cloudflare.');
  }
  back(res, to, 'Nothing to do', true);
});

module.exports = router;
