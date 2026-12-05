'use strict';
// Game video. A camera at each rink broadcasts to the video service (Cloudflare Stream): fans watch
// the game live on its game page, and the video service keeps each broadcast, which the site then
// offers as the game's replay.
//
//  - A camera is the video service's "live input": an address and a stream key that the encoder at
//    the rink (OBS, a phone app, a hardware encoder) sends to. It streams the home games of the
//    teams that play at that rink (teams.camera_id), or a game set to it (games.camera_id).
//  - Whether a camera is sending video is checked every 30 seconds while one of its games is near.
//  - Each broadcast is recorded; the recording becomes the replay of the camera's game whose puck
//    drop is nearest (a reconnect makes a second part). The video service also tells the site when
//    a recording is ready (a webhook), and the office can move one to another game by hand.
//  - Videos are only played with a link the site signs (it expires after a few hours), so who may
//    watch is decided here: everyone, or fans signed in (video_access).
//
// Without a video service set up, the demo league's cameras ("demo") play a sample video while
// their games are live and give finished games a sample replay. Cameras added before the service
// is set up wait unconnected ("none") and show nothing to fans.

const crypto = require('crypto');
const { all, get, run, insert, update, quiet, tx } = require('../db');
const { getSettings } = require('./settings');
const { getSecret, setSecret } = require('./secrets');
const { isStaff } = require('./auth');
const fmt = require('./format');
const live = require('./live');
const passes = require('./passes');

const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const SAMPLE = { src: '/static/video/sample.mp4', poster: '/static/video/sample.jpg' };

// ---------------------------------------------------------------------------
// The video service
// ---------------------------------------------------------------------------
const creds = () => ({ account: String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim(), token: String(process.env.CLOUDFLARE_STREAM_TOKEN || '').trim() });
const configured = () => { const c = creds(); return !!(c.account && c.token); };
const apiBase = () => String(process.env.CLOUDFLARE_API_BASE || 'https://api.cloudflare.com/client/v4').replace(/\/+$/, '');
const signingKey = () => { const k = getSecret('stream.key'); return k && k.id && k.pem ? k : null; };
// can play the video service's videos: it's set up and the site holds a key to sign links with
const playable = () => configured() && !!signingKey();

class VideoServiceError extends Error {}

async function cf(method, path, body, query) {
  const { account, token } = creds();
  if (!account || !token) throw new VideoServiceError('Cloudflare Stream is not set up (CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_STREAM_TOKEN)');
  const qs = query ? '?' + new URLSearchParams(query) : '';
  let res;
  try {
    res = await fetch(`${apiBase()}/accounts/${encodeURIComponent(account)}/stream${path}${qs}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new VideoServiceError(`Couldn't reach Cloudflare: ${e.name === 'TimeoutError' ? 'no answer in 15 seconds' : e.message}`);
  }
  const text = await res.text().catch(() => '');
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch { j = null; }
  if (!res.ok || (j && j.success === false)) {
    const er = j && Array.isArray(j.errors) && j.errors[0];
    const e = new VideoServiceError(`Cloudflare said: ${er && er.message ? er.message + (er.code ? ` (code ${er.code})` : '') : `HTTP ${res.status}`}`);
    e.status = res.status;
    e.code = er && er.code;
    throw e;
  }
  return j ? j.result : null;
}

// The account's video address (customer-<code>.cloudflarestream.com) comes with its videos
function learnCustomer(o) {
  if (!o || typeof o !== 'object') return;
  let code = o.customerCode;
  if (!code) {
    const u = (o.playback && (o.playback.hls || o.playback.dash)) || o.preview || o.thumbnail || '';
    const m = /\/\/customer-([a-z0-9]+)\.cloudflarestream\.com\//i.exec(u);
    if (m) code = m[1];
  }
  if (code && /^[a-z0-9]{4,64}$/i.test(code) && getSecret('stream.customer') !== code) setSecret('stream.customer', code);
}
const streamHost = () => { const c = getSecret('stream.customer'); return c ? `https://customer-${c}.cloudflarestream.com` : null; };

// A live input's connection: 'on' while the encoder is sending video
function inputState(li) {
  const s = li && li.status;
  const v = typeof s === 'string' ? s : s && s.current ? s.current.state || s.current.reason : null;
  return ['connected', 'reconnected', 'reconnecting', 'new_configuration_accepted'].includes(v) ? 'on' : 'off';
}
function ingestFrom(li) {
  return {
    rtmps: li.rtmps && li.rtmps.url ? { url: li.rtmps.url, key: li.rtmps.streamKey || '' } : null,
    srt: li.srt && li.srt.url ? { url: li.srt.url, id: li.srt.streamId || '', pass: li.srt.passphrase || '' } : null,
    webrtc: li.webRTC && li.webRTC.url ? li.webRTC.url : null,
  };
}

// Recordings of a live input since a time. Asked of the video list (filtered by live input); a
// recording is only taken when it says it came from this input.
async function inputVideos(uid, sinceMs) {
  let list, strict = true;
  try {
    list = await cf('GET', '', null, { live_input_id: uid, start: new Date(sinceMs).toISOString() });
  } catch (e) {
    if (!(e.status >= 400 && e.status < 500) || e.status === 401 || e.status === 403) throw e;
    list = await cf('GET', `/live_inputs/${encodeURIComponent(uid)}/videos`);
    strict = false;
  }
  const arr = Array.isArray(list) ? list : list && Array.isArray(list.videos) ? list.videos : [];
  return arr.filter(v => v && v.uid && (strict ? v.liveInput === uid : !v.liveInput || v.liveInput === uid)
    && !(Date.parse(v.created) < sinceMs - HOUR));
}

// A video service video, as a recording here
function cfRecord(v, cameraId) {
  const state = v.status && v.status.state;
  const status = state === 'live-inprogress' ? 'recording' : state === 'error' ? 'error' : v.readyToStream || state === 'ready' ? 'ready' : 'processing';
  return {
    provider: 'cloudflare', videoId: String(v.uid), cameraId: cameraId || null, status,
    duration: Number(v.duration) > 0 ? Math.round(Number(v.duration)) : null,
    startedAt: Date.parse(v.created) || Date.now(),
    error: status === 'error' ? String((v.status && (v.status.errorReasonText || v.status.errorReasonCode)) || "The video service couldn't process this recording").slice(0, 300) : null,
  };
}

// ---------------------------------------------------------------------------
// Signed links: a token in place of the video's id. The video service checks it and its expiry.
// ---------------------------------------------------------------------------
const TOKEN_HOURS = 8, REUSE_HOURS = 2;
const keys = new Map(), tokens = new Map();
const b64u = x => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
function privateKey(k) {
  if (!keys.has(k.id)) {
    const pem = /-----BEGIN/.test(k.pem) ? k.pem : Buffer.from(k.pem, 'base64').toString('utf8');
    keys.set(k.id, crypto.createPrivateKey(pem));
  }
  return keys.get(k.id);
}
// One token per video, shared by everyone watching it for a while (it stays good for hours after)
function token(sub) {
  const k = signingKey();
  if (!k || !sub) return null;
  const now = Date.now(), hit = tokens.get(sub);
  if (hit && hit.kid === k.id && now < hit.reuseUntil) return hit.token;
  const exp = Math.floor(now / 1000) + TOKEN_HOURS * 3600;
  const data = `${b64u({ alg: 'RS256', kid: k.id })}.${b64u({ sub: String(sub), kid: k.id, exp })}`;
  const t = `${data}.${crypto.sign('RSA-SHA256', Buffer.from(data), privateKey(k)).toString('base64url')}`;
  if (tokens.size > 5000) tokens.clear();
  tokens.set(sub, { token: t, kid: k.id, reuseUntil: now + REUSE_HOURS * HOUR });
  return t;
}
function playerUrl(sub, { live: isLive, poster } = {}) {
  const t = token(sub);
  if (!t) return null;
  const q = new URLSearchParams();
  if (isLive) { q.set('autoplay', 'true'); q.set('muted', 'true'); }
  q.set('primaryColor', fmt.safeColor(getSettings().accent_color, '#c8102e'));
  if (poster) q.set('poster', poster);
  const host = streamHost();
  return host ? `${host}/${t}/iframe?${q}` : `https://iframe.videodelivery.net/${t}?${q}`;
}
function thumbUrl(videoId, duration) {
  const host = streamHost(), t = host && token(videoId);
  if (!t) return null;
  const at = duration ? Math.min(600, Math.floor(duration / 3)) : 0;
  return `${host}/${t}/thumbnails/thumbnail.jpg?time=${at}s&height=360`;
}

// ---------------------------------------------------------------------------
// Cameras
// ---------------------------------------------------------------------------
const parseIngest = c => { try { return c && c.ingest ? JSON.parse(c.ingest) : null; } catch { return null; } };
const camera = id => (id ? get('SELECT * FROM cameras WHERE id = ?', Number(id)) || null : null);
function cameraFor(g) {
  if (!g) return null;
  if (g.camera_id) return camera(g.camera_id);
  const t = get('SELECT camera_id FROM teams WHERE id = ?', g.home_team_id);
  return t && t.camera_id ? camera(t.camera_id) : null;
}
// a camera fans can see: a demo one, or one connected to the video service when the site can play it
const usable = c => !!c && (c.provider === 'demo' || (c.provider === 'cloudflare' && !!c.input_id && playable()));
const camGamesSql = `SELECT g.* FROM games g JOIN teams h ON h.id = g.home_team_id
  WHERE (g.camera_id = ? OR (g.camera_id IS NULL AND h.camera_id = ?)) AND g.status NOT IN ('cancelled', 'postponed') AND g.auto_cancelled = 0`;
const cameraGames = (cameraId, from, to) => all(`${camGamesSql} AND g.date BETWEEN ? AND ? ORDER BY g.date, g.time`, cameraId, cameraId, from, to);
// A demo camera is on while one of its games is live; a real one when the video service says so
function isOn(c) {
  if (!c) return false;
  if (c.provider === 'demo') return !!get(`${camGamesSql} AND g.status = 'live' LIMIT 1`, c.id, c.id);
  return c.state === 'on';
}
const teamsOf = cameraId => all('SELECT id, city, name, abbr, slug, logo_url, primary_color, secondary_color, arena FROM teams WHERE camera_id = ? ORDER BY city, name', cameraId);
function cameraList() {
  const cams = all('SELECT * FROM cameras ORDER BY name, id');
  const tz = getSettings().timezone, today = fmt.todayISO(tz);
  return cams.map(c => ({
    ...c, on: isOn(c), teams: teamsOf(c.id),
    next: (cameraGames(c.id, today, fmt.addDays(today, 60)).find(g => g.status !== 'final') || null),
    videos: get('SELECT COUNT(*) AS n FROM videos WHERE camera_id = ?', c.id).n,
  }));
}

// ---------------------------------------------------------------------------
// Recordings and the game each one shows
// ---------------------------------------------------------------------------
const puckDrop = (g, tz) => fmt.zonedEpoch(g.date, g.time || '19:00', tz);
// when a game ended: a final game when it was last saved (at most 4½ hours after puck drop)
function endOf(g, tz) {
  const start = puckDrop(g, tz);
  const saved = g.status === 'final' && g.updated_at ? Date.parse(String(g.updated_at).replace(' ', 'T') + 'Z') : NaN;
  return Number.isFinite(saved) ? Math.min(Math.max(saved, start + 30 * MIN), start + 4.5 * HOUR) : start + 3.5 * HOUR;
}

// The camera's game a broadcast that began at `at` shows: one under way then, else the next one
// to start (within 3 hours: the warm-up), else one that just ended. Null when none is close.
function matchGame(cameraId, at, { live: inProgress } = {}) {
  if (!cameraId || !at) return null;
  const tz = getSettings().timezone, d = fmt.localParts(at, tz).date;
  const list = cameraGames(cameraId, fmt.addDays(d, -1), fmt.addDays(d, 1));
  if (inProgress) {
    const now = list.filter(g => g.status === 'live');
    if (now.length === 1) return now[0].id;
  }
  let best = null, bestScore = Infinity;
  for (const g of list) {
    const start = puckDrop(g, tz), end = endOf(g, tz);
    let score;
    if (at >= start && at <= end + 5 * MIN) score = (at - start) / DAY;            // during the game
    else if (at < start && start - at <= 3 * HOUR) score = 1 + (start - at) / HOUR; // before: warm-up
    else if (at > end && at - end <= 3 * HOUR) score = 5 + (at - end) / HOUR;       // after it ended
    else continue;
    if (score < bestScore) { best = g; bestScore = score; }
  }
  return best ? best.id : null;
}

// Keep a recording up to date; returns what changed, for the game pages to hear of it
function saveVideo(r) {
  const cur = get('SELECT * FROM videos WHERE provider = ? AND video_id = ?', r.provider, r.videoId);
  const now = Date.now();
  if (!cur) {
    const gameId = matchGame(r.cameraId, r.startedAt, { live: r.status === 'recording' });
    const id = insert('videos', {
      provider: r.provider, video_id: r.videoId, camera_id: r.cameraId || null, game_id: gameId, matched: gameId ? 'auto' : null,
      status: r.status, duration: r.duration || null, started_at: r.startedAt || now, ready_at: r.status === 'ready' ? now : null,
      error: r.error || null, created_at: now,
    });
    return { id, gameId, changed: true };
  }
  const upd = {};
  if (r.status && r.status !== cur.status) { upd.status = r.status; if (r.status === 'ready') upd.ready_at = now; }
  if (r.duration && r.duration !== cur.duration) upd.duration = r.duration;
  if ((r.error || null) !== (cur.error || null)) upd.error = r.error || null;
  if (!cur.camera_id && r.cameraId) upd.camera_id = r.cameraId;
  if (!cur.game_id && !cur.matched) {
    const gid = matchGame(r.cameraId || cur.camera_id, cur.started_at || r.startedAt);
    if (gid) { upd.game_id = gid; upd.matched = 'auto'; }
  }
  if (Object.keys(upd).length) update('videos', cur.id, upd);
  return { id: cur.id, gameId: upd.game_id || cur.game_id, changed: Object.keys(upd).length > 0 };
}
function saveFromService(v, cameraId) {
  learnCustomer(v);
  const r = saveVideo(cfRecord(v, cameraId));
  if (r.changed && r.gameId) live.publishVideo(r.gameId);
  return r;
}
const cameraByInput = uid => get(`SELECT * FROM cameras WHERE provider = 'cloudflare' AND (input_id = ? OR (' ' || COALESCE(old_inputs, '') || ' ') LIKE ?)`, uid, `% ${uid} %`) || null;

// ---------------------------------------------------------------------------
// The video on a game page
// ---------------------------------------------------------------------------
const ACCESS = ['free', 'account', 'paid'];
function access() { const v = getSettings().video_access; return ACCESS.includes(v) ? v : 'free'; }
// League staff always; everyone when video is free; signed-in fans when it takes an account; when
// it takes a pass, fans with one for the game (or every game), and any signed-in fan for a game the
// office made free. Without a game: can they watch every game this season.
function canWatch(user, g) {
  if (isStaff(user)) return true;
  const a = access();
  if (a === 'free') return true;
  if (!user) return false;
  if (a === 'account') return true;
  const ent = passes.entitlements(user.id);
  return g ? !!g.free_video || passes.covers(ent, g) : passes.coversAll(ent);
}

const playableVideo = v => v.provider === 'demo' || (v.provider === 'cloudflare' && playable());
// What a game's video is now, the same for everyone:
//   live      the camera is sending video during the game (or before it: pregame)
//   waiting   the game is under way but the camera isn't sending video
//   upcoming  the game will be streamed here
//   replay    the game's recording is ready
//   saving    the game is over and its recording is being saved
function stateOf(g) {
  if (!g || g.status === 'cancelled' || g.status === 'postponed' || g.auto_cancelled) return null;
  const cam = cameraFor(g), camOk = usable(cam);
  const vids = all('SELECT * FROM videos WHERE game_id = ? AND hidden = 0 ORDER BY started_at, id', g.id).filter(playableVideo);
  const ready = vids.filter(v => v.status === 'ready');
  const tz = getSettings().timezone, now = Date.now();
  let state = null;
  if (g.status === 'final') {
    if (ready.length) state = 'replay';
    else if (vids.some(v => v.status === 'recording' || v.status === 'processing')) state = 'saving';
    else if (camOk && cam.provider === 'demo' && now - endOf(g, tz) < 10 * MIN) state = 'saving';
  } else if (g.status === 'live') {
    if (camOk) state = isOn(cam) ? 'live' : 'waiting';
  } else if (camOk) {
    state = isOn(cam) && g.date === fmt.todayISO(tz) && puckDrop(g, tz) - now < 2 * HOUR ? 'pregame' : 'upcoming';
  }
  return state ? { state, cam: camOk ? cam : null, ready } : null;
}

// For the score panel at the top of a game page (shared by everyone): is there video to jump to
function summary(g) {
  const st = stateOf(g);
  if (!st) return null;
  const label = { live: 'Watch live', pregame: 'Watch live', waiting: 'Watch live', upcoming: 'Live on this page', replay: 'Watch the replay', saving: 'Replay coming' }[st.state];
  return { state: st.state, label };
}

// The game page's video, for this viewer
function panel(g, user, { part } = {}) {
  const st = stateOf(g);
  if (!st) return { state: 'none', key: 'none' };
  const { state, cam, ready } = st;
  const allowed = canWatch(user, g), a = access();
  let player = null, cur = null, sample = false;
  if (state === 'live' || state === 'pregame') {
    sample = cam.provider === 'demo';
    if (allowed) player = sample ? { kind: 'video', ...SAMPLE, live: true } : { kind: 'iframe', src: playerUrl(cam.input_id, { live: true }), live: true };
  } else if (state === 'replay') {
    cur = ready.find(v => String(v.id) === String(part)) || ready[0];
    sample = cur.provider === 'demo';
    if (allowed) player = sample ? { kind: 'video', ...SAMPLE, live: false } : { kind: 'iframe', src: playerUrl(cur.video_id, { poster: thumbUrl(cur.video_id, cur.duration) }), live: false };
  }
  if (player && !player.src) player = null;   // couldn't sign a link: the office's setup page says why
  const parts = ready.map((v, i) => ({ id: v.id, n: i + 1, duration: v.duration, active: cur ? v.id === cur.id : false }));
  const shown = cur ? camera(cur.camera_id) : cam;   // a replay: the camera that recorded it
  // not allowed: what it takes (an account, or a pass: the passes on sale for this game)
  const needs = allowed ? null : a === 'paid' && !g.free_video ? 'pass' : 'account';
  return {
    state, allowed, player, sample, parts, camera: shown ? { id: shown.id, name: shown.name } : null,
    needs, offer: needs === 'pass' ? passes.offer(g) : [], signedIn: !!user, free: a === 'paid' && !!g.free_video,
    key: [state, allowed ? 'y' : 'n', player ? player.kind : '-', cur ? cur.id : '', cam ? cam.id : ''].join(':'),
  };
}

// ---------------------------------------------------------------------------
// The Watch page: games on now, coming up, and replays
// ---------------------------------------------------------------------------
function watchPage({ teamId = null, page = 1, per = 24 } = {}) {
  const st = require('./stats');
  const tz = getSettings().timezone, today = fmt.todayISO(tz);
  const teamSql = teamId ? ' AND (g.home_team_id = ? OR g.away_team_id = ?)' : '';
  const tp = teamId ? [teamId, teamId] : [];
  const soon = st.decorateGames(all(`SELECT g.* FROM games g WHERE g.status IN ('live', 'scheduled') AND g.auto_cancelled = 0 AND g.date BETWEEN ? AND ?${teamSql}
    ORDER BY g.date, g.time LIMIT 200`, today, fmt.addDays(today, 14), ...tp))
    .map(g => ({ g, v: stateOf(g) })).filter(x => x.v);
  const liveNow = soon.filter(x => ['live', 'pregame', 'waiting'].includes(x.v.state));
  const upcoming = soon.filter(x => x.v.state === 'upcoming').slice(0, 8);
  const svc = playable() ? 1 : 0;
  const base = `FROM videos v JOIN games g ON g.id = v.game_id WHERE v.status = 'ready' AND v.hidden = 0 AND (v.provider = 'demo' OR ? = 1)${teamSql}`;
  const total = get(`SELECT COUNT(DISTINCT g.id) AS n ${base}`, svc, ...tp).n;
  const rows = all(`SELECT g.*, MIN(v.id) AS first_video, COUNT(*) AS parts, SUM(v.duration) AS duration ${base}
    GROUP BY g.id ORDER BY g.date DESC, g.time DESC, g.id DESC LIMIT ? OFFSET ?`, svc, ...tp, per, (page - 1) * per);
  const firsts = new Map(rows.length ? all(`SELECT * FROM videos WHERE id IN (${rows.map(() => '?').join(',')})`, ...rows.map(r => r.first_video)).map(v => [v.id, v]) : []);
  const replays = st.decorateGames(rows).map((g, i) => {
    const v = firsts.get(rows[i].first_video);
    return { g, parts: rows[i].parts, duration: rows[i].duration, sample: v && v.provider === 'demo', thumb: v && v.provider === 'cloudflare' ? thumbUrl(v.video_id, v.duration) : null };
  });
  return { liveNow, upcoming, replays, total, page, per, pages: Math.max(1, Math.ceil(total / per)) };
}

// Is there video to watch at all (for the site's menu): any camera fans can see, or a replay
function enabled() {
  const svc = playable();
  return require('./stats').memo(`video:enabled:${svc ? 1 : 0}`, () => {
    for (const c of all("SELECT * FROM cameras WHERE provider != 'none'")) if (usable(c)) return true;
    return !!get("SELECT 1 FROM videos WHERE status = 'ready' AND hidden = 0 AND (provider = 'demo' OR ? = 1) LIMIT 1", svc ? 1 : 0);
  });
}

// ---------------------------------------------------------------------------
// The office: connecting the video service, cameras and recordings
// ---------------------------------------------------------------------------
function status() {
  const check = getSecret('stream.check'), hook = getSecret('stream.webhook'), key = signingKey();
  return {
    configured: configured(), account: creds().account ? creds().account.slice(0, 6) + '…' : '',
    checked: check, key: key ? { id: key.id, at: key.at } : null, hook: hook ? { url: hook.url, at: hook.at } : null,
    customer: getSecret('stream.customer'), playable: playable(), access: access(),
    waiting: get("SELECT COUNT(*) AS n FROM cameras WHERE provider = 'none'").n,
  };
}

// Set up the video service: check the token, get a key to sign video links with, and ask it to
// say when recordings are ready. Then connect the cameras that are waiting.
async function connectService(origin) {
  const out = { hookError: null, connected: 0, failed: [] };
  try {
    await cf('GET', '/live_inputs');
  } catch (e) {
    setSecret('stream.check', { ok: false, at: Date.now(), error: e.message });
    throw e;
  }
  if (!signingKey()) {
    const k = await cf('POST', '/keys');
    if (!k || !k.id || !k.pem) throw new VideoServiceError('Cloudflare did not send back a signing key');
    setSecret('stream.key', { id: k.id, pem: k.pem, at: Date.now() });
  }
  const url = `${String(origin).replace(/\/+$/, '')}/hooks/video`;
  try {
    const w = await cf('PUT', '/webhook', { notificationUrl: url });
    if (w && w.secret) setSecret('stream.webhook', { secret: w.secret, url: w.notificationUrl || url, at: Date.now() });
    else out.hookError = 'Cloudflare did not send back a webhook secret';
  } catch (e) { out.hookError = e.message; }
  for (const c of all("SELECT * FROM cameras WHERE provider IN ('none', 'demo') ORDER BY id")) {
    if (c.provider === 'demo') continue;   // demo cameras are connected one at a time, from their page
    try { await connectCamera(c); out.connected++; } catch (e) { out.failed.push(`${c.name}: ${e.message}`); }
  }
  setSecret('stream.check', { ok: true, at: Date.now(), hookError: out.hookError });
  return out;
}

async function newInput(c) {
  const li = await cf('POST', '/live_inputs', {
    meta: { name: `${getSettings().league_short} · ${c.name}`.slice(0, 120) },
    recording: { mode: 'automatic', requireSignedURLs: true, timeoutSeconds: 0 },
  });
  if (!li || !li.uid) throw new VideoServiceError('Cloudflare did not send back a live input');
  learnCustomer(li);
  return li;
}
// Give a camera its live input at the video service (a new one, or a demo camera going real)
async function connectCamera(c) {
  const li = await newInput(c);
  update('cameras', c.id, { provider: 'cloudflare', input_id: String(li.uid), ingest: JSON.stringify(ingestFrom(li)), state: inputState(li), state_at: Date.now(), error: null });
  return camera(c.id);
}
// A new stream key: a new live input, then the old one is removed (its recordings stay)
async function newKey(c) {
  if (c.provider !== 'cloudflare' || !c.input_id) return connectCamera(c);
  const li = await newInput(c);
  const old = c.input_id;
  update('cameras', c.id, { input_id: String(li.uid), ingest: JSON.stringify(ingestFrom(li)), state: 'off', state_at: Date.now(), error: null, old_inputs: [c.old_inputs, old].filter(Boolean).join(' ').slice(-2000) });
  try { await cf('DELETE', `/live_inputs/${encodeURIComponent(old)}`); } catch (e) { if (e.status !== 404) quiet(() => run('UPDATE cameras SET error = ? WHERE id = ?', `The old stream key may still work: ${e.message}`.slice(0, 300), c.id)); }
  return camera(c.id);
}
async function deleteCamera(c) {
  if (c.provider === 'cloudflare' && c.input_id) {
    try { await cf('DELETE', `/live_inputs/${encodeURIComponent(c.input_id)}`); } catch (e) { if (e.status !== 404) throw e; }
  }
  run('DELETE FROM cameras WHERE id = ?', c.id);
}
async function deleteVideo(v) {
  if (v.provider === 'cloudflare') {
    try { await cf('DELETE', `/${encodeURIComponent(v.video_id)}`); } catch (e) { if (e.status !== 404) throw e; }
  }
  run('DELETE FROM videos WHERE id = ?', v.id);
  if (v.game_id) live.publishVideo(v.game_id);
}
// Point a recording at a game (or none) by hand
function assignVideo(v, gameId) {
  update('videos', v.id, { game_id: gameId || null, matched: 'office' });
  for (const id of new Set([v.game_id, gameId].filter(Boolean))) live.publishVideo(id);
}
function setHidden(v, hidden) {
  update('videos', v.id, { hidden: hidden ? 1 : 0 });
  if (v.game_id) live.publishVideo(v.game_id);
}

// Ask the video service about one camera now: is it sending video, and its recordings
async function refreshCamera(c, { videos = true } = {}) {
  const now = Date.now();
  try {
    const li = await cf('GET', `/live_inputs/${encodeURIComponent(c.input_id)}`);
    learnCustomer(li);
    const state = inputState(li);
    if (state !== c.state) {
      run('UPDATE cameras SET state = ?, state_at = ?, checked_at = ?, error = NULL WHERE id = ?', state, now, now, c.id);
      announceCamera(c.id);
    } else quiet(() => run('UPDATE cameras SET checked_at = ?, error = NULL WHERE id = ?', now, c.id));
    if (videos) for (const v of await inputVideos(c.input_id, now - 12 * HOUR)) saveFromService(v, c.id);
    return state;
  } catch (e) {
    quiet(() => run('UPDATE cameras SET checked_at = ?, error = ? WHERE id = ?', now, e.message.slice(0, 300), c.id));
    throw e;
  }
}
// game pages showing this camera's games load their video again
function announceCamera(cameraId) {
  const tz = getSettings().timezone, today = fmt.todayISO(tz);
  for (const g of cameraGames(cameraId, fmt.addDays(today, -1), fmt.addDays(today, 1))) live.publishVideo(g.id);
}

// ---------------------------------------------------------------------------
// Notices from the video service (a webhook): a recording is ready, or failed
// ---------------------------------------------------------------------------
// Webhook-Signature: time=<unix seconds>,sig1=<hex HMAC-SHA256 of "<time>.<body>" with the secret>
function verifySignature(raw, header, secret, nowMs = Date.now()) {
  if (!secret || !header) return false;
  const parts = {};
  for (const p of String(header).split(',')) {
    const i = p.indexOf('=');
    if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  if (!/^\d{1,12}$/.test(parts.time || '') || !/^[a-f0-9]{64}$/i.test(parts.sig1 || '')) return false;
  if (Math.abs(nowMs / 1000 - Number(parts.time)) > 600) return false;
  const want = crypto.createHmac('sha256', secret).update(`${parts.time}.${raw}`).digest();
  const got = Buffer.from(parts.sig1, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
function webhook(req, res) {
  const hook = getSecret('stream.webhook');
  if (!hook || !hook.secret) return res.status(404).json({ error: 'Not set up' });
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
  if (!verifySignature(raw, req.get('Webhook-Signature'), hook.secret)) return res.status(401).json({ error: 'Bad signature' });
  let body;
  try { body = JSON.parse(raw); } catch { return res.status(400).json({ error: 'Not JSON' }); }
  const v = body && (body.uid ? body : body.video || body.result);
  if (v && v.uid && v.liveInput) {
    const cam = cameraByInput(String(v.liveInput));
    if (cam) saveFromService(v, cam.id);
  }
  res.json({ ok: true });
}

// ---------------------------------------------------------------------------
// Every 30 seconds: cameras with a game near, and recordings still being saved
// ---------------------------------------------------------------------------
const lastAsked = new Map();
async function serviceTick(now = Date.now()) {
  const tz = getSettings().timezone, today = fmt.todayISO(tz);
  for (const c of all("SELECT * FROM cameras WHERE provider = 'cloudflare' AND input_id IS NOT NULL")) {
    const near = cameraGames(c.id, fmt.addDays(today, -1), fmt.addDays(today, 1))
      .some(g => g.status === 'live' || (now >= puckDrop(g, tz) - 90 * MIN && now <= endOf(g, tz) + HOUR));
    if (!near && c.state !== 'on') continue;
    try { await refreshCamera(c); } catch { /* kept on the camera; shown in the office */ }
  }
  // recordings the video service is still saving, when no notice came
  for (const v of all("SELECT * FROM videos WHERE provider = 'cloudflare' AND status IN ('recording', 'processing') AND created_at > ?", now - 2 * DAY)) {
    if (now - (lastAsked.get(v.id) || 0) < 2 * MIN) continue;
    lastAsked.set(v.id, now);
    try {
      const r = await cf('GET', `/${encodeURIComponent(v.video_id)}`);
      if (r && r.uid) saveFromService(r, v.camera_id);
    } catch (e) {
      if (e.status === 404) update('videos', v.id, { status: 'error', error: 'Deleted at the video service' });
    }
  }
  if (lastAsked.size > 1000) lastAsked.clear();
}

// Demo cameras: finished games get their sample replay
function demoTick() {
  const rows = all(`SELECT g.id, g.date, g.time, c.id AS camera_id FROM games g JOIN teams h ON h.id = g.home_team_id
    JOIN cameras c ON c.id = COALESCE(g.camera_id, h.camera_id)
    WHERE g.status = 'final' AND c.provider = 'demo'
      AND NOT EXISTS (SELECT 1 FROM videos v WHERE v.provider = 'demo' AND v.video_id = 'demo-game-' || g.id)`);
  if (!rows.length) return 0;
  const tz = getSettings().timezone, now = Date.now();
  tx(() => {
    for (const r of rows) {
      insert('videos', {
        provider: 'demo', video_id: `demo-game-${r.id}`, camera_id: r.camera_id, game_id: r.id, matched: 'auto', status: 'ready',
        duration: null, started_at: fmt.zonedEpoch(r.date, r.time || '19:00', tz) - 15 * MIN, ready_at: now, created_at: now,
      });
    }
  });
  if (rows.length <= 20) for (const r of rows) live.publishVideo(r.id);
  return rows.length;
}

// The demo league's cameras: one at each team's rink (once, when there are no cameras)
function ensureDemo() {
  if (get('SELECT 1 FROM cameras LIMIT 1')) return 0;
  const teams = all('SELECT id, city, name, arena FROM teams WHERE active = 1 ORDER BY id');
  if (!teams.length) return 0;
  tx(() => {
    for (const t of teams) {
      const id = insert('cameras', { name: t.arena || `${t.city} ${t.name} rink`, provider: 'demo', input_id: `demo-${t.id}`, state: 'off', created_at: Date.now() });
      run('UPDATE teams SET camera_id = ? WHERE id = ?', id, t.id);
    }
  });
  demoTick();
  return teams.length;
}

let timer = null, busy = false;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    demoTick();
    if (configured()) await serviceTick();
  } catch (e) {
    console.error('[video]', e.message);
  } finally {
    busy = false;
  }
}
function start() {
  if (timer) return;
  timer = setInterval(tick, 30000);
  timer.unref();
  setTimeout(tick, 3000).unref();
}
function stop() { clearInterval(timer); timer = null; }

module.exports = {
  SAMPLE, ACCESS, VideoServiceError, configured, playable, access, canWatch, cf,
  camera, cameraFor, cameraList, cameraGames, teamsOf, parseIngest, isOn, usable,
  matchGame, saveVideo, cfRecord, inputState, ingestFrom, learnCustomer, token, playerUrl, thumbUrl,
  stateOf, summary, panel, watchPage, enabled, status,
  connectService, connectCamera, newKey, deleteCamera, deleteVideo, assignVideo, setHidden, refreshCamera,
  verifySignature, webhook, serviceTick, demoTick, ensureDemo, tick, start, stop,
};
