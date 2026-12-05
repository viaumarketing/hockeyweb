'use strict';
// PNG files for the score images: writing them, and reading a team's uploaded PNG logo.
// node:zlib does the compression; the rest is the PNG format (https://www.w3.org/TR/png/).
const zlib = require('zlib');

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const bad = (why = 'damaged PNG') => new Error(`png: ${why}`);

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(zlib.crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// rgba: w*h*4 bytes. The picture is saved without its alpha channel unless alpha is asked for.
// Each row gets the filter that makes it smallest (the usual sum-of-differences guess).
function encode(w, h, rgba, { alpha = false, level = 6 } = {}) {
  const bpp = alpha ? 4 : 3, stride = w * bpp;
  const rows = Buffer.alloc(h * stride);
  if (alpha) rgba.copy ? rgba.copy(rows, 0, 0, h * stride) : rows.set(rgba.subarray(0, h * stride));
  else for (let i = 0, o = 0, n = w * h; i < n; i++, o += 3) { rows[o] = rgba[4 * i]; rows[o + 1] = rgba[4 * i + 1]; rows[o + 2] = rgba[4 * i + 2]; }
  const raw = Buffer.alloc(h * (stride + 1));
  const trial = [0, 1, 2, 3, 4].map(() => Buffer.alloc(stride));
  const zero = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const cur = rows.subarray(y * stride, (y + 1) * stride), up = y ? rows.subarray((y - 1) * stride, y * stride) : zero;
    let best = 0, bestScore = Infinity;
    for (let f = 0; f < 5; f++) {
      const t = trial[f];
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, b = up[i], c = i >= bpp ? up[i - bpp] : 0;
        let v = cur[i];
        if (f === 1) v -= a;
        else if (f === 2) v -= b;
        else if (f === 3) v -= (a + b) >> 1;
        else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v -= pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        v &= 255;
        t[i] = v;
        score += v < 128 ? v : 256 - v;
        if (score >= bestScore) break;
      }
      if (score < bestScore) { bestScore = score; best = f; }
    }
    // the winner ran to the end of the row (a filter stops early only once it is losing)
    raw[y * (stride + 1)] = best;
    trial[best].copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}

// An uploaded PNG as { w, h, data: RGBA bytes }. Any PNG (every colour type and depth, interlaced or
// not), within a size limit: the file is someone's upload, so nothing in it is trusted.
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
function decode(buf, { maxPixels = 4096 * 4096 } = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 45 || !buf.subarray(0, 8).equals(SIG)) throw bad('not a PNG');
  let p = 8, hdr = null, palette = null, trns = null;
  const idat = [];
  let idatLen = 0;
  while (p + 12 <= buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8);
    if (p + 12 + len > buf.length) throw bad();
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') hdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), depth: data[8], ctype: data[9], interlace: data[12] };
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') { idat.push(data); idatLen += len; }
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (!hdr || !idat.length) throw bad();
  const { w, h, depth, ctype, interlace } = hdr;
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }[ctype];
  if (!channels || !depths.includes(depth) || interlace > 1) throw bad('unsupported PNG');
  if (!w || !h || w * h > maxPixels) throw bad('picture too large');
  if (ctype === 3 && !palette) throw bad();
  const bitsPP = channels * depth, bpp = Math.max(1, bitsPP >> 3);
  const passes = interlace ? ADAM7.map(([x0, y0, dx, dy]) => ({ x0, y0, dx, dy, w: Math.ceil(Math.max(0, w - x0) / dx), h: Math.ceil(Math.max(0, h - y0) / dy) })) : [{ x0: 0, y0: 0, dx: 1, dy: 1, w, h }];
  let expect = 0;
  for (const ps of passes) if (ps.w && ps.h) expect += ps.h * (1 + Math.ceil(ps.w * bitsPP / 8));
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat, idatLen), { maxOutputLength: expect + 1024 }); } catch { throw bad(); }
  if (raw.length < expect) throw bad();
  const out = Buffer.alloc(w * h * 4);
  const max = (1 << depth) - 1;
  let off = 0;
  for (const ps of passes) {
    if (!ps.w || !ps.h) continue;
    const stride = Math.ceil(ps.w * bitsPP / 8);
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < ps.h; y++) {
      const f = raw[off], row = Buffer.from(raw.subarray(off + 1, off + 1 + stride));
      off += 1 + stride;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        if (f === 1) row[i] += a;
        else if (f === 2) row[i] += b;
        else if (f === 3) row[i] += (a + b) >> 1;
        else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); row[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        else if (f !== 0) throw bad();
      }
      prev = row;
      // samples, each 0-255 (16-bit ones keep their high byte; tRNS compares the full value)
      const sample = (x, ch) => {
        if (depth === 8) return row[x * channels + ch];
        if (depth === 16) return row[(x * channels + ch) * 2];
        const bit = (x * channels + ch) * depth;
        return ((row[bit >> 3] >> (8 - depth - (bit & 7))) & max) * (ctype === 3 ? 1 : 255 / max);
      };
      const full = (x, ch) => (depth === 16 ? row.readUInt16BE((x * channels + ch) * 2) : depth === 8 ? row[x * channels + ch] : (row[((x * channels + ch) * depth) >> 3] >> (8 - depth - (((x * channels + ch) * depth) & 7))) & max);
      const yy = ps.y0 + y * ps.dy;
      for (let x = 0; x < ps.w; x++) {
        const o = 4 * (yy * w + ps.x0 + x * ps.dx);
        let r, g, bl, al = 255;
        if (ctype === 3) {
          const k = sample(x, 0);
          if (3 * k + 2 >= palette.length) { r = g = bl = 0; } else { r = palette[3 * k]; g = palette[3 * k + 1]; bl = palette[3 * k + 2]; }
          if (trns && k < trns.length) al = trns[k];
        } else if (ctype === 0 || ctype === 4) {
          r = g = bl = sample(x, 0);
          if (ctype === 4) al = sample(x, 1);
          else if (trns && trns.length >= 2 && full(x, 0) === trns.readUInt16BE(0)) al = 0;
        } else {
          r = sample(x, 0); g = sample(x, 1); bl = sample(x, 2);
          if (ctype === 6) al = sample(x, 3);
          else if (trns && trns.length >= 6 && full(x, 0) === trns.readUInt16BE(0) && full(x, 1) === trns.readUInt16BE(2) && full(x, 2) === trns.readUInt16BE(4)) al = 0;
        }
        out[o] = r; out[o + 1] = g; out[o + 2] = bl; out[o + 3] = al;
      }
    }
  }
  return { w, h, data: out };
}

module.exports = { encode, decode };
