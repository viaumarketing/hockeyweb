'use strict';
// Reads the site's own web fonts (public/fonts, WOFF2) for the score images: Brotli from node:zlib,
// then the glyph outlines, the character map, the widths and the kerning. No package needed.
//
// WOFF2: https://www.w3.org/TR/WOFF2/ (the glyf table arrives "transformed": split into streams).
// The outlines are TrueType quadratic curves in font units, y up.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT',
  'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT',
  'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty',
  'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];

const bad = (why = 'damaged font') => new Error(`font: ${why}`);

class Reader {
  constructor(b) { this.b = b; this.p = 0; }
  u8() { if (this.p >= this.b.length) throw bad(); return this.b[this.p++]; }
  u16() { const v = this.b.readUInt16BE(this.p); this.p += 2; return v; }
  i16() { const v = this.b.readInt16BE(this.p); this.p += 2; return v; }
  u32() { const v = this.b.readUInt32BE(this.p); this.p += 4; return v; }
  skip(n) { this.p += n; if (this.p > this.b.length) throw bad(); }
  base128() {   // UIntBase128: 7 bits a byte, high bit set while more follow
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const c = this.u8();
      if (i === 0 && c === 0x80) throw bad();
      v = v * 128 + (c & 0x7f);
      if (v > 0xffffffff) throw bad();
      if (!(c & 0x80)) return v;
    }
    throw bad();
  }
  u255() {      // 255UInt16
    const c = this.u8();
    if (c === 253) return this.u16();
    if (c === 255) return 253 + this.u8();
    if (c === 254) return 506 + this.u8();
    return c;
  }
}

// the tables of a WOFF2 file, decompressed: { tag: { data, transformed } }
function unpack(buf) {
  const r = new Reader(buf);
  if (r.u32() !== 0x774f4632) throw bad('not a WOFF2 font');
  const flavor = r.u32();
  r.skip(4);
  const numTables = r.u16();
  r.skip(2 + 4);
  const compressed = r.u32();
  r.skip(4 + 20);
  const dir = [];
  for (let i = 0; i < numTables; i++) {
    const flags = r.u8();
    let tag = TAGS[flags & 63];
    if ((flags & 63) === 63) { tag = buf.toString('latin1', r.p, r.p + 4); r.skip(4); }
    const version = flags >> 6;
    const orig = r.base128();
    let length = orig, transformed = false;
    // glyf and loca are transformed unless version 3; any other table only when its version isn't 0
    if ((tag === 'glyf' || tag === 'loca') ? version === 0 : version !== 0) { length = r.base128(); transformed = true; }
    dir.push({ tag, length, transformed });
  }
  if (flavor === 0x74746366) throw bad('font collections are not read');
  const data = zlib.brotliDecompressSync(buf.subarray(r.p, r.p + compressed), { maxOutputLength: 64 << 20 });
  const t = {};
  let off = 0;
  for (const d of dir) {
    if (off + d.length > data.length) throw bad();
    t[d.tag] = { data: data.subarray(off, off + d.length), transformed: d.transformed };
    off += d.length;
  }
  return t;
}

// A glyph: { contours: [[x, y, on, x, y, on, ...]] } or { parts: [{ glyph, m: [a, b, c, d, dx, dy] }] }
function compositeParts(r) {
  const parts = [];
  let more = true, instructions = false;
  while (more) {
    const flags = r.u16(), glyph = r.u16();
    let dx, dy;
    if (flags & 1) { dx = r.i16(); dy = r.i16(); } else { dx = (r.u8() << 24) >> 24; dy = (r.u8() << 24) >> 24; }
    if (!(flags & 2)) { dx = 0; dy = 0; }   // points matched by number: rare, placed as is
    let a = 1, b = 0, c = 0, d = 1;
    const f2 = () => r.i16() / 16384;
    if (flags & 0x08) { a = d = f2(); } else if (flags & 0x40) { a = f2(); d = f2(); } else if (flags & 0x80) { a = f2(); b = f2(); c = f2(); d = f2(); }
    parts.push({ glyph, m: [a, b, c, d, dx, dy] });
    more = !!(flags & 0x20);
    if (flags & 0x100) instructions = true;
  }
  return { parts, instructions };
}

function glyfTransformed(buf) {
  const h = new Reader(buf);
  h.skip(2);
  h.u16();   // option flags (an overlap bitmap may follow the streams: not needed here)
  const numGlyphs = h.u16();
  h.skip(2);
  const sizes = [];
  for (let i = 0; i < 7; i++) sizes.push(h.u32());
  let off = h.p;
  const streams = sizes.map(n => { if (off + n > buf.length) throw bad(); const s = new Reader(buf.subarray(off, off + n)); off += n; return s; });
  const [nContours, nPoints, flagS, glyphS, compS] = streams;
  const glyphs = new Array(numGlyphs);
  for (let i = 0; i < numGlyphs; i++) {
    const nc = nContours.i16();
    if (nc === 0) { glyphs[i] = { contours: [] }; continue; }
    if (nc < 0) {
      const { parts, instructions } = compositeParts(compS);
      if (instructions) glyphS.u255();
      glyphs[i] = { parts };
      continue;
    }
    const counts = [];
    for (let j = 0; j < nc; j++) counts.push(nPoints.u255());
    const contours = [];
    let x = 0, y = 0;
    for (const n of counts) {
      const pts = [];
      for (let k = 0; k < n; k++) {
        let flag = flagS.u8();
        const on = !(flag >> 7);
        flag &= 0x7f;
        const sign = (f, v) => ((f & 1) ? v : -v);
        let dx, dy;
        if (flag < 10) { dx = 0; dy = sign(flag, ((flag & 14) << 7) + glyphS.u8()); }
        else if (flag < 20) { dx = sign(flag, (((flag - 10) & 14) << 7) + glyphS.u8()); dy = 0; }
        else if (flag < 84) {
          const b0 = flag - 20, b1 = glyphS.u8();
          dx = sign(flag, 1 + (b0 & 0x30) + (b1 >> 4));
          dy = sign(flag >> 1, 1 + ((b0 & 0x0c) << 2) + (b1 & 0x0f));
        } else if (flag < 120) {
          const b0 = flag - 84, b1 = glyphS.u8(), b2 = glyphS.u8();
          dx = sign(flag, 1 + (Math.floor(b0 / 12) << 8) + b1);
          dy = sign(flag >> 1, 1 + (((b0 % 12) >> 2) << 8) + b2);
        } else if (flag < 124) {
          const b1 = glyphS.u8(), b2 = glyphS.u8(), b3 = glyphS.u8();
          dx = sign(flag, (b1 << 4) + (b2 >> 4));
          dy = sign(flag >> 1, ((b2 & 0x0f) << 8) + b3);
        } else {
          const b1 = glyphS.u8(), b2 = glyphS.u8(), b3 = glyphS.u8(), b4 = glyphS.u8();
          dx = sign(flag, (b1 << 8) + b2);
          dy = sign(flag >> 1, (b3 << 8) + b4);
        }
        x += dx; y += dy;
        pts.push(x, y, on ? 1 : 0);
      }
      contours.push(pts);
    }
    glyphS.u255();   // the hinting instructions' length: the instructions aren't used
    glyphs[i] = { contours };
  }
  return glyphs;
}

// an untransformed glyf table, found through loca
function glyfPlain(glyf, loca, longOffsets, numGlyphs) {
  const at = i => (longOffsets ? loca.readUInt32BE(4 * i) : loca.readUInt16BE(2 * i) * 2);
  const glyphs = new Array(numGlyphs);
  for (let i = 0; i < numGlyphs; i++) {
    const start = at(i), end = at(i + 1);
    if (end <= start) { glyphs[i] = { contours: [] }; continue; }
    const r = new Reader(glyf.subarray(start, end));
    const nc = r.i16();
    r.skip(8);
    if (nc < 0) { glyphs[i] = { parts: compositeParts(r).parts }; continue; }
    const ends = [];
    for (let j = 0; j < nc; j++) ends.push(r.u16());
    const n = nc ? ends[nc - 1] + 1 : 0;
    r.skip(r.u16());
    const flags = [];
    while (flags.length < n) {
      const f = r.u8();
      flags.push(f);
      if (f & 8) for (let k = r.u8(); k > 0; k--) flags.push(f);
    }
    const xs = [], ys = [];
    let v = 0;
    for (const f of flags) { v += (f & 2) ? ((f & 16) ? r.u8() : -r.u8()) : ((f & 16) ? 0 : r.i16()); xs.push(v); }
    v = 0;
    for (const f of flags) { v += (f & 4) ? ((f & 32) ? r.u8() : -r.u8()) : ((f & 32) ? 0 : r.i16()); ys.push(v); }
    const contours = [];
    let k = 0;
    for (const e of ends) {
      const pts = [];
      for (; k <= e; k++) pts.push(xs[k], ys[k], flags[k] & 1);
      contours.push(pts);
    }
    glyphs[i] = { contours };
  }
  return glyphs;
}

function parseCmap(b) {
  const map = new Map();
  const n = b.readUInt16BE(2);
  let best = null;
  for (let i = 0; i < n; i++) {
    const pid = b.readUInt16BE(4 + 8 * i), eid = b.readUInt16BE(6 + 8 * i), off = b.readUInt32BE(8 + 8 * i);
    if (!(pid === 0 || (pid === 3 && (eid === 1 || eid === 10)))) continue;
    const format = b.readUInt16BE(off);
    if ((format === 4 || format === 12) && (!best || format > best.format)) best = { off, format };
  }
  if (!best) return map;
  const o = best.off;
  if (best.format === 4) {
    const segX2 = b.readUInt16BE(o + 6);
    const ends = o + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
    for (let s = 0; s < segX2 / 2; s++) {
      const end = b.readUInt16BE(ends + 2 * s), start = b.readUInt16BE(starts + 2 * s);
      const delta = b.readUInt16BE(deltas + 2 * s), ro = b.readUInt16BE(ranges + 2 * s);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let g = 0;
        if (!ro) g = (c + delta) & 0xffff;
        else { g = b.readUInt16BE(ranges + 2 * s + ro + 2 * (c - start)); if (g) g = (g + delta) & 0xffff; }
        if (g) map.set(c, g);
      }
    }
  } else {
    const groups = b.readUInt32BE(o + 12);
    for (let i = 0; i < groups; i++) {
      const start = b.readUInt32BE(o + 16 + 12 * i), end = b.readUInt32BE(o + 20 + 12 * i), g0 = b.readUInt32BE(o + 24 + 12 * i);
      for (let c = start; c <= end && c - start < 0x10000; c++) map.set(c, g0 + c - start);
    }
  }
  return map;
}

// Pair kerning from the GPOS table's 'kern' feature (pair adjustment lookups, formats 1 and 2)
function gposKerning(b) {
  const features = b.readUInt16BE(6), lookupList = b.readUInt16BE(8);
  const wanted = new Set();
  for (let i = 0, n = b.readUInt16BE(features); i < n; i++) {
    const rec = features + 2 + 6 * i;
    if (b.toString('latin1', rec, rec + 4) !== 'kern') continue;
    const f = features + b.readUInt16BE(rec + 4);
    for (let j = 0, m = b.readUInt16BE(f + 2); j < m; j++) wanted.add(b.readUInt16BE(f + 4 + 2 * j));
  }
  const lookups = [];
  for (const li of [...wanted].sort((x, y) => x - y)) {
    const l = lookupList + b.readUInt16BE(lookupList + 2 + 2 * li);
    const type = b.readUInt16BE(l), subs = [];
    for (let j = 0, n = b.readUInt16BE(l + 4); j < n; j++) {
      let st = l + b.readUInt16BE(l + 6 + 2 * j), tp = type;
      if (tp === 9) { tp = b.readUInt16BE(st + 2); st += b.readUInt32BE(st + 4); }
      if (tp === 2) subs.push(st);
    }
    if (subs.length) lookups.push(subs);
  }
  const coverage = (off, g) => {
    const format = b.readUInt16BE(off), n = b.readUInt16BE(off + 2);
    let lo = 0, hi = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (format === 1) {
        const v = b.readUInt16BE(off + 4 + 2 * mid);
        if (v === g) return mid;
        if (v < g) lo = mid + 1; else hi = mid - 1;
      } else {
        const r = off + 4 + 6 * mid, s = b.readUInt16BE(r), e = b.readUInt16BE(r + 2);
        if (g < s) hi = mid - 1; else if (g > e) lo = mid + 1; else return b.readUInt16BE(r + 4) + g - s;
      }
    }
    return -1;
  };
  const classOf = (off, g) => {
    const format = b.readUInt16BE(off);
    if (format === 1) {
      const start = b.readUInt16BE(off + 2), n = b.readUInt16BE(off + 4);
      return g >= start && g < start + n ? b.readUInt16BE(off + 6 + 2 * (g - start)) : 0;
    }
    let lo = 0, hi = b.readUInt16BE(off + 2) - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, r = off + 4 + 6 * mid;
      if (g < b.readUInt16BE(r)) hi = mid - 1; else if (g > b.readUInt16BE(r + 2)) lo = mid + 1; else return b.readUInt16BE(r + 4);
    }
    return 0;
  };
  const size = f => { let n = 0; for (let i = 0; i < 8; i++) if (f & (1 << i)) n += 2; return n; };
  const xAdvance = (off, f) => (f & 4 ? b.readInt16BE(off + (f & 1 ? 2 : 0) + (f & 2 ? 2 : 0)) : 0);
  const cache = new Map();
  return (left, right) => {
    const key = left * 65536 + right;
    if (cache.has(key)) return cache.get(key);
    let total = 0;
    for (const subs of lookups) {
      for (const st of subs) {
        const ci = coverage(st + b.readUInt16BE(st + 2), left);
        if (ci < 0) continue;
        const format = b.readUInt16BE(st), f1 = b.readUInt16BE(st + 4), f2 = b.readUInt16BE(st + 6);
        if (format === 1) {
          const set = st + b.readUInt16BE(st + 10 + 2 * ci), rec = 2 + size(f1) + size(f2);
          let lo = 0, hi = b.readUInt16BE(set) - 1, hit = -1;
          while (lo <= hi) {
            const mid = (lo + hi) >> 1, g = b.readUInt16BE(set + 2 + rec * mid);
            if (g === right) { hit = mid; break; }
            if (g < right) lo = mid + 1; else hi = mid - 1;
          }
          if (hit < 0) continue;
          total += xAdvance(set + 2 + rec * hit + 2, f1);
          break;
        }
        if (format === 2) {
          const c1 = classOf(st + b.readUInt16BE(st + 8), left), c2 = classOf(st + b.readUInt16BE(st + 10), right);
          const n1 = b.readUInt16BE(st + 12), n2 = b.readUInt16BE(st + 14), rec = size(f1) + size(f2);
          if (c1 < n1 && c2 < n2) total += xAdvance(st + 16 + (c1 * n2 + c2) * rec, f1);
          break;
        }
      }
    }
    if (cache.size < 20000) cache.set(key, total);
    return total;
  };
}

// A font file: outlines, widths, character map and kerning
function load(file) {
  const t = unpack(fs.readFileSync(file));
  for (const k of ['head', 'hhea', 'hmtx', 'maxp', 'cmap', 'glyf']) if (!t[k]) throw bad(`no ${k} table`);
  const head = t.head.data, hhea = t.hhea.data;
  const numGlyphs = t.maxp.data.readUInt16BE(4), numH = hhea.readUInt16BE(34);
  const glyphs = t.glyf.transformed ? glyfTransformed(t.glyf.data) : glyfPlain(t.glyf.data, t.loca.data, head.readInt16BE(50) === 1, numGlyphs);
  const advance = new Uint16Array(glyphs.length);
  const hm = t.hmtx.data, skip = t.hmtx.transformed ? 1 : 0, step = t.hmtx.transformed ? 2 : 4;
  for (let i = 0; i < glyphs.length; i++) advance[i] = i < numH ? hm.readUInt16BE(skip + step * i) : advance[numH - 1];
  const os2 = t['OS/2'] && t['OS/2'].data;
  return {
    upm: head.readUInt16BE(18),
    ascender: hhea.readInt16BE(4), descender: hhea.readInt16BE(6),
    capHeight: os2 && os2.readUInt16BE(0) >= 2 && os2.length >= 90 ? os2.readInt16BE(88) : 0,
    glyphs, advance, cmap: parseCmap(t.cmap.data),
    kern: t.GPOS ? gposKerning(t.GPOS.data) : () => 0,
  };
}

// the outline of a glyph as contours of points (composites resolved), in font units
function outline(font, gi, depth = 0) {
  const g = font.glyphs[gi];
  if (!g || depth > 8) return [];
  if (g.contours) return g.contours;
  if (g.flat) return g.flat;
  const out = [];
  for (const { glyph, m: [a, b, c, d, dx, dy] } of g.parts) {
    for (const pts of outline(font, glyph, depth + 1)) {
      const q = new Array(pts.length);
      for (let i = 0; i < pts.length; i += 3) {
        q[i] = a * pts[i] + c * pts[i + 1] + dx;
        q[i + 1] = b * pts[i] + d * pts[i + 1] + dy;
        q[i + 2] = pts[i + 2];
      }
      out.push(q);
    }
  }
  g.flat = out;
  return out;
}

// ---------------------------------------------------------------------------
// A face: one weight of Barlow Condensed, its script subsets tried in turn for each character
// ---------------------------------------------------------------------------
const DIR = path.join(__dirname, '..', '..', '..', 'public', 'fonts');
const faces = new Map();
function face(weight = 700) {
  if (faces.has(weight)) return faces.get(weight);
  const fonts = [];
  for (const sub of ['latin', 'latin-ext', 'vietnamese']) {
    const file = path.join(DIR, `barlow-condensed-${sub}-${weight}-normal.woff2`);
    if (fs.existsSync(file)) fonts.push(load(file));
  }
  if (!fonts.length) throw bad(`no Barlow Condensed ${weight}`);
  const f = { weight, fonts, upm: fonts[0].upm, capHeight: fonts[0].capHeight || fonts[0].upm * 0.7 };
  faces.set(weight, f);
  return f;
}

// Glyphs placed along a line: [{ font, glyph, x }] in font units, and the width
function shape(fc, text, spacing = 0) {
  const out = [];
  let x = 0, prev = null;
  for (const ch of String(text).normalize('NFC')) {
    const cp = ch.codePointAt(0);
    let font = fc.fonts.find(f => f.cmap.has(cp));
    let glyph = font ? font.cmap.get(cp) : 0;
    if (!font) { font = fc.fonts[0]; glyph = font.cmap.get(0x3f) || 0; }   // a character the font doesn't have: "?"
    if (prev && prev.font === font) x += font.kern(prev.glyph, glyph);
    out.push({ font, glyph, x });
    x += font.advance[glyph] * (fc.upm / font.upm) + spacing;
    prev = { font, glyph };
  }
  return { glyphs: out, width: out.length ? x - spacing : 0 };
}

module.exports = { face, shape, outline, load, unpack };
