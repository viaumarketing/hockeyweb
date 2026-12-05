'use strict';
// Score images: a game's final-score picture for Instagram, Facebook and X (wide, and square), which is
// also the picture a shared link to the game shows. Drawn here: the score font, the drawing and the PNG
// file are this site's own code.
process.env.SHARE_IMAGES_PER_MINUTE = '3';   // new images one address can have drawn in a minute (tried at the end)
require('./_env');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const app = require('../server');
const db = require('../src/db');
const games = require('../src/lib/games');
const share = require('../src/lib/share');
const png = require('../src/lib/gfx/png');
const font = require('../src/lib/gfx/font');
const { currentSeason } = require('../src/lib/settings');

let base, server;
test.before(async () => {
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); });
let addr = 20;
const request = (p, headers = {}) => fetch(base + p, { redirect: 'manual', headers: { 'X-Forwarded-For': `198.51.100.${addr++ % 250}`, ...headers } });

const season = currentSeason();
const finalGame = (type = 'regular', ft = null) => db.get(`SELECT * FROM games WHERE season_id = ? AND status = 'final' AND game_type = ?${ft ? ' AND final_type = ?' : ''} ORDER BY date DESC, id DESC LIMIT 1`,
  ...[season.id, type, ft].filter(Boolean)) || db.get(`SELECT * FROM games WHERE status = 'final' AND game_type = ? ORDER BY date DESC, id DESC LIMIT 1`, type);
const scheduled = () => db.get("SELECT * FROM games WHERE season_id = ? AND status = 'scheduled' ORDER BY date DESC, id DESC LIMIT 1", season.id);
const at = (img, x, y) => { const o = 4 * (y * img.w + x); return [img.data[o], img.data[o + 1], img.data[o + 2]]; };
const colors = img => { const s = new Set(); for (let i = 0; i < img.data.length; i += 4) s.add(img.data.readUInt32BE(i)); return s.size; };

test('what a score image says, from the game sheet', () => {
  const g = finalGame();
  const d = share.data(g.id);
  assert.match(d.status, /^FINAL(\/OT|\/SO)?$/);
  assert.equal(d.home.score, g.home_score);
  assert.equal(d.away.score, g.away_score);
  assert.equal(d.winner, g.home_score > g.away_score ? 'home' : 'away');
  assert.match(d.home.record, /^\d+-\d+-\d+-\d+$/);
  assert.ok(d.stars.length && d.stars[0].name === d.stars[0].name.toUpperCase());
  assert.equal(d.scheduled, null);

  const p = finalGame('playoff');
  const pd = share.data(p.id);
  assert.match(pd.round, /GAME \d+$/);
  assert.match(pd.series, /^(SERIES TIED \d-\d|\w[\w ]* (LEAD|WIN) SERIES \d-\d)$/);
  assert.equal(pd.home.record, '', 'no records in the playoffs');

  const s = scheduled();
  const sd = share.data(s.id);
  assert.equal(sd.status, '');
  assert.equal(sd.home.score, null);
  assert.match(sd.scheduled.time, /^\d{1,2}:\d{2} [AP]M$|^TIME TBA$/);
  assert.equal(share.data(999999), null);
  assert.equal(share.url(999999), '');
});

test('the wide and the square image of a game, cached by version', async () => {
  share._clear();
  const g = finalGame();
  const v = share.version(g.id);
  assert.match(v, /^[0-9a-f]{12}$/);
  assert.equal(share.url(g.id), `/games/${g.id}/share.png?v=${v}`);
  assert.equal(share.url(g.id, 'square'), `/games/${g.id}/square.png?v=${v}`);

  const r = await request(`/games/${g.id}/share.png`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.equal(r.headers.get('cache-control'), 'public, max-age=300', 'without its version: a few minutes');
  assert.equal(r.headers.get('etag'), `"wide-${v}"`);
  assert.equal(r.headers.get('content-disposition'), `inline; filename="game-${g.id}.png"`);
  const img = png.decode(Buffer.from(await r.arrayBuffer()));
  assert.deepEqual([img.w, img.h], [1200, 630]);
  assert.ok(colors(img) > 500, 'a picture, not a blank');
  assert.deepEqual(at(img, 4, 4).map(c => c < 40), [true, true, true], 'the dark band at the top');

  const kept = await request(share.url(g.id));
  assert.equal(kept.headers.get('cache-control'), 'public, max-age=31536000, immutable', 'its own version: kept for good');
  assert.equal((await request(`/games/${g.id}/share.png?v=${v}`, { 'If-None-Match': `"wide-${v}"` })).status, 304);

  const sq = await request(share.url(g.id, 'square'));
  assert.equal(sq.status, 200);
  assert.equal(sq.headers.get('content-disposition'), `inline; filename="game-${g.id}-square.png"`);
  const simg = png.decode(Buffer.from(await sq.arrayBuffer()));
  assert.deepEqual([simg.w, simg.h], [1080, 1080]);

  // and the team sites have them at their own addresses
  const slug = db.get('SELECT slug FROM teams WHERE id = ?', g.home_team_id).slug;
  const t = await request(`/sites/${slug}/games/${g.id}/share.png`);
  assert.equal(t.status, 200);
  assert.equal(t.headers.get('content-type'), 'image/png');

  for (const bad of ['/games/999999/share.png', '/games/0/square.png', '/games/abc/share.png', '/games/1.5/share.png']) {
    assert.equal((await request(bad)).status, 404, bad);
  }
});

test("a game page's link preview is its score image, and it changes with the score", async () => {
  share._clear();
  const g = scheduled();
  const page = async () => (await request(`/games/${g.id}`)).text();
  let html = await page();
  assert.ok(html.includes(`<meta property="og:image" content="${base}${share.url(g.id)}">`) || new RegExp(`og:image" content="https?://[^"]+${share.url(g.id).replace(/[?.]/g, '\\$&')}"`).test(html));
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);

  const v1 = share.version(g.id);
  const S = tid => db.all("SELECT r.player_id AS id FROM roster r JOIN players p ON p.id = r.player_id WHERE r.season_id = ? AND r.team_id = ? AND r.status NOT IN ('released', 'traded') AND p.position != 'G' ORDER BY r.player_id", season.id, tid);
  games.startGame(g.id);
  assert.equal(share.data(g.id).status, 'LIVE · 1ST');
  const v2 = share.version(g.id);
  games.addEvent(g.id, { type: 'goal', team_id: g.home_team_id, period: 1, elapsed: 200, player_id: S(g.home_team_id)[0].id, strength: 'EV' });
  const v3 = share.version(g.id);
  assert.equal(share.data(g.id).home.score, 1);
  assert.equal(new Set([v1, v2, v3]).size, 3, 'a new version with each change');
  // an old address still gets the picture (the current one), for a few minutes at a time
  const old = await request(`/games/${g.id}/share.png?v=${v1}`);
  assert.equal(old.status, 200);
  assert.equal(old.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(old.headers.get('etag'), `"wide-${v3}"`);
  html = await page();
  assert.ok(html.includes(`/games/${g.id}/share.png?v=${v3}"`));
  games.finalize(g.id, 'REG');
  assert.equal(share.data(g.id).status, 'FINAL');
  assert.notEqual(share.version(g.id), v3);
});

test("a team's uploaded PNG logo is in the picture; other logos get the drawn shield", () => {
  share._clear();
  const g = finalGame();
  // a magenta square with a clear border (trimmed away), 64 x 64
  const w = 64, rgba = Buffer.alloc(w * w * 4);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) if (x >= 8 && x < 56 && y >= 8 && y < 56) rgba.set([255, 0, 255, 255], 4 * (y * w + x));
  fs.writeFileSync(path.join(db.UPLOAD_DIR, 'test-logo.png'), png.encode(w, w, rgba, { alpha: true }));
  fs.writeFileSync(path.join(db.UPLOAD_DIR, 'test-logo.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]));
  const before = db.get('SELECT logo_url FROM teams WHERE id = ?', g.home_team_id).logo_url;
  // magenta pixels where the home team's logo goes (centred at 1000, 244 in the wide image)
  const magenta = () => {
    const img = png.decode(share.image(g.id, 'wide').buf);
    let n = 0;
    for (let y = 144; y < 344; y++) for (let x = 900; x < 1100; x++) { const [r, gg, b] = at(img, x, y); if (r > 235 && gg < 20 && b > 235) n++; }
    return n;
  };
  try {
    db.run('UPDATE teams SET logo_url = ? WHERE id = ?', '/uploads/test-logo.png', g.home_team_id);
    assert.ok(magenta() > 190 * 190, 'the logo, trimmed and fitted to its box');
    for (const other of ['/uploads/test-logo.jpg', 'https://example.com/logo.png', '/uploads/../test-logo.png', '/uploads/missing.png']) {
      db.run('UPDATE teams SET logo_url = ? WHERE id = ?', other, g.home_team_id);
      assert.equal(magenta(), 0, other);
    }
  } finally {
    db.run('UPDATE teams SET logo_url = ? WHERE id = ?', before, g.home_team_id);
  }
});

test('one address can have only so many new images drawn in a minute', async () => {
  share._clear();
  const ids = db.all("SELECT id FROM games WHERE status = 'final' ORDER BY id LIMIT 8").map(r => r.id);
  const get = (id, kind, ip) => fetch(`${base}/games/${id}/${kind === 'square' ? 'square' : 'share'}.png`, { headers: { 'X-Forwarded-For': ip } });
  const A = '203.0.113.7';
  for (const id of ids.slice(0, 3)) assert.equal((await get(id, 'wide', A)).status, 200);
  const busy = await get(ids[3], 'wide', A);
  assert.equal(busy.status, 503);
  assert.equal(busy.headers.get('retry-after'), '30');
  assert.equal(busy.headers.get('cache-control'), 'no-store');
  assert.equal((await get(ids[0], 'wide', A)).status, 200, 'an image already drawn is no trouble');
  assert.equal((await get(ids[3], 'wide', '203.0.113.8')).status, 200, 'another address can');
  // everyone together: four times one address's share (12 here, 4 of them drawn already)
  let n = 30;
  for (const [id, kind] of [...ids.slice(4).map(id => [id, 'wide']), ...ids.slice(0, 4).map(id => [id, 'square'])]) {
    assert.equal((await get(id, kind, `203.0.113.${n++}`)).status, 200);
  }
  assert.equal((await get(ids[4], 'square', `203.0.113.${n}`)).status, 503);
});

// small PNGs written by other programs (Pillow and ImageMagick), and their pixels as Pillow reads them:
// name, width, height, the file, its RGBA bytes
const FIXTURES = [
  // palette, 4 bits, with transparent entries (tRNS), 6x3
  ["p4trns", 6, 3,
    "iVBORw0KGgoAAAANSUhEUgAAAAYAAAADBAMAAABCL2PIAAAAJFBMVEUVjwsAAAs1HQsrH30RRwsa2MRqOgtGZDBXq1V7gVWfVwuwnnp1hrXYAAAADHRSTlP/FP///0D//1CMyP8+TEWHAAAAFElEQVR4nGMQymJgMjVkZeBgYAYAB9MA9TZi7ZoAAAAASUVORK5CYII=",
    "00000b14351d0bff6a3a0bff9f570bc8158f0bff158f0bff11470bff466430ff7b81558cb09e7aff158f0bff1ad8c440158f0bff57ab5550158f0bff158f0bff158f0bff2b1f7dff"],
  // grey, 1 bit, 10x2
  ["g1", 10, 2,
    "iVBORw0KGgoAAAANSUhEUgAAAAoAAAACAQAAAABJGnB9AAAADklEQVR4nGOc+ZzF+AsACAsCrchQ6GEAAAAASUVORK5CYII=",
    "ffffffff000000ff000000ffffffffffffffffff000000ff000000ffffffffffffffffff000000ffffffffffffffffff000000ff000000ffffffffffffffffff000000ff000000ffffffffffffffffff"],
  // grey and alpha, 3x2
  ["la", 3, 2,
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAQAAAA3fa6RAAAAFklEQVR4nGNkFFF8rcjAaPBflUG1FwAUaANL14wjzAAAAABJRU5ErkJggg==",
    "01010114222222ff434343ff303030ff555555ff7a7a7a8c"],
  // RGB with one colour transparent (tRNS), 3x2
  ["rgbtrns", 3, 2,
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAABnRSTlMANQAdAAuES9nMAAAAHElEQVR4nGNkYOA2lWUwlWVgEXRnEJRVFZRVBQAPCQGzAaYDRwAAAABJRU5ErkJggg==",
    "00000bff351d0b006a3a0bff11470bff466430ff7b8155ff"],
  // interlaced (Adam7), 9x9
  ["adam7", 9, 9,
    "iVBORw0KGgoAAAANSUhEUgAAAAkAAAAJCAIAAAEY9KHRAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRAD/AP8A/6C9p5MAAADeSURBVBjTY2Rg4F7xgoGhw4LbQMGb4UoJN/OnomUMLjLcEhOi37CsZs6y4uacyMbiIqMhIRPA8Kko+tiz3wxKfdw9J+Z/YzJOsDl+qiyayUWGwUVGw0UmwEWmwkVmAaOpLHeWFQMEMYSvDj349KW2fO3USEGGSsv5j4uP+659v/25OMPs4y9ZGZfmWyfeLJVl2BtqrN7fPPHk5d/MyoyC7tymsqpYEYtSH4OSrJeSbL6SbL6SrK8phNHHpiQbAJPrm6Ike09JVkNJtkhJdqeSLJuSbABj+UduU1lmrAgAk8RJSsWIZMgAAAAASUVORK5CYII=",
    "00000bff351d0bff6a3a0bff9f570bffd4740bff09910bff3eae0bff73cb0bffa8e80bff11470bff466430ff7b8155ffb09e7affe5bb9fff1ad8c4ff4ff5e9ff84120effb92f33ff228e0bff57ab55ff8cc89fffc1e5e9fff60233ff2b1f7dff603cc7ff955911ffca765bff33d50bff68f27aff9d0fe9ffd22c58ff0749c7ff3c6636ff7183a5ffa6a014ffdbbd83ff441c0bff79399fffae5633ffe373c7ff18905bff4dadefff82ca83ffb7e717ffec04abff55630bff8a80c4ffbf9d7dfff4ba36ff29d7efff5ef4a8ff931161ffc82e1afffd4bd3ff66aa0bff9bc7e9ffd0e4c7ff0501a5ff3a1e83ff6f3b61ffa4583fffd9751dff0e92fbff77f10bffac0e0effe12b11ff164814ff4b6517ff80821affb59f1dffeabc20ff1fd923ff88380bffbd5533fff2725bff278f83ff5cacabff91c9d3ffc6e6fbfffb0323ff30204bff"],
  // RGBA, 16 bits a sample, 3x2
  ["rgba16", 3, 2,
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACEAYAAADN5LpZAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRP///////wlY99wAAAAxSURBVAjXY2RgYGDg5hYRMTWVlWVgeP0aQjMwsAgKurszMLx+LSgoK6uqysAAoXt7AbT4CE6t82qYAAAAAElFTkSuQmCC",
    "00000b14351d0bff6a3a0bff11470bff466430ff7b81558c"],
  // RGBA and grey, 16 bits a sample with a different high and low byte (a sample keeps its high byte), 3x2
  ["rgba16-bytes", 3, 2,
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACEAYAAADN5LpZAAAAIGNIUk0AAHomAACAhAAA+gAAAIDoAAB1MAAA6mAAADqYAAAXcJy6UTwAAAAGYktHRP///////wlY99wAAAA9SURBVAjXATIAzf8AEqv+AYAA//8A/3+Aw6VAAKvNAQLwDwD+AFpan2AP8OfRMxGId24s//4AAf8AK3yQADrNFdRwiaxbAAAAAElFTkSuQmCC",
    "12fe80ff007fc340ab01f0005a9f0fe733886eff00ff2b90"],
  ["grey16", 3, 2,
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACEAAAAADoj+WFAAAAAmJLR0T//xSrMc0AAAAWSURBVAjXYxZa/XUNIwMDw//DSxmZACRoBM0NUEYQAAAAAElFTkSuQmCC",
    "121212fffefefeff808080ff000000ffc3c3c3ff010101ff"],
];

test('the PNG reader: every kind of PNG a team might upload', () => {
  for (const [name, w, h, b64, rgba] of FIXTURES) {
    const img = png.decode(Buffer.from(b64, 'base64'));
    assert.deepEqual([img.w, img.h], [w, h], name);
    assert.equal(img.data.toString('hex'), rgba, name);
  }
  // what this site writes, it reads back
  const W = 37, H = 23, src = Buffer.alloc(W * H * 4);
  for (let i = 0; i < src.length; i++) src[i] = (i * 2654435761 >>> 24) & 255;
  assert.ok(png.decode(png.encode(W, H, src, { alpha: true })).data.equals(src));
  const opaque = png.decode(png.encode(W, H, src));
  for (let i = 0; i < W * H; i++) assert.deepEqual([...opaque.data.subarray(4 * i, 4 * i + 4)], [...src.subarray(4 * i, 4 * i + 3), 255]);
  // and anything else is refused, not trusted
  const good = Buffer.from(FIXTURES[0][3], 'base64');
  assert.throws(() => png.decode(Buffer.from('GIF89a, not a PNG at all, but long enough to read')), /png: not a PNG/);
  assert.throws(() => png.decode(good.subarray(0, good.length - 30)), /^Error: png: /);
  assert.throws(() => png.decode(Buffer.from(FIXTURES[4][3], 'base64'), { maxPixels: 80 }), /png: picture too large/);
  const huge = Buffer.from(good);
  huge.writeUInt32BE(100000, 16);   // the header says 100000 pixels wide
  assert.throws(() => png.decode(huge), /^Error: png: /);
  // picture data that stops a little short of the end
  const chunk = (type, data) => {
    const c = Buffer.alloc(12 + data.length);
    c.writeUInt32BE(data.length, 0); c.write(type, 4, 'latin1'); data.copy(c, 8);
    c.writeUInt32BE(zlib.crc32(c.subarray(4, 8 + data.length)), 8 + data.length);
    return c;
  };
  const file = raw => Buffer.concat([good.subarray(0, 8), chunk('IHDR', Buffer.from([0, 0, 0, 4, 0, 0, 0, 2, 8, 2, 0, 0, 0])), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  const rows = Buffer.alloc(2 * (1 + 4 * 3), 77);   // 4 x 2, RGB: each row a filter byte (0) and its pixels
  rows[0] = rows[13] = 0;
  assert.deepEqual([...png.decode(file(rows)).data.subarray(28, 32)], [77, 77, 77, 255]);
  assert.throws(() => png.decode(file(rows.subarray(0, rows.length - 2))), /^Error: png: damaged PNG$/);
});

test('the lettering: kerning, accents and characters the font lacks', () => {
  const f = font.face(800);
  const width = s => font.shape(f, s).width;
  const glyph = s => { const g = font.shape(f, s).glyphs[0]; return `${f.fonts.indexOf(g.font)}:${g.glyph}`; };
  assert.ok(width('AV') < width('A') + width('V'), 'A and V are set closer together');
  assert.equal(width('HH'), 2 * width('H'));
  const q = glyph('?');
  for (const ch of ['é', 'Ł', 'ß', 'ệ', 'Ø']) assert.notEqual(glyph(ch), q, ch);
  assert.equal(glyph('日'), q, 'a character the font lacks is drawn as ?');
  assert.equal(width('Amélie'), width('Amélie'), 'an accent typed separately is the same letter');
  assert.equal(width(''), 0);
});
