'use strict';
// Game video: the camera at each rink, live video and replays on the game pages, the Watch page,
// who can watch, the league office's video pages, and the video service (Cloudflare Stream),
// played here by a stand-in that answers on this machine.
for (const k of ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_STREAM_TOKEN', 'CLOUDFLARE_API_BASE', 'DEMO_SIMULATOR', 'RAILWAY_PUBLIC_DOMAIN']) delete process.env[k];
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const app = require('../server');
const db = require('../src/db');
const live = require('../src/lib/live');
const video = require('../src/lib/video');
const fmt = require('../src/lib/format');
const { getSettings } = require('../src/lib/settings');
const { getSecret } = require('../src/lib/secrets');

const MIN = 60e3;

// which games' open pages were told to load their video again
const published = [];
const realPublishVideo = live.publishVideo;
live.publishVideo = id => { published.push(Number(id)); return realPublishVideo(id); };
const heard = () => published.splice(0);

// ---------------------------------------------------------------------------
// A stand-in for Cloudflare Stream's API
// ---------------------------------------------------------------------------
const ACCOUNT = 'acct0123456789abcdef', TOKEN = 'cf-stream-test-token', CUSTOMER = 'tst4k9q2';
const keyPair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const cfs = {
  token: TOKEN, calls: [], inputs: new Map(), videos: new Map(), hookSecret: 'whsec_' + 'k3'.repeat(16), keys: 0,
  fail: null,         // (method, path) => [status, code, message]: refuse that call
  listFilter: true,   // false: the video list ignores live_input_id, and the site has to keep only its own
  listBroken: false,  // the video list refuses live_input_id: the site asks the live input instead
};
const uid = () => crypto.randomBytes(16).toString('hex');
const cdn = `https://customer-${CUSTOMER}.cloudflarestream.com`;
function cfVideo(id, liveInput, createdMs, state, duration) {
  return {
    uid: id, liveInput, created: new Date(createdMs).toISOString(), modified: new Date().toISOString(), readyToStream: state === 'ready',
    duration: duration || -1, requireSignedURLs: true, status: { state, pctComplete: state === 'ready' ? '100.000000' : '', errorReasonCode: '', errorReasonText: '' },
    preview: `${cdn}/${id}/watch`, thumbnail: `${cdn}/${id}/thumbnails/thumbnail.jpg`, playback: { hls: `${cdn}/${id}/manifest/video.m3u8`, dash: `${cdn}/${id}/manifest/video.mpd` },
  };
}
const addCfVideo = (...a) => { const v = cfVideo(...a); cfs.videos.set(v.uid, v); return v; };
const cfOk = result => ({ result, success: true, errors: [], messages: [] });
const cfNo = (code, message) => ({ result: null, success: false, errors: [{ code, message }], messages: [] });
const cfServer = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
    const u = new URL(req.url, 'http://cf.test');
    const m = /^\/client\/v4\/accounts\/([^/]+)\/stream(\/.*)?$/.exec(u.pathname);
    const path = (m && m[2]) || '';
    const call = { method: req.method, path, query: Object.fromEntries(u.searchParams), body: raw ? JSON.parse(raw) : null, auth: req.headers.authorization, account: m && decodeURIComponent(m[1]) };
    cfs.calls.push(call);
    if (!m || call.account !== ACCOUNT) return send(404, cfNo(7003, 'Could not route to that account'));
    if (req.headers.authorization !== `Bearer ${cfs.token}`) return send(403, cfNo(10000, 'Authentication error'));
    const f = cfs.fail && cfs.fail(req.method, path);
    if (f) return send(f[0], cfNo(f[1], f[2]));
    let x;
    if (path === '/live_inputs' && req.method === 'GET') return send(200, cfOk([...cfs.inputs.values()].map(li => ({ uid: li.uid, meta: li.meta, created: li.created }))));
    if (path === '/live_inputs' && req.method === 'POST') {
      const id = uid();
      const li = {
        uid: id, created: new Date().toISOString(), modified: new Date().toISOString(), meta: call.body.meta, recording: call.body.recording, status: null,
        rtmps: { url: 'rtmps://live.cloudflare.com:443/live/', streamKey: `${uid()}k${id.slice(0, 6)}` },
        srt: { url: 'srt://live.cloudflare.com:778', streamId: `${id}s`, passphrase: `${uid()}p` },
        webRTC: { url: `${cdn}/${uid()}/webRTC/publish` },
        playback: { hls: `${cdn}/${id}/manifest/video.m3u8`, dash: `${cdn}/${id}/manifest/video.mpd` },
      };
      cfs.inputs.set(id, li);
      return send(200, cfOk(li));
    }
    if ((x = /^\/live_inputs\/([a-f0-9]+)$/.exec(path))) {
      const li = cfs.inputs.get(x[1]);
      if (!li) return send(404, cfNo(10003, 'Live input not found'));
      if (req.method === 'GET') return send(200, cfOk(li));
      if (req.method === 'DELETE') { cfs.inputs.delete(x[1]); return send(200); }
    }
    if ((x = /^\/live_inputs\/([a-f0-9]+)\/videos$/.exec(path))) return send(200, cfOk([...cfs.videos.values()].filter(v => v.liveInput === x[1])));
    if (path === '/keys' && req.method === 'POST') {
      return send(200, cfOk({ id: `key${++cfs.keys}${uid().slice(0, 8)}`, pem: Buffer.from(keyPair.privateKey.export({ type: 'pkcs1', format: 'pem' })).toString('base64'), jwk: 'not used', created: new Date().toISOString() }));
    }
    if (path === '/webhook' && req.method === 'PUT') return send(200, cfOk({ notificationUrl: call.body.notificationUrl, modified: new Date().toISOString(), secret: cfs.hookSecret }));
    if (path === '' && req.method === 'GET') {
      if (cfs.listBroken && call.query.live_input_id) return send(400, cfNo(10005, 'Invalid query'));
      const since = Date.parse(call.query.start || '') || 0;
      return send(200, cfOk([...cfs.videos.values()].filter(v => (!cfs.listFilter || v.liveInput === call.query.live_input_id) && Date.parse(v.created) >= since)));
    }
    if ((x = /^\/([a-f0-9]+)$/.exec(path))) {
      const v = cfs.videos.get(x[1]);
      if (!v) return send(404, cfNo(10003, 'Video not found'));
      if (req.method === 'GET') return send(200, cfOk(v));
      if (req.method === 'DELETE') { cfs.videos.delete(x[1]); return send(200); }
    }
    send(404, cfNo(7000, 'No route for that URI'));
  });
});
const asked = (method, path) => cfs.calls.filter(c => c.method === method && c.path === path).length;

let base, server, cfBase;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  await new Promise(r => { cfServer.listen(0, '127.0.0.1', r); });
  cfBase = `http://127.0.0.1:${cfServer.address().port}/client/v4`;
});
test.after(() => {
  server.closeAllConnections(); server.close();
  cfServer.closeAllConnections(); cfServer.close();
});
const useCloudflare = () => Object.assign(process.env, { CLOUDFLARE_ACCOUNT_ID: ACCOUNT, CLOUDFLARE_STREAM_TOKEN: TOKEN, CLOUDFLARE_API_BASE: cfBase });

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------
let addr = 0;
const nextAddr = () => { addr++; return `198.51.${100 + Math.floor(addr / 250)}.${1 + (addr % 250)}`; };
function request(path, { cookie, headers, ...opt } = {}) {
  return fetch(base + path, { redirect: 'manual', ...opt, headers: { Origin: base, 'X-Forwarded-For': nextAddr(), ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) } });
}
const form = (path, body, opt = {}) => request(path, { method: 'POST', ...opt, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
const cookieOf = (r, name) => (r.headers.getSetCookie().find(c => c.startsWith(name + '=')) || '').split(';')[0];
const flashOf = r => decodeURIComponent((cookieOf(r, 'hw_flash').split('=')[1] || '')).slice(1);
const page = async (path, cookie) => (await request(path, { cookie })).text();
const watchOf = html => (/<section class="watch[^"]*"[\s\S]*?<\/section>/.exec(html) || [''])[0];
const srcOf = html => { const m = /<iframe src="([^"]+)"/.exec(html); return m ? m[1].replace(/&amp;/g, '&') : null; };
async function login(email, password) {
  const r = await form('/login', { email, password });
  assert.equal(r.status, 302, `sign in as ${email}`);
  return cookieOf(r, 'hw_sid');
}
async function signupFan(email) {
  const r = await form('/signup', { email, password: 'watch-the-game-1' });
  assert.equal(r.status, 302, `sign up ${email}`);
  return cookieOf(r, 'hw_sid');
}
const sessions = {};
const as = async who => (sessions[who] ||= await login(...{ admin: ['admin@example.com', 'admin123'], manager: ['manager@example.com', 'team123'], scorer: ['scorekeeper@example.com', 'score123'] }[who]));
// a notice from the video service, signed as it signs them
const signed = (body, { secret = cfs.hookSecret, time = Math.floor(Date.now() / 1000) } = {}) => `time=${time},sig1=${crypto.createHmac('sha256', secret).update(`${time}.${body}`).digest('hex')}`;
const hook = (body, signature) => fetch(`${base}/hooks/video`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(signature ? { 'Webhook-Signature': signature } : {}) }, body });

// ---------------------------------------------------------------------------
// The league
// ---------------------------------------------------------------------------
const tz = () => getSettings().timezone;
const at = (date, time) => fmt.zonedEpoch(date, time, tz());
const sqlTime = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const teams = () => db.all('SELECT * FROM teams WHERE active = 1 ORDER BY id');
const seasonId = () => (db.get('SELECT id FROM seasons WHERE is_current = 1') || db.get('SELECT id FROM seasons ORDER BY id DESC LIMIT 1')).id;
function addGame({ home, away, date, time = '19:00', status = 'scheduled', camera_id = null, ...rest }) {
  const ts = teams();
  return db.insert('games', { season_id: seasonId(), date, time, home_team_id: home || ts[0].id, away_team_id: away || ts[1].id, status, camera_id, ...rest });
}
const addCamera = (name, o = {}) => db.insert('cameras', { name, provider: 'demo', input_id: `test-${name}`, state: 'off', created_at: Date.now(), ...o });
const gameOf = id => db.get('SELECT * FROM games WHERE id = ?', id);
const cameraOf = id => db.get('SELECT * FROM cameras WHERE id = ?', id);
const videoOf = (provider, id) => db.get('SELECT * FROM videos WHERE provider = ? AND video_id = ?', provider, id);
const managerTeam = () => db.get("SELECT t.* FROM users u JOIN teams t ON t.id = u.team_id WHERE u.email = 'manager@example.com'");

// ---------------------------------------------------------------------------
// The demo league: sample video until a video service is set up
// ---------------------------------------------------------------------------
test('the demo league has a camera at each rink, and each finished game a sample replay', () => {
  const ts = teams(), cams = db.all('SELECT * FROM cameras ORDER BY id');
  assert.equal(cams.length, ts.length);
  assert.ok(cams.every(c => c.provider === 'demo'));
  assert.equal(new Set(ts.map(t => t.camera_id)).size, ts.length, 'each rink its own camera');
  assert.ok(ts.every(t => cams.some(c => c.id === t.camera_id && c.name === t.arena)));
  const finals = db.all(`SELECT g.id FROM games g JOIN teams h ON h.id = g.home_team_id WHERE g.status = 'final' AND h.camera_id IS NOT NULL`);
  const replays = db.all("SELECT * FROM videos WHERE provider = 'demo'");
  assert.ok(finals.length > 20);
  assert.equal(replays.length, finals.length);
  assert.ok(replays.every(v => v.status === 'ready' && v.matched === 'auto' && `demo-game-${v.game_id}` === v.video_id));
  // only once: cameras the office removes or adds later are left as they are
  assert.equal(video.ensureDemo(), 0);
  assert.equal(video.demoTick(), 0);
});

test('game pages: the replay of a finished game, the live game, and a strip above a game still to come', async () => {
  const fin = db.get("SELECT * FROM games WHERE status = 'final' ORDER BY date DESC, time DESC, id DESC LIMIT 1");
  let html = await page(`/games/${fin.id}`);
  let w = watchOf(html);
  assert.match(w, new RegExp(`^<section class="watch is-replay" id="watch" aria-label="Game video" data-video="${fin.id}" data-video-url="/games/${fin.id}/video" data-video-key="replay:y:video:\\d+:\\d+" data-video-status="final">`));
  assert.match(w, /<video src="\/static\/video\/sample\.mp4\?v=[0-9a-f]{10}" poster="\/static\/video\/sample\.jpg\?v=[0-9a-f]{10}" controls playsinline preload="metadata" aria-label="Replay: /);
  assert.ok(!/autoplay/.test(w), 'a replay waits for its viewer');
  assert.match(w, /<span class="watch-what">Replay<\/span>/);
  assert.match(w, /class="watch-tag"[^>]*>Sample video</);
  assert.match(w, /📷 /);
  assert.match(html, /href="#watch">▶ Watch the replay</);

  const lv = db.get("SELECT * FROM games WHERE status = 'live' ORDER BY id LIMIT 1");
  html = await page(`/games/${lv.id}`);
  w = watchOf(html);
  assert.match(w, /^<section class="watch is-live"/);
  assert.match(w, / autoplay muted loop aria-label="Live video: /);
  assert.match(w, /<span class="watch-live" aria-hidden="true"><span class="live-dot"><\/span> Live<\/span>/);
  assert.match(html, /href="#watch">▶ Watch live</);
  // the video alone, as an open page loads it again: never kept by a browser or a cache
  const r = await request(`/games/${lv.id}/video`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const part = (await r.text()).trim();
  assert.match(part, /^<section class="watch is-live"/);
  assert.ok(!/<html|<header|<footer/.test(part));
  assert.equal((await request('/games/999999/video')).status, 404);
  // and on the home team's own site
  const t = db.get('SELECT slug FROM teams WHERE id = ?', lv.home_team_id);
  const ts = await request(`/sites/${t.slug}/games/${lv.id}/video`);
  assert.equal(ts.status, 200);
  assert.match(await ts.text(), new RegExp(`data-video-url="/sites/${t.slug}/games/${lv.id}/video"`));

  const up = db.get("SELECT * FROM games WHERE status = 'scheduled' AND date > ? ORDER BY date, time LIMIT 1", fmt.todayISO(tz()));
  html = await page(`/games/${up.id}`);
  w = watchOf(html);
  assert.match(w, /^<section class="watch is-upcoming"/);
  assert.match(w, /<b>Streamed live on this page<\/b>/);
  assert.ok(!/<video|<iframe|Sign in/.test(w));
  assert.ok(!/gch-watch/.test(html), 'no button that only jumps to the strip under it');

  // a postponed game: nothing, but the place is kept for when it's back on
  db.update('games', up.id, { status: 'postponed' });
  assert.match(watchOf(await page(`/games/${up.id}`)), /^<section class="watch is-none"[^>]* data-video-key="none"[^>]* hidden>\s*<\/section>/);
  db.update('games', up.id, { status: 'scheduled' });
});

test('who can watch: everyone, or fans with a free account; league staff always', async () => {
  const admin = await as('admin');
  const fin = db.get("SELECT * FROM games WHERE status = 'final' ORDER BY date DESC, time DESC, id DESC LIMIT 1");
  const up = db.get("SELECT * FROM games WHERE status = 'scheduled' AND date > ? ORDER BY date, time LIMIT 1", fmt.todayISO(tz()));
  let r = await form('/admin/video/access', { video_access: 'account' }, { cookie: admin });
  assert.equal(r.status, 302);
  assert.match(flashOf(r), /^Fans need a free account to watch game video\.$/);
  assert.equal(getSettings().video_access, 'account');

  // a visitor is asked to sign in, and comes back to the video
  let w = watchOf(await page(`/games/${fin.id}`));
  assert.match(w, /data-video-key="replay:n:-:\d+:\d+"/);
  assert.ok(!/<video|<iframe/.test(w));
  assert.match(w, /<b>Sign in to watch the replay<\/b>/);
  assert.match(w, new RegExp(`href="/login\\?next=%2Fgames%2F${fin.id}%23watch">Sign in</a>`));
  assert.match(w, new RegExp(`href="/signup\\?next=%2Fgames%2F${fin.id}%23watch">Create a free account</a>`));
  w = watchOf(await page(`/games/${up.id}`));
  assert.match(w, /free with an account/);
  assert.match(w, />Sign in<\/a>/);
  assert.match(await page('/watch'), /Watching is free with an account\./);

  // a fan who signed in watches; their page is never kept by a shared cache
  const fan = await signupFan('watcher@example.test');
  const fr = await request(`/games/${fin.id}`, { cookie: fan });
  assert.equal(fr.headers.get('cache-control'), 'private, no-store');
  w = watchOf(await fr.text());
  assert.match(w, /data-video-key="replay:y:video:/);
  assert.match(w, /<video src=/);
  assert.match(watchOf(await (await request(`/games/${fin.id}/video`, { cookie: fan })).text()), /<video src=/);
  assert.ok(!/Watching is free with an account/.test(await page('/watch', fan)));
  // league staff
  const scorer = await as('scorer');
  assert.match(watchOf(await page(`/games/${fin.id}`, scorer)), /<video src=/);
  assert.match(watchOf(await page(`/games/${fin.id}`, admin)), /<video src=/);

  // only the choices there are (a pass is in passes.test.js), and only the office's to make
  r = await form('/admin/video/access', { video_access: 'vip' }, { cookie: admin });
  assert.match(flashOf(r), /^Choose who can watch$/);
  r = await form('/admin/video/access', { video_access: 'free' }, { cookie: scorer });
  assert.equal(r.status, 403);
  r = await form('/admin/video/access', { video_access: 'free' }, { cookie: fan });
  assert.equal(r.status, 302);
  assert.equal(getSettings().video_access, 'account');

  r = await form('/admin/video/access', { video_access: 'free' }, { cookie: admin });
  assert.match(flashOf(r), /^Everyone can watch game video\.$/);
  assert.match(watchOf(await page(`/games/${fin.id}`)), /<video src=/);
});

test('a recording goes to the game its camera was showing: under way, in the warm-up, or just ended', () => {
  const cam = addCamera('Matching Rink');
  const ts = teams(), D = '2027-02-13';
  const early = addGame({ date: D, time: '13:00', camera_id: cam, status: 'final', updated_at: sqlTime(at(D, '15:20')) });
  const late = addGame({ date: D, time: '19:00', camera_id: cam });
  // a game at another rink that evening is never this camera's
  const elsewhere = addGame({ date: D, time: '18:00', home: ts[4].id, away: ts[5].id });
  const m = (time, opt) => video.matchGame(cam, at(D, time), opt);
  assert.equal(m('12:45'), early, 'warm-up');
  assert.equal(m('13:40'), early, 'under way');
  assert.equal(m('10:00'), early, 'three hours early still counts');
  assert.equal(m('09:55'), null, 'too early for any game');
  assert.equal(m('15:24'), early, 'a few minutes after the final horn');
  assert.equal(m('15:50'), early, 'a reconnect after the game');
  assert.equal(m('18:10'), late, 'the evening game, not the one at the other rink');
  assert.equal(m('18:40'), late, "the second game's warm-up, not the first game's end");
  assert.equal(m('16:10'), late, 'well after the first game: the next one warming up');
  assert.equal(video.matchGame(cam, at('2027-02-14', '02:00')), null, 'long after both');
  // while recording: the camera's one live game, whatever the clock says
  db.update('games', late, { status: 'live' });
  assert.equal(video.matchGame(cam, at('2027-02-14', '02:00'), { live: true }), late);
  // two games left live by mistake: the clock decides
  db.update('games', early, { status: 'live' });
  assert.equal(video.matchGame(cam, at(D, '18:40'), { live: true }), late);
  assert.equal(video.matchGame(cam, at(D, '13:30'), { live: true }), early);
  db.update('games', early, { status: 'final' });
  db.update('games', late, { status: 'postponed' });
  assert.equal(m('18:40'), null, 'a postponed game shows nothing');
  db.update('games', late, { status: 'scheduled' });
  // the game's own camera, or else its home rink's
  assert.equal(video.cameraFor(gameOf(elsewhere)).id, ts[4].camera_id);
  db.update('games', elsewhere, { camera_id: cam });
  assert.equal(video.cameraFor(gameOf(elsewhere)).id, cam);
  assert.equal(m('18:10'), elsewhere, 'now it is on this camera, under way');
  db.update('games', elsewhere, { camera_id: null });

  // saving recordings: linked when made, updated as the video service finishes them
  const rec = { provider: 'cloudflare', videoId: 'match-a', cameraId: cam, status: 'processing', startedAt: at(D, '12:50') };
  let r = video.saveVideo(rec);
  assert.deepEqual([r.gameId, r.changed], [early, true]);
  assert.equal(videoOf('cloudflare', 'match-a').matched, 'auto');
  r = video.saveVideo({ ...rec, status: 'ready', duration: 7380 });
  assert.equal(r.changed, true);
  const ready = videoOf('cloudflare', 'match-a');
  assert.equal(ready.status, 'ready');
  assert.equal(ready.duration, 7380);
  assert.ok(ready.ready_at > 0);
  assert.equal(video.saveVideo({ ...rec, status: 'ready', duration: 7380 }).changed, false);
  // one with no game near waits, and is linked when its game is added
  const far = { provider: 'cloudflare', videoId: 'match-b', cameraId: cam, status: 'ready', startedAt: at('2027-02-20', '03:00') };
  assert.equal(video.saveVideo(far).gameId, null);
  assert.equal(videoOf('cloudflare', 'match-b').matched, null);
  const added = addGame({ date: '2027-02-20', time: '03:30', camera_id: cam });
  assert.equal(video.saveVideo(far).gameId, added);
  // what the office chose is never undone
  const row = videoOf('cloudflare', 'match-b');
  video.assignVideo(row, null);
  assert.deepEqual(heard(), [added]);
  assert.equal(video.saveVideo(far).gameId, null);
  assert.equal(videoOf('cloudflare', 'match-b').matched, 'office');

  db.run("DELETE FROM videos WHERE video_id IN ('match-a', 'match-b')");
  db.run('DELETE FROM games WHERE id IN (?, ?, ?, ?)', early, late, elsewhere, added);
  db.run('DELETE FROM cameras WHERE id = ?', cam);
});

test('a demo game that ends: its replay is coming, then its sample replay is ready', async () => {
  const ts = teams(), now = Date.now(), start = fmt.localParts(now - 2.5 * 3600e3, tz());
  const g = addGame({ date: start.date, time: start.time, home: ts[6].id, away: ts[7].id, status: 'live', period: 3, clock_remaining: 0, clock_running: 0, clock_set_at: now });
  assert.equal(video.stateOf(gameOf(g)).state, 'live');
  db.update('games', g, { status: 'final', updated_at: sqlTime(now) });
  let w = watchOf(await page(`/games/${g}`));
  assert.match(w, /^<section class="watch is-saving"/);
  assert.match(w, /<b>The replay is being saved<\/b>/);
  heard();
  assert.equal(video.demoTick(), 1);
  assert.deepEqual(heard(), [g]);
  w = watchOf(await page(`/games/${g}`));
  assert.match(w, /^<section class="watch is-replay"/);
  assert.equal(videoOf('demo', `demo-game-${g}`).camera_id, ts[6].camera_id);
});

test('the Watch page: games on now, coming up, and the replays, for every team or one', async () => {
  const home = await page('/');
  assert.match(home, /<li><a href="\/watch" class="">Watch<\/a><\/li>/);
  assert.match(home, /<a href="\/watch">Watch games<\/a>/);
  const html = await page('/watch');
  assert.match(html, /<li><a href="\/watch" class="active">Watch<\/a><\/li>/);
  for (const g of db.all("SELECT id FROM games WHERE status = 'live'")) assert.ok(html.includes(`data-game="${g.id}"`), `live game ${g.id}`);
  assert.match(html, /On now<\/h2>/);
  assert.match(html, /<h2>Coming up<\/h2>/);
  assert.match(html, /<h2>Replays<\/h2>/);
  const w = video.watchPage({});
  assert.equal(w.replays.length, 24);
  assert.equal(w.total, db.get("SELECT COUNT(DISTINCT game_id) AS n FROM videos WHERE status = 'ready' AND hidden = 0 AND game_id IS NOT NULL").n);
  assert.match(html, new RegExp(`Page 1 of ${w.pages}`));
  assert.ok(w.replays.every((x, i) => i === 0 || `${x.g.date} ${x.g.time}` <= `${w.replays[i - 1].g.date} ${w.replays[i - 1].g.time}`), 'newest first');
  assert.equal((await request(`/watch?page=${w.pages}`)).status, 200);
  // one team's games
  const t = teams()[2];
  const tw = video.watchPage({ teamId: t.id, per: 500 });
  assert.ok(tw.replays.length > 3);
  assert.ok([...tw.replays, ...tw.upcoming, ...tw.liveNow].every(x => x.g.home_team_id === t.id || x.g.away_team_id === t.id));
  const th = await page(`/watch?team=${t.id}`);
  assert.match(th, new RegExp(`<h1>Watch the ${t.name}</h1>`));
  assert.match(th, new RegExp(`<option value="${t.id}" selected>`));
});

test("the office's video pages, and who may open a camera's setup", async () => {
  const admin = await as('admin');
  for (const p of ['/admin/video', '/admin/video/replays', '/admin/video/replays?show=unassigned', '/admin/video/replays?show=hidden', '/admin/video/replays?show=failed', '/admin/video/replays?page=2']) {
    assert.equal((await request(p, { cookie: admin })).status, 200, p);
  }
  const html = await page('/admin/video', admin);
  assert.match(html, /Demo: sample video/);
  assert.match(html, /CLOUDFLARE_ACCOUNT_ID/);
  for (const c of db.all('SELECT id FROM cameras')) assert.ok(html.includes(`/admin/video/cameras/${c.id}"`));
  assert.match(await page('/admin', admin), /href="\/admin\/video"/);

  // a team manager: their own rink's camera, nothing else
  const mgr = await as('manager');
  const own = managerTeam().camera_id;
  const other = db.get('SELECT id FROM cameras WHERE id != ? ORDER BY id LIMIT 1', own).id;
  assert.equal((await request(`/admin/video/cameras/${own}`, { cookie: mgr })).status, 200);
  assert.match(await page('/admin', mgr), new RegExp(`href="/admin/video/cameras/${own}"`));
  for (const p of [`/admin/video/cameras/${other}`, '/admin/video', '/admin/video/replays']) assert.equal((await request(p, { cookie: mgr })).status, 403, p);
  let r = await form(`/admin/video/cameras/${own}`, { action: 'check' }, { cookie: mgr });
  assert.equal(r.status, 302);
  assert.match(flashOf(r), /^Only cameras connected to Cloudflare Stream can be checked\.$/);
  for (const action of ['save', 'connect', 'key', 'delete']) {
    r = await form(`/admin/video/cameras/${own}`, { action, name: 'Renamed' }, { cookie: mgr });
    assert.equal(r.status, 403, action);
  }
  assert.equal(cameraOf(own).name, managerTeam().arena);
  assert.equal((await form(`/admin/video/cameras/${other}`, { action: 'check' }, { cookie: mgr })).status, 403);
  // scorekeepers and fans: no
  const scorer = await as('scorer');
  assert.equal((await request(`/admin/video/cameras/${own}`, { cookie: scorer })).status, 403);
  const fan = await signupFan('camera-curious@example.test');
  r = await request(`/admin/video/cameras/${own}`, { cookie: fan });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/account');
  assert.equal((await request(`/admin/video/cameras/${own}`)).status, 302);

  // a camera added before the video service is set up waits, and its rink's games show nothing
  const t = teams()[3], oldCam = t.camera_id;
  r = await form('/admin/video/cameras', { name: 'New Rink Camera', team: String(t.id) }, { cookie: admin });
  const nc = db.get("SELECT * FROM cameras WHERE name = 'New Rink Camera'");
  assert.equal(r.headers.get('location'), `/admin/video/cameras/${nc.id}`);
  assert.match(flashOf(r), /^Camera added\. It gets its stream key once Cloudflare Stream is connected\.$/);
  assert.equal(nc.provider, 'none');
  assert.equal(db.get('SELECT camera_id FROM teams WHERE id = ?', t.id).camera_id, nc.id);
  assert.match(await page(`/admin/video/cameras/${nc.id}`, admin), /Not connected/);
  const hg = db.get("SELECT * FROM games WHERE home_team_id = ? AND status = 'scheduled' AND camera_id IS NULL ORDER BY date, time LIMIT 1", t.id);
  assert.match(watchOf(await page(`/games/${hg.id}`)), /^<section class="watch is-none"/);
  r = await form('/admin/video/cameras', { name: '  ' }, { cookie: admin });
  assert.match(flashOf(r), /^Give the camera a name/);
  // renamed, and the teams it streams
  r = await form(`/admin/video/cameras/${nc.id}`, { action: 'save', name: 'New Rink Camera', team: [String(t.id)] }, { cookie: admin });
  assert.match(flashOf(r), /^Saved\. It streams the home games of 1 team\.$/);
  // the camera the team left streams nobody now, and can go
  r = await form(`/admin/video/cameras/${oldCam}`, { action: 'delete' }, { cookie: admin });
  assert.equal(r.headers.get('location'), '/admin/video');
  assert.match(flashOf(r), /removed\. Its replays stay on their game pages\.$/);
  assert.equal(cameraOf(oldCam), undefined);
  assert.equal((await request(`/admin/video/cameras/${oldCam}`, { cookie: admin })).status, 404);

  // a game at a neutral rink: another camera, chosen on the game's page
  const neutral = teams()[5].camera_id;
  const fields = { home_team_id: hg.home_team_id, away_team_id: hg.away_team_id, date: hg.date, time: hg.time, game_type: hg.game_type || 'regular' };
  assert.match(await page(`/admin/games/${hg.id}`, admin), /<select name="camera_id"><option value="">The home rink&#39;s: New Rink Camera<\/option>/);
  heard();
  r = await form(`/admin/games/${hg.id}`, { ...fields, camera_id: String(neutral) }, { cookie: admin });
  assert.match(flashOf(r), /^Game saved/);
  assert.equal(gameOf(hg.id).camera_id, neutral);
  assert.ok(heard().includes(hg.id), 'open pages of the game load its video again');
  assert.match(watchOf(await page(`/games/${hg.id}`)), /^<section class="watch is-upcoming"/);
  r = await form(`/admin/games/${hg.id}`, { ...fields, camera_id: '99999' }, { cookie: admin });
  assert.equal(gameOf(hg.id).camera_id, null, 'a camera that does not exist: the home rink\'s');
});

test('recordings in the office: moved to another game, hidden and shown again; sample replays stay', async () => {
  const admin = await as('admin');
  // two finished games, a later than b, both long over: from before yesterday, since just after
  // midnight a game from last night can still be inside its "replay coming" minutes
  const pick = "SELECT g.* FROM games g JOIN videos v ON v.game_id = g.id AND v.provider = 'demo' WHERE g.status = 'final' AND g.date < ? ORDER BY g.date DESC, g.time DESC, g.id DESC LIMIT 1";
  const a = db.get(pick, fmt.addDays(fmt.todayISO(tz()), -1)), b = db.get(pick, a.date);
  const v = videoOf('demo', `demo-game-${a.id}`);
  heard();
  let r = await form(`/admin/video/replays/${v.id}`, { action: 'assign', game_id: String(b.id) }, { cookie: admin });
  assert.equal(r.headers.get('location'), '/admin/video/replays');
  assert.match(flashOf(r), /now shows on that game's page/);
  assert.deepEqual([videoOf('demo', v.video_id).game_id, videoOf('demo', v.video_id).matched], [b.id, 'office']);
  assert.deepEqual(heard().sort(), [a.id, b.id].sort());
  // b has two parts now; a has none, and doesn't get another sample
  let w = watchOf(await page(`/games/${b.id}`));
  assert.match(w, /<nav class="watch-parts" aria-label="Parts of the replay">/);
  assert.match(w, new RegExp(`href="/games/${b.id}\\?part=${v.id}#watch">Part 2</a>`));
  w = watchOf(await page(`/games/${b.id}?part=${v.id}`));
  assert.match(w, new RegExp(`\\?part=${v.id}#watch" aria-current="true">Part 2`));
  assert.match(w, new RegExp(`data-video-key="replay:y:video:${v.id}:`));
  assert.equal(video.demoTick(), 0);
  assert.match(watchOf(await page(`/games/${a.id}`)), /^<section class="watch is-none"/);
  // linked to no game: listed apart
  r = await form(`/admin/video/replays/${v.id}`, { action: 'assign', game_id: '', show: 'unassigned' }, { cookie: admin });
  assert.equal(r.headers.get('location'), '/admin/video/replays?show=unassigned');
  assert.match(flashOf(r), /isn't linked to a game now/);
  assert.equal(videoOf('demo', v.video_id).game_id, null);
  assert.match(await page('/admin/video/replays?show=unassigned', admin), new RegExp(`action="/admin/video/replays/${v.id}"`));
  r = await form(`/admin/video/replays/${v.id}`, { action: 'assign', game_id: '999999' }, { cookie: admin });
  assert.match(flashOf(r), /^That game was not found$/);
  await form(`/admin/video/replays/${v.id}`, { action: 'assign', game_id: String(a.id) }, { cookie: admin });
  assert.equal(videoOf('demo', v.video_id).game_id, a.id);

  // hidden: gone from the game page and the Watch page, kept in the office
  r = await form(`/admin/video/replays/${v.id}`, { action: 'hide' }, { cookie: admin });
  assert.match(flashOf(r), /^Hidden: fans no longer see this recording\.$/);
  assert.match(watchOf(await page(`/games/${a.id}`)), /^<section class="watch is-none"/);
  assert.ok(!video.watchPage({ teamId: a.home_team_id, per: 500 }).replays.some(x => x.g.id === a.id));
  assert.match(await page('/admin/video/replays?show=hidden', admin), new RegExp(`action="/admin/video/replays/${v.id}"`));
  r = await form(`/admin/video/replays/${v.id}`, { action: 'show' }, { cookie: admin });
  assert.match(flashOf(r), /^Fans can see this recording again\.$/);
  assert.match(watchOf(await page(`/games/${a.id}`)), /^<section class="watch is-replay"/);
  assert.ok(video.watchPage({ teamId: a.home_team_id, per: 500 }).replays.some(x => x.g.id === a.id));
  // a sample replay can't be deleted (it would only come back)
  r = await form(`/admin/video/replays/${v.id}`, { action: 'delete' }, { cookie: admin });
  assert.match(flashOf(r), /^Sample replays come back on their own: hide one instead\.$/);
  assert.ok(videoOf('demo', v.video_id));
  // the office's alone
  assert.equal((await form(`/admin/video/replays/${v.id}`, { action: 'hide' }, { cookie: await as('scorer') })).status, 403);
  assert.equal((await form(`/admin/video/replays/${v.id}`, { action: 'hide' }, { cookie: await as('manager') })).status, 403);
  assert.equal(videoOf('demo', v.video_id).hidden, 0);
});

// ---------------------------------------------------------------------------
// Cloudflare Stream
// ---------------------------------------------------------------------------
test('connecting Cloudflare Stream: the token checked, a key to sign video links with, replay notices, and the cameras waiting', async () => {
  const admin = await as('admin');
  let r = await form('/admin/video/connect', {}, { cookie: admin });
  assert.match(flashOf(r), /^Add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_STREAM_TOKEN to the site's variables first/);
  assert.equal(cfs.calls.length, 0);
  assert.equal((await hook('{}', signed('{}'))).status, 404, 'no notices before the service is connected');

  useCloudflare();
  let html = await page('/admin/video', admin);
  assert.match(html, /Cloudflare Stream: press Connect/);
  assert.match(html, /<dd>acct01…<\/dd>/);
  assert.ok(!html.includes(ACCOUNT) && !html.includes(TOKEN), 'the account is shortened and the token never shown');
  // a wrong token: Cloudflare says so, and so does the page
  cfs.token = 'another-token';
  r = await form('/admin/video/connect', {}, { cookie: admin });
  assert.match(flashOf(r), /^Couldn't connect: Cloudflare said: Authentication error \(code 10000\)$/);
  assert.equal(getSecret('stream.check').ok, false);
  assert.match(await page('/admin/video', admin), /Last try: Cloudflare said: Authentication error \(code 10000\)/);
  assert.equal(video.playable(), false);

  cfs.token = TOKEN;
  cfs.calls.length = 0;
  r = await form('/admin/video/connect', {}, { cookie: admin });
  assert.match(flashOf(r), /^Cloudflare Stream is connected, 1 camera got its stream key\.$/);
  assert.deepEqual(cfs.calls.map(c => `${c.method} ${c.path}`), ['GET /live_inputs', 'POST /keys', 'PUT /webhook', 'POST /live_inputs']);
  assert.ok(cfs.calls.every(c => c.auth === `Bearer ${TOKEN}` && c.account === ACCOUNT));
  assert.deepEqual(cfs.calls[2].body, { notificationUrl: `${base}/hooks/video` });
  assert.deepEqual(cfs.calls[3].body.recording, { mode: 'automatic', requireSignedURLs: true, timeoutSeconds: 0 });
  assert.match(cfs.calls[3].body.meta.name, / · New Rink Camera$/);
  const key = getSecret('stream.key');
  assert.match(key.id, /^key1/);
  assert.equal(getSecret('stream.webhook').secret, cfs.hookSecret);
  assert.equal(getSecret('stream.customer'), CUSTOMER);
  assert.equal(video.playable(), true);
  const nc = db.get("SELECT * FROM cameras WHERE name = 'New Rink Camera'");
  assert.equal(nc.provider, 'cloudflare');
  const li = cfs.inputs.get(nc.input_id);
  assert.deepEqual(video.parseIngest(nc), { rtmps: { url: li.rtmps.url, key: li.rtmps.streamKey }, srt: { url: li.srt.url, id: li.srt.streamId, pass: li.srt.passphrase }, webrtc: li.webRTC.url });
  assert.ok(db.get("SELECT COUNT(*) AS n FROM cameras WHERE provider = 'demo'").n > 5, 'demo cameras are connected one at a time');
  html = await page('/admin/video', admin);
  assert.match(html, /✓ Cloudflare Stream connected/);
  assert.match(html, /Replay notices need the site's public https address/);

  // again: the same key; and when Cloudflare won't send notices, the site says it checks itself
  cfs.calls.length = 0;
  cfs.fail = (method, path) => path === '/webhook' ? [400, 10012, 'notificationUrl must be https'] : null;
  r = await form('/admin/video/connect', {}, { cookie: admin });
  cfs.fail = null;
  assert.deepEqual(cfs.calls.map(c => `${c.method} ${c.path}`), ['GET /live_inputs', 'PUT /webhook']);
  assert.equal(getSecret('stream.key').id, key.id);
  assert.match(flashOf(r), /^Cloudflare Stream is connected, but it won't send notices when replays are ready \(Cloudflare said: notificationUrl must be https \(code 10012\)\), so the site checks for them every few minutes instead\.$/);
  r = await form('/admin/video/connect', {}, { cookie: admin });
  assert.match(flashOf(r), /^Cloudflare Stream is connected\.$/);
});

test("a camera's page gives its address and stream key, to the office and the team that plays there", async () => {
  const admin = await as('admin'), mgr = await as('manager');
  const own = managerTeam().camera_id;
  let r = await form(`/admin/video/cameras/${own}`, { action: 'connect' }, { cookie: admin });
  assert.match(flashOf(r), /^Connected to Cloudflare Stream\./);
  const c = cameraOf(own);
  assert.equal(c.provider, 'cloudflare');
  const li = cfs.inputs.get(c.input_id);
  for (const who of [admin, mgr]) {
    const html = await page(`/admin/video/cameras/${own}`, who);
    assert.ok(html.includes(`<code data-copy-src>${li.rtmps.url}</code>`));
    assert.ok(html.includes(`<code class="secret" data-copy-src data-secret>${li.rtmps.streamKey}</code>`));
    assert.ok(html.includes(li.srt.passphrase));
    assert.match(html, /Check now/);
    assert.equal(/New stream key/.test(html), who === admin, 'a new key is the office\'s to make');
  }
  // checking it asks Cloudflare
  li.status = 'connected';
  r = await form(`/admin/video/cameras/${own}`, { action: 'check' }, { cookie: mgr });
  assert.match(flashOf(r), /^The camera is sending video now\.$/);
  assert.equal(cameraOf(own).state, 'on');
  li.status = null;
  r = await form(`/admin/video/cameras/${own}`, { action: 'check' }, { cookie: mgr });
  assert.match(flashOf(r), /^The camera isn't sending video right now\.$/);
  assert.equal(cameraOf(own).state, 'off');
  cfs.fail = () => [500, 10002, 'Internal error'];
  r = await form(`/admin/video/cameras/${own}`, { action: 'check' }, { cookie: mgr });
  cfs.fail = null;
  assert.match(flashOf(r), /^Cloudflare said: Internal error \(code 10002\)$/);
  assert.match(cameraOf(own).error, /Internal error/);
  assert.match(await page('/admin/video', admin), /⚠ Cloudflare said: Internal error/);
  await form(`/admin/video/cameras/${own}`, { action: 'check' }, { cookie: mgr });
  assert.equal(cameraOf(own).error, null);
  // nowhere fans can see
  const g = db.get("SELECT id FROM games WHERE home_team_id = ? AND status = 'scheduled' ORDER BY date LIMIT 1", managerTeam().id);
  for (const p of ['/', '/watch', `/games/${g.id}`, `/games/${g.id}/video`]) {
    const html = await page(p);
    assert.ok(!html.includes(li.rtmps.streamKey) && !html.includes(li.srt.passphrase), p);
  }
});

let cam, game;   // a camera at a neutral rink, and a game it shows today
test('on and off air: the site asks Cloudflare while a game is near, and game pages play the camera with a signed link', async () => {
  const admin = await as('admin');
  let r = await form('/admin/video/cameras', { name: 'Neutral Rink' }, { cookie: admin });
  cam = db.get("SELECT * FROM cameras WHERE name = 'Neutral Rink'");
  assert.equal(r.headers.get('location'), `/admin/video/cameras/${cam.id}`);
  assert.match(flashOf(r), /^Camera added\. Give the address and stream key below/);
  assert.equal(cam.provider, 'cloudflare');
  await form('/admin/video/cameras', { name: 'Quiet Rink' }, { cookie: admin });
  const quiet = db.get("SELECT * FROM cameras WHERE name = 'Quiet Rink'");
  const li = cfs.inputs.get(cam.input_id);
  const ts = teams(), now = fmt.localParts(Date.now(), tz());
  game = addGame({ date: now.date, time: now.time, camera_id: cam.id, home: ts[8].id, away: ts[9].id });

  cfs.calls.length = 0;
  await video.serviceTick();
  assert.equal(asked('GET', `/live_inputs/${cam.input_id}`), 1, 'its game starts now');
  assert.equal(asked('GET', `/live_inputs/${quiet.input_id}`), 0, 'no game near: not asked');
  assert.match(watchOf(await page(`/games/${game}`)), /^<section class="watch is-upcoming"/);

  // the encoder starts: on air, and open pages of the game hear of it
  li.status = 'connected';
  heard();
  await video.serviceTick();
  assert.equal(cameraOf(cam.id).state, 'on');
  assert.ok(heard().includes(game));
  let w = watchOf(await page(`/games/${game}`));
  assert.match(w, /^<section class="watch is-pregame"/);
  const src = srcOf(w);
  const u = new URL(src);
  assert.equal(u.origin, cdn);
  const [, tok, rest] = u.pathname.split('/');
  assert.equal(rest, 'iframe');
  assert.equal(u.searchParams.get('autoplay'), 'true');
  assert.equal(u.searchParams.get('muted'), 'true');
  assert.match(u.searchParams.get('primaryColor'), /^#[0-9a-f]{6}$/i);
  // the link: signed with the key Cloudflare gave, for this camera, good for 8 hours
  const [h, p, s] = tok.split('.');
  const head = JSON.parse(Buffer.from(h, 'base64url')), claims = JSON.parse(Buffer.from(p, 'base64url'));
  assert.deepEqual(head, { alg: 'RS256', kid: getSecret('stream.key').id });
  assert.deepEqual(Object.keys(claims).sort(), ['exp', 'kid', 'sub']);
  assert.equal(claims.sub, cam.input_id);
  assert.equal(claims.kid, head.kid);
  assert.ok(Math.abs(claims.exp - (Date.now() / 1000 + 8 * 3600)) < 120);
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), keyPair.publicKey, Buffer.from(s, 'base64url')));
  assert.ok(!crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}x`), keyPair.publicKey, Buffer.from(s, 'base64url')));
  // the next viewer gets the same link: one for everyone watching, for a while
  assert.equal(srcOf(watchOf(await page(`/games/${game}`))), src);
  assert.match(w, /<span class="watch-cam">📷 Neutral Rink<\/span>/);

  // under way
  db.update('games', game, { status: 'live', period: 1, clock_remaining: 1200, clock_running: 0, clock_set_at: Date.now() });
  w = watchOf(await page(`/games/${game}`));
  assert.match(w, new RegExp(`data-video-key="live:y:iframe::${cam.id}"`));
  assert.match(w, /<span class="watch-live"/);
  assert.match(w, /title="Live video: /);
  // the encoder stops mid-game: waiting, and the page will play it when it's back
  li.status = 'client_disconnect';
  heard();
  await video.serviceTick();
  assert.equal(cameraOf(cam.id).state, 'off');
  assert.ok(heard().includes(game));
  w = watchOf(await page(`/games/${game}`));
  assert.match(w, /^<section class="watch is-waiting"/);
  assert.match(w, /<b>Waiting for the video<\/b>/);
  assert.match(w, /The camera at Neutral Rink isn't sending video right now/);
  li.status = 'reconnected';
  await video.serviceTick();
  assert.match(watchOf(await page(`/games/${game}`)), /^<section class="watch is-live"/);
  // unchanged: nobody is told anything
  heard();
  await video.serviceTick();
  assert.deepEqual(heard(), []);
  // a camera sending video is asked even with no game near, until it stops
  cfs.inputs.get(quiet.input_id).status = 'connected';
  db.run("UPDATE cameras SET state = 'on' WHERE id = ?", quiet.id);
  cfs.calls.length = 0;
  await video.serviceTick();
  assert.equal(asked('GET', `/live_inputs/${quiet.input_id}`), 1);
  cfs.inputs.get(quiet.input_id).status = null;
  await video.serviceTick();
  assert.equal(cameraOf(quiet.id).state, 'off');
  cfs.calls.length = 0;
  await video.serviceTick();
  assert.equal(asked('GET', `/live_inputs/${quiet.input_id}`), 0);
});

test('recordings become the replay: found by asking Cloudflare, in parts when the camera reconnected', async () => {
  const li = cfs.inputs.get(cam.input_id), g0 = gameOf(game), start = at(g0.date, g0.time);
  // recording while the game is on
  const v1 = addCfVideo(uid(), cam.input_id, start - 10 * MIN, 'live-inprogress');
  heard();
  await video.serviceTick();
  const r1 = videoOf('cloudflare', v1.uid);
  assert.deepEqual([r1.status, r1.game_id, r1.camera_id, r1.matched], ['recording', game, cam.id, 'auto']);
  assert.ok(heard().includes(game));
  assert.match(watchOf(await page(`/games/${game}`)), /^<section class="watch is-live"/);
  // the final horn; the encoder stops; the recording is still being saved
  db.update('games', game, { status: 'final', updated_at: sqlTime(Date.now()) });
  li.status = 'client_disconnect';
  assert.match(watchOf(await page(`/games/${game}`)), /^<section class="watch is-saving"/);
  // saved: the replay plays, from a signed link, with a picture from the video until it starts
  Object.assign(v1, { readyToStream: true, duration: 5400.4, status: { state: 'ready', pctComplete: '100.000000' } });
  heard();
  await video.serviceTick();
  assert.equal(videoOf('cloudflare', v1.uid).status, 'ready');
  assert.equal(videoOf('cloudflare', v1.uid).duration, 5400);
  assert.ok(heard().includes(game));
  let w = watchOf(await page(`/games/${game}`));
  assert.match(w, /^<section class="watch is-replay"/);
  let u = new URL(srcOf(w));
  const sub = t => JSON.parse(Buffer.from(t.split('.')[1], 'base64url')).sub;
  assert.equal(sub(u.pathname.split('/')[1]), v1.uid);
  assert.equal(u.searchParams.get('autoplay'), null);
  const poster = new URL(u.searchParams.get('poster'));
  assert.equal(poster.origin, cdn);
  assert.match(poster.pathname, /^\/[\w-]+\.[\w-]+\.[\w-]+\/thumbnails\/thumbnail\.jpg$/);
  assert.equal(sub(poster.pathname.split('/')[1]), v1.uid);
  assert.equal(poster.search, '?time=600s&height=360');
  assert.match(w, /<span class="watch-len">1 h 30 min<\/span>/);
  assert.ok(!/Sample video/.test(w));

  // the camera dropped and came back: a second part
  const v2 = addCfVideo(uid(), cam.input_id, start - 4 * MIN, 'ready', 1200);
  await video.serviceTick();
  const r2 = videoOf('cloudflare', v2.uid);
  assert.equal(r2.game_id, game);
  w = watchOf(await page(`/games/${game}`));
  assert.match(w, />Part 1 · 1 h 30 min<\/a>/);
  assert.match(w, />Part 2 · 20 min<\/a>/);
  w = watchOf(await page(`/games/${game}?part=${r2.id}`));
  assert.equal(sub(new URL(srcOf(w)).pathname.split('/')[1]), v2.uid);
  assert.match(w, new RegExp(`part=${r2.id}#watch" aria-current="true">Part 2`));
  const card = video.watchPage({ teamId: gameOf(game).home_team_id }).replays.find(x => x.g.id === game);
  assert.deepEqual([card.parts, card.duration, card.sample], [2, 6600, false]);
  assert.equal(new URL(card.thumb).origin, cdn);
  assert.match(await page(`/watch?team=${gameOf(game).home_team_id}`), /1 h 50 min · 2 parts/);

  // a recording from another camera's input is never taken, even if the list sends it
  cfs.listFilter = false;
  const stray = addCfVideo(uid(), 'f'.repeat(32), start, 'ready', 300);
  await video.serviceTick();
  cfs.listFilter = true;
  assert.equal(videoOf('cloudflare', stray.uid), undefined);
  cfs.videos.delete(stray.uid);
  // a list that won't filter by live input: the site asks the live input for its recordings
  cfs.listBroken = true;
  const failed = addCfVideo(uid(), cam.input_id, start + 20 * MIN, 'error');
  failed.status.errorReasonText = 'The file was not recognized as a valid video file.';
  cfs.calls.length = 0;
  await video.serviceTick();
  cfs.listBroken = false;
  assert.equal(asked('GET', `/live_inputs/${cam.input_id}/videos`), 1);
  const rf = videoOf('cloudflare', failed.uid);
  assert.deepEqual([rf.status, rf.error, rf.game_id], ['error', 'The file was not recognized as a valid video file.', game]);
  assert.match(watchOf(await page(`/games/${game}`)), />Part 2 · 20 min<\/a>/, 'a failed recording is not a part');
  assert.ok(!/Part 3/.test(watchOf(await page(`/games/${game}`))));
  assert.match(await page('/admin/video/replays?show=failed', await as('admin')), /The file was not recognized as a valid video file\./);

  // one still being saved when no notice came: asked about now and then, until it's ready
  const pending = addCfVideo(uid(), 'e'.repeat(32), start + 30 * MIN, 'inprogress');
  video.saveVideo({ provider: 'cloudflare', videoId: pending.uid, cameraId: cam.id, status: 'processing', startedAt: start + 30 * MIN });
  cfs.calls.length = 0;
  await video.serviceTick();
  assert.equal(asked('GET', `/${pending.uid}`), 1);
  await video.serviceTick();
  assert.equal(asked('GET', `/${pending.uid}`), 1, 'not again within two minutes');
  Object.assign(pending, { readyToStream: true, duration: 30, status: { state: 'ready' } });
  await video.serviceTick(Date.now() + 3 * MIN);
  assert.equal(asked('GET', `/${pending.uid}`), 2);
  assert.equal(videoOf('cloudflare', pending.uid).status, 'ready');
  // and one deleted at Cloudflare meanwhile
  video.saveVideo({ provider: 'cloudflare', videoId: 'd'.repeat(32), cameraId: cam.id, status: 'processing', startedAt: start + 40 * MIN });
  await video.serviceTick(Date.now() + 6 * MIN);
  assert.deepEqual([videoOf('cloudflare', 'd'.repeat(32)).status, videoOf('cloudflare', 'd'.repeat(32)).error], ['error', 'Deleted at the video service']);
  db.run('DELETE FROM videos WHERE video_id IN (?, ?)', pending.uid, 'd'.repeat(32));
});

test('notices from Cloudflare: only signed ones, recent, about a camera of this site', async () => {
  const D = fmt.addDays(gameOf(game).date, -1);
  const prev = addGame({ date: D, time: '19:00', camera_id: cam.id, status: 'final', updated_at: sqlTime(at(D, '21:30')) });
  const v = cfVideo(uid(), cam.input_id, at(D, '18:50'), 'ready', 7000);
  const body = JSON.stringify(v);
  assert.equal((await hook(body)).status, 401, 'no signature');
  assert.equal((await hook(body, signed(body, { secret: 'whsec_wrong' }))).status, 401, 'signed with another secret');
  assert.equal((await hook(body, signed(body, { time: Math.floor(Date.now() / 1000) - 3600 }))).status, 401, 'an old notice played again');
  const good = signed(body);
  assert.equal((await hook(body, good.slice(0, -1) + (good.endsWith('0') ? '1' : '0'))).status, 401, 'tampered');
  assert.equal((await hook(body + ' ', signed(body))).status, 401, 'a changed body');
  assert.equal(videoOf('cloudflare', v.uid), undefined);
  assert.equal((await hook('not json', signed('not json'))).status, 400);
  // about another account's live input: thanks, but nothing to do
  const stranger = cfVideo(uid(), 'c'.repeat(32), at(D, '18:50'), 'ready', 100), other = JSON.stringify(stranger);
  let r = await hook(other, signed(other));
  assert.equal(r.status, 200);
  assert.equal(videoOf('cloudflare', stranger.uid), undefined);
  // a replay is ready: saved, on the game it shows, and its open pages hear of it
  heard();
  r = await hook(body, signed(body));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  const row = videoOf('cloudflare', v.uid);
  assert.deepEqual([row.status, row.duration, row.game_id, row.camera_id], ['ready', 7000, prev, cam.id]);
  assert.deepEqual(heard(), [prev]);
  assert.match(watchOf(await page(`/games/${prev}`)), /^<section class="watch is-replay"/);
  // the same notice again changes nothing
  await hook(body, signed(body));
  assert.deepEqual(heard(), []);
  // also as Cloudflare may wrap it
  const v2 = cfVideo(uid(), cam.input_id, at(D, '20:40'), 'ready', 900);
  const wrapped = JSON.stringify({ video: v2 });
  assert.equal((await hook(wrapped, signed(wrapped))).status, 200);
  assert.equal(videoOf('cloudflare', v2.uid).game_id, prev);
});

test('a new stream key, and deleting recordings and cameras at Cloudflare too', async () => {
  const admin = await as('admin');
  const old = cameraOf(cam.id).input_id;
  let r = await form(`/admin/video/cameras/${cam.id}`, { action: 'key' }, { cookie: admin });
  assert.match(flashOf(r), /^New stream key made\. The old one no longer works/);
  const c = cameraOf(cam.id);
  assert.notEqual(c.input_id, old);
  assert.equal(c.old_inputs, old);
  assert.ok(!cfs.inputs.has(old), 'the old live input is gone at Cloudflare');
  assert.equal(video.parseIngest(c).rtmps.key, cfs.inputs.get(c.input_id).rtmps.streamKey);
  // a recording made with the old key still belongs to this camera
  const late = cfVideo(uid(), old, at(gameOf(game).date, gameOf(game).time) + 50 * MIN, 'ready', 60);
  const body = JSON.stringify(late);
  await hook(body, signed(body));
  assert.equal(videoOf('cloudflare', late.uid).camera_id, cam.id);
  // live video comes from the new input
  db.update('games', game, { status: 'live' });
  cfs.inputs.get(c.input_id).status = 'connected';
  await video.serviceTick();
  const w = watchOf(await page(`/games/${game}`));
  assert.equal(JSON.parse(Buffer.from(new URL(srcOf(w)).pathname.split('/')[1].split('.')[1], 'base64url')).sub, c.input_id);
  cfs.inputs.get(c.input_id).status = null;
  db.update('games', game, { status: 'final' });

  // deleting a recording: at Cloudflare, then here
  cfs.videos.set(late.uid, late);
  const row = videoOf('cloudflare', late.uid);
  heard();
  r = await form(`/admin/video/replays/${row.id}`, { action: 'delete' }, { cookie: admin });
  assert.match(flashOf(r), /^Recording deleted, here and at Cloudflare\.$/);
  assert.equal(videoOf('cloudflare', late.uid), undefined);
  assert.ok(!cfs.videos.has(late.uid));
  assert.deepEqual(heard(), [game]);
  // Cloudflare can't: kept here, and the office is told why
  const keep = videoOf('cloudflare', [...cfs.videos.values()].find(v => v.liveInput === old && videoOf('cloudflare', v.uid)).uid);
  cfs.fail = method => method === 'DELETE' ? [500, 10002, 'Internal error'] : null;
  r = await form(`/admin/video/replays/${keep.id}`, { action: 'delete' }, { cookie: admin });
  cfs.fail = null;
  assert.match(flashOf(r), /^Couldn't delete it: Cloudflare said: Internal error \(code 10002\)$/);
  assert.ok(videoOf('cloudflare', keep.video_id));
  // already gone at Cloudflare: removed here all the same
  cfs.videos.delete(keep.video_id);
  r = await form(`/admin/video/replays/${keep.id}`, { action: 'delete' }, { cookie: admin });
  assert.match(flashOf(r), /^Recording deleted/);
  assert.equal(videoOf('cloudflare', keep.video_id), undefined);

  // removing the camera: its live input goes, its replays stay on their games
  const replays = db.all('SELECT id, game_id FROM videos WHERE camera_id = ? AND status = ?', cam.id, 'ready');
  assert.ok(replays.length >= 2);
  r = await form(`/admin/video/cameras/${cam.id}`, { action: 'delete' }, { cookie: admin });
  assert.match(flashOf(r), /^Camera "Neutral Rink" removed\./);
  assert.ok(!cfs.inputs.has(c.input_id));
  assert.equal(cameraOf(cam.id), undefined);
  assert.ok(replays.every(v => db.get('SELECT camera_id, game_id FROM videos WHERE id = ?', v.id).camera_id === null));
  assert.match(watchOf(await page(`/games/${game}`)), /^<section class="watch is-replay"/);
  assert.ok(!/📷/.test(watchOf(await page(`/games/${game}`))));
});

test('pages open on a game hear when its video changes', async () => {
  const g = db.get("SELECT g.id FROM games g JOIN videos v ON v.game_id = g.id AND v.provider = 'demo' WHERE g.status = 'final' ORDER BY g.id LIMIT 1");
  const other = db.get("SELECT id FROM games WHERE status = 'final' AND id != ? ORDER BY id LIMIT 1", g.id);
  const listen = async ids => {
    const ac = new AbortController();
    const r = await fetch(`${base}/api/live?games=${ids}`, { signal: ac.signal, headers: { 'X-Forwarded-For': nextAddr() } });
    const reader = r.body.getReader(), dec = new TextDecoder();
    const s = { text: '', ac };
    s.until = async (re, ms = 3000) => {
      const end = Date.now() + ms;
      while (!re.test(s.text) && Date.now() < end) {
        const next = await Promise.race([reader.read(), new Promise(res => setTimeout(() => res({ timeout: true }), Math.max(1, end - Date.now())))]);
        if (next.timeout || next.done) break;
        s.text += dec.decode(next.value);
      }
      return re.test(s.text);
    };
    await s.until(/retry: /);
    return s;
  };
  const mine = await listen(g.id), others = await listen(other.id);
  const admin = await as('admin');
  const v = db.get('SELECT * FROM videos WHERE game_id = ? AND provider = ?', g.id, 'demo');
  await form(`/admin/video/replays/${v.id}`, { action: 'hide' }, { cookie: admin });
  assert.ok(await mine.until(/event: video/), mine.text);
  assert.match(mine.text, new RegExp(`event: video\\ndata: \\{"id":${g.id}\\}\\n\\n`));
  assert.ok(!(await others.until(/event: video/, 300)), 'pages of other games hear nothing');
  await form(`/admin/video/replays/${v.id}`, { action: 'show' }, { cookie: admin });
  mine.ac.abort();
  others.ac.abort();
});

test("without the video service, its cameras and replays aren't offered; with no video at all, the menu has no Watch", async () => {
  const cf = db.get("SELECT * FROM videos WHERE provider = 'cloudflare' AND status = 'ready' AND game_id IS NOT NULL AND game_id != ? LIMIT 1", game);
  assert.match(watchOf(await page(`/games/${cf.game_id}`)), /^<section class="watch is-replay"/);
  delete process.env.CLOUDFLARE_STREAM_TOKEN;
  assert.equal(video.playable(), false);
  assert.match(watchOf(await page(`/games/${cf.game_id}`)), /^<section class="watch is-none"/);
  assert.ok(!video.watchPage({ per: 1000 }).replays.some(x => x.g.id === cf.game_id));
  const mgrCam = cameraOf(managerTeam().camera_id);
  assert.equal(video.usable(mgrCam), false);
  // the office page says what's missing
  assert.match(await page('/admin/video', await as('admin')), /Not set up|CLOUDFLARE_STREAM_TOKEN/);
  useCloudflare();
  assert.equal(video.playable(), true);

  // a league with no cameras and no replays has no Watch in its menu
  db.run('DELETE FROM videos');
  db.run('DELETE FROM cameras');
  const home = await page('/');
  assert.ok(!/href="\/watch"/.test(home));
  assert.equal(video.enabled(), false);
  const fin = db.get("SELECT id FROM games WHERE status = 'final' LIMIT 1");
  const html = await page(`/games/${fin.id}`);
  assert.match(watchOf(html), /^<section class="watch is-none"/);
  assert.ok(!/gch-watch/.test(html));
});
