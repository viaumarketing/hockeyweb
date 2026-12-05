'use strict';
// Drawing for the score images, on an RGBA picture in memory: shapes filled with smooth edges,
// lines, text from the font outlines, pictures scaled in, and soft shadows. Plain JavaScript.
const { shape, outline } = require('./font');

// ---------------------------------------------------------------------------
// Colours: '#rgb', '#rrggbb' or { r, g, b, a } (a from 0 to 1)
// ---------------------------------------------------------------------------
function color(c, alpha = 1) {
  if (c && typeof c === 'object') return { r: c.r, g: c.g, b: c.b, a: (c.a == null ? 1 : c.a) * alpha };
  let h = String(c || '#000').replace('#', '');
  if (h.length === 3) h = h.split('').map(x => x + x).join('');
  if (!/^[0-9a-f]{6}$/i.test(h)) h = '000000';
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: alpha };
}
const mix = (c1, c2, t) => { const a = color(c1), b = color(c2); return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t, a: a.a + (b.a - a.a) * t }; };
function luminance(c) {
  const { r, g, b } = color(c);
  const ch = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

// gradients: a paint that depends on where the pixel is
function linear(x0, y0, x1, y1, stops) {
  const dx = x1 - x0, dy = y1 - y0, len = dx * dx + dy * dy || 1;
  const cs = stops.map(([t, c]) => [t, color(c)]);
  const out = { r: 0, g: 0, b: 0, a: 0 };
  return (x, y) => at(cs, ((x - x0) * dx + (y - y0) * dy) / len, out);
}
function radial(cx, cy, r, stops) {
  const cs = stops.map(([t, c]) => [t, color(c)]);
  const out = { r: 0, g: 0, b: 0, a: 0 };
  return (x, y) => at(cs, Math.hypot(x - cx, y - cy) / r, out);
}
function at(cs, t, out) {
  if (t <= cs[0][0]) return Object.assign(out, cs[0][1]);
  for (let i = 1; i < cs.length; i++) {
    if (t <= cs[i][0]) {
      const [t0, a] = cs[i - 1], [t1, b] = cs[i], k = (t - t0) / (t1 - t0 || 1);
      out.r = a.r + (b.r - a.r) * k; out.g = a.g + (b.g - a.g) * k; out.b = a.b + (b.b - a.b) * k; out.a = a.a + (b.a - a.a) * k;
      return out;
    }
  }
  return Object.assign(out, cs[cs.length - 1][1]);
}

// ---------------------------------------------------------------------------
// Paths, in pixels. Curves become short straight lines as they are added.
// ---------------------------------------------------------------------------
class Path {
  constructor(tol = 0.12) { this.subs = []; this.cur = null; this.tol = tol; this.x = 0; this.y = 0; }
  moveTo(x, y) { this.cur = [x, y]; this.subs.push(this.cur); this.x = this.sx = x; this.y = this.sy = y; return this; }
  lineTo(x, y) { if (!this.cur) return this.moveTo(x, y); this.cur.push(x, y); this.x = x; this.y = y; return this; }
  quadTo(cx, cy, x, y) {
    const x0 = this.x, y0 = this.y;
    const dd = Math.hypot(x0 - 2 * cx + x, y0 - 2 * cy + y);
    const n = Math.min(100, Math.max(1, Math.ceil(Math.sqrt(dd / (8 * this.tol)))));
    for (let i = 1; i <= n; i++) {
      const t = i / n, u = 1 - t;
      this.lineTo(u * u * x0 + 2 * u * t * cx + t * t * x, u * u * y0 + 2 * u * t * cy + t * t * y);
    }
    return this;
  }
  cubicTo(c1x, c1y, c2x, c2y, x, y) {
    const x0 = this.x, y0 = this.y;
    const dd = Math.max(Math.hypot(x0 - 2 * c1x + c2x, y0 - 2 * c1y + c2y), Math.hypot(c1x - 2 * c2x + x, c1y - 2 * c2y + y));
    const n = Math.min(150, Math.max(1, Math.ceil(Math.sqrt((3 * dd) / (4 * this.tol)))));
    for (let i = 1; i <= n; i++) {
      const t = i / n, u = 1 - t;
      this.lineTo(u * u * u * x0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x, u * u * u * y0 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y);
    }
    return this;
  }
  close() { if (this.cur) this.cur.closed = true; this.cur = null; this.x = this.sx; this.y = this.sy; return this; }
  poly(pts) { this.moveTo(pts[0], pts[1]); for (let i = 2; i < pts.length; i += 2) this.lineTo(pts[i], pts[i + 1]); return this.close(); }
  rect(x, y, w, h) { return this.poly([x, y, x + w, y, x + w, y + h, x, y + h]); }
  roundRect(x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    const k = r * 0.5523;
    this.moveTo(x + r, y).lineTo(x + w - r, y).cubicTo(x + w - r + k, y, x + w, y + r - k, x + w, y + r)
      .lineTo(x + w, y + h - r).cubicTo(x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h)
      .lineTo(x + r, y + h).cubicTo(x + r - k, y + h, x, y + h - r + k, x, y + h - r)
      .lineTo(x, y + r).cubicTo(x, y + r - k, x + r - k, y, x + r, y);
    return this.close();
  }
  circle(cx, cy, r) { return this.roundRect(cx - r, cy - r, 2 * r, 2 * r, r); }
  // SVG path data (M L H V C Q Z, upper or lower case), each point passed through tf(x, y) => [x, y]
  svg(d, tf = (x, y) => [x, y]) {
    const tok = String(d).match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) || [];
    let i = 0, cmd = '', cx = 0, cy = 0;
    const num = () => Number(tok[i++]);
    const go = (fn, x, y) => { const [px, py] = tf(x, y); fn(px, py); };
    while (i < tok.length) {
      if (/[a-zA-Z]/.test(tok[i])) cmd = tok[i++];
      const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
      const ox = rel ? cx : 0, oy = rel ? cy : 0;
      if (C === 'Z') { this.close(); continue; }
      if (C === 'M') { cx = ox + num(); cy = oy + num(); go((x, y) => this.moveTo(x, y), cx, cy); cmd = rel ? 'l' : 'L'; }
      else if (C === 'L') { cx = ox + num(); cy = oy + num(); go((x, y) => this.lineTo(x, y), cx, cy); }
      else if (C === 'H') { cx = ox + num(); go((x, y) => this.lineTo(x, y), cx, cy); }
      else if (C === 'V') { cy = oy + num(); go((x, y) => this.lineTo(x, y), cx, cy); }
      else if (C === 'C') {
        const a = tf(ox + num(), oy + num()), b = tf(ox + num(), oy + num());
        cx = ox + num(); cy = oy + num();
        const e = tf(cx, cy);
        this.cubicTo(a[0], a[1], b[0], b[1], e[0], e[1]);
      } else if (C === 'Q') {
        const a = tf(ox + num(), oy + num());
        cx = ox + num(); cy = oy + num();
        const e = tf(cx, cy);
        this.quadTo(a[0], a[1], e[0], e[1]);
      } else throw new Error(`svg path: ${cmd} is not drawn`);
    }
    return this;
  }
}

// ---------------------------------------------------------------------------
// Coverage: how much of each pixel a shape covers (non-zero winding), measured on 16 lines a pixel
// with exact widths along each line. Returns { x0, y0, w, h, a: Float32Array } or null.
// ---------------------------------------------------------------------------
const SS = 16, WT = 1 / SS;
function cover(subs, W, H) {
  let n = 0;
  for (const s of subs) n += s.length >> 1;
  const ya = new Float64Array(n), yb = new Float64Array(n), xa = new Float64Array(n), k = new Float64Array(n), dir = new Int8Array(n);
  let m = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of subs) {
    const pts = s.length >> 1;
    if (pts < 3) continue;
    for (let i = 0; i < pts; i++) {
      const j = i + 1 === pts ? 0 : i + 1;
      const x0 = s[2 * i], y0 = s[2 * i + 1], x1 = s[2 * j], y1 = s[2 * j + 1];
      if (x0 < minX) minX = x0;
      if (x0 > maxX) maxX = x0;
      if (y0 < minY) minY = y0;
      if (y0 > maxY) maxY = y0;
      if (y0 === y1 || !Number.isFinite(x0 + y0 + x1 + y1)) continue;
      if (y0 < y1) { ya[m] = y0; yb[m] = y1; xa[m] = x0; dir[m] = 1; } else { ya[m] = y1; yb[m] = y0; xa[m] = x1; dir[m] = -1; }
      k[m] = (x1 - x0) / (y1 - y0);
      m++;
    }
  }
  if (!m) return null;
  const X0 = Math.max(0, Math.floor(minX)), X1 = Math.min(W, Math.ceil(maxX));
  const Y0 = Math.max(0, Math.floor(minY)), Y1 = Math.min(H, Math.ceil(maxY));
  if (X1 <= X0 || Y1 <= Y0) return null;
  const w = X1 - X0, h = Y1 - Y0;
  const out = new Float32Array(w * h);
  const order = Array.from({ length: m }, (_, i) => i).sort((a, b) => ya[a] - ya[b]);
  const active = [];
  const xs = new Float64Array(m), ds = new Int8Array(m);
  const cov = new Float32Array(w + 2), diff = new Float32Array(w + 2);
  const span = (a, b) => {
    a -= X0; b -= X0;
    if (a < 0) a = 0;
    if (b > w) b = w;
    if (b <= a) return;
    const ia = Math.floor(a), ib = Math.floor(b);
    if (ia === ib) { cov[ia] += (b - a) * WT; return; }
    cov[ia] += (ia + 1 - a) * WT;
    diff[ia + 1] += WT;
    diff[ib] -= WT;
    cov[ib] += (b - ib) * WT;
  };
  let next = 0;
  for (let row = Y0; row < Y1; row++) {
    while (next < m && ya[order[next]] < row + 1) active.push(order[next++]);
    for (let i = active.length - 1; i >= 0; i--) if (yb[active[i]] <= row) { active[i] = active[active.length - 1]; active.pop(); }
    if (!active.length) continue;
    cov.fill(0);
    diff.fill(0);
    for (let s = 0; s < SS; s++) {
      const ys = row + (s + 0.5) * WT;
      let c = 0;
      for (let q = 0; q < active.length; q++) {
        const e = active[q];
        if (ya[e] > ys || ys >= yb[e]) continue;
        const x = xa[e] + (ys - ya[e]) * k[e];
        let j = c++;
        while (j > 0 && xs[j - 1] > x) { xs[j] = xs[j - 1]; ds[j] = ds[j - 1]; j--; }
        xs[j] = x; ds[j] = dir[e];
      }
      let wind = 0, start = 0;
      for (let i = 0; i < c; i++) {
        const before = wind;
        wind += ds[i];
        if (before === 0 && wind !== 0) start = xs[i];
        else if (before !== 0 && wind === 0) span(start, xs[i]);
      }
    }
    let run = 0;
    const base = (row - Y0) * w;
    for (let x = 0; x < w; x++) { run += diff[x]; const v = run + cov[x]; out[base + x] = v > 1 ? 1 : v < 0 ? 0 : v; }
  }
  return { x0: X0, y0: Y0, w, h, a: out };
}

// The outline of a line `width` wide along each path: a band for every segment and a disc at
// every corner (round joins), and at the ends when the caps are round. All of them turn the same
// way, so filling them with the non-zero rule joins them into one shape.
function orient(p) {
  let area = 0;
  for (let i = 0, n = p.length; i < n; i += 2) { const j = (i + 2) % n; area += p[i] * p[j + 1] - p[j] * p[i + 1]; }
  if (area >= 0) return p;
  const r = [];
  for (let i = p.length - 2; i >= 0; i -= 2) r.push(p[i], p[i + 1]);
  return r;
}
function disc(cx, cy, r) {
  const n = Math.max(12, Math.min(72, Math.ceil(r * 3))), p = [];
  for (let i = 0; i < n; i++) { const t = (2 * Math.PI * i) / n; p.push(cx + r * Math.cos(t), cy + r * Math.sin(t)); }
  return orient(p);
}
function strokeOutline(subs, width, cap = 'butt') {
  const hw = width / 2, out = [];
  for (const s of subs) {
    const P = [];
    for (let i = 0; i < s.length; i += 2) {
      if (P.length && Math.abs(s[i] - P[P.length - 2]) < 1e-6 && Math.abs(s[i + 1] - P[P.length - 1]) < 1e-6) continue;
      P.push(s[i], s[i + 1]);
    }
    const closed = !!s.closed;
    if (closed && P.length > 4 && Math.abs(P[0] - P[P.length - 2]) < 1e-6 && Math.abs(P[1] - P[P.length - 1]) < 1e-6) P.length -= 2;
    const m = P.length >> 1;
    if (m < 2) { if (m === 1 && cap === 'round') out.push(disc(P[0], P[1], hw)); continue; }
    const segs = closed ? m : m - 1;
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % m, x0 = P[2 * i], y0 = P[2 * i + 1], x1 = P[2 * j], y1 = P[2 * j + 1];
      const L = Math.hypot(x1 - x0, y1 - y0), nx = (-(y1 - y0) / L) * hw, ny = ((x1 - x0) / L) * hw;
      out.push(orient([x0 + nx, y0 + ny, x1 + nx, y1 + ny, x1 - nx, y1 - ny, x0 - nx, y0 - ny]));
    }
    for (let i = 0; i < m; i++) {
      const end = !closed && (i === 0 || i === m - 1);
      if (!end || cap === 'round') out.push(disc(P[2 * i], P[2 * i + 1], hw));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pictures: scaled with an average over the source pixels (smaller) or between them (larger)
// ---------------------------------------------------------------------------
function taps(src, dst) {
  const s = src / dst, out = [];
  for (let d = 0; d < dst; d++) {
    const t = [];
    if (s > 1) {
      const a = d * s, b = (d + 1) * s;
      for (let i = Math.floor(a); i < Math.ceil(b) && i < src; i++) { const w = Math.min(b, i + 1) - Math.max(a, i); if (w > 0) t.push(i, w / s); }
    } else {
      const c = (d + 0.5) * s - 0.5, i0 = Math.floor(c), f = c - i0;
      t.push(Math.max(0, Math.min(src - 1, i0)), 1 - f, Math.max(0, Math.min(src - 1, i0 + 1)), f);
    }
    out.push(t);
  }
  return out;
}
function resample(img, dw, dh) {
  dw = Math.max(1, Math.round(dw)); dh = Math.max(1, Math.round(dh));
  const wx = taps(img.w, dw), wy = taps(img.h, dh), src = img.data;
  const tmp = new Float32Array(img.h * dw * 4);
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < dw; x++) {
      const t = wx[x];
      let r = 0, g = 0, b = 0, a = 0;
      for (let q = 0; q < t.length; q += 2) { const o = 4 * (y * img.w + t[q]), al = src[o + 3] * t[q + 1]; r += src[o] * al; g += src[o + 1] * al; b += src[o + 2] * al; a += al; }
      const o = 4 * (y * dw + x);
      tmp[o] = r; tmp[o + 1] = g; tmp[o + 2] = b; tmp[o + 3] = a;
    }
  }
  const out = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const t = wy[y];
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let q = 0; q < t.length; q += 2) { const o = 4 * (t[q] * dw + x), w = t[q + 1]; r += tmp[o] * w; g += tmp[o + 1] * w; b += tmp[o + 2] * w; a += tmp[o + 3] * w; }
      const o = 4 * (y * dw + x);
      if (a > 0) { out[o] = r / a; out[o + 1] = g / a; out[o + 2] = b / a; }
      out[o + 3] = a;
    }
  }
  return { w: dw, h: dh, data: out };
}

// a soft copy of a coverage mask, grown by `pad` on every side (three box blurs ~ a Gaussian)
function blur(mask, radius) {
  const r = Math.max(1, Math.round(radius)), pad = 3 * r;
  const w = mask.w + 2 * pad, h = mask.h + 2 * pad;
  let a = new Float32Array(w * h), b = new Float32Array(w * h);
  for (let y = 0; y < mask.h; y++) a.set(mask.a.subarray(y * mask.w, (y + 1) * mask.w), (y + pad) * w + pad);
  const pass = (src, dst, len, count, stride, step) => {
    for (let i = 0; i < count; i++) {
      const base = i * stride;
      let sum = 0;
      for (let j = -r; j <= r; j++) if (j >= 0 && j < len) sum += src[base + j * step];
      for (let j = 0; j < len; j++) {
        dst[base + j * step] = sum / (2 * r + 1);
        const add = j + r + 1, sub = j - r;
        if (add < len) sum += src[base + add * step];
        if (sub >= 0) sum -= src[base + sub * step];
      }
    }
  };
  for (let k = 0; k < 3; k++) {
    pass(a, b, w, h, w, 1); [a, b] = [b, a];
    pass(a, b, h, w, 1, w); [a, b] = [b, a];
  }
  return { x0: mask.x0 - pad, y0: mask.y0 - pad, w, h, a };
}

// ---------------------------------------------------------------------------
// The picture
// ---------------------------------------------------------------------------
class Canvas {
  constructor(w, h, bg = null) {
    this.w = w; this.h = h;
    this.data = new Uint8ClampedArray(w * h * 4);
    if (bg) { const c = color(bg); for (let i = 0; i < w * h; i++) { this.data[4 * i] = c.r; this.data[4 * i + 1] = c.g; this.data[4 * i + 2] = c.b; this.data[4 * i + 3] = c.a * 255; } }
  }
  // put a mask on the picture in a colour (or a gradient), `alpha` more see-through
  paint(mask, paint, alpha = 1) {
    if (!mask) return;
    const fn = typeof paint === 'function' ? paint : null, c = fn ? null : color(paint);
    const d = this.data, W = this.w;
    for (let y = 0; y < mask.h; y++) {
      const py = mask.y0 + y;
      if (py < 0 || py >= this.h) continue;
      for (let x = 0; x < mask.w; x++) {
        const px = mask.x0 + x;
        if (px < 0 || px >= W) continue;
        const cov = mask.a[y * mask.w + x];
        if (cov <= 0) continue;
        const p = fn ? fn(px + 0.5, py + 0.5) : c;
        const sa = cov * p.a * alpha;
        if (sa <= 0) continue;
        const o = 4 * (py * W + px), da = d[o + 3] / 255, oa = sa + da * (1 - sa);
        const kd = (da * (1 - sa)) / oa, ks = sa / oa;
        d[o] = p.r * ks + d[o] * kd; d[o + 1] = p.g * ks + d[o + 1] * kd; d[o + 2] = p.b * ks + d[o + 2] * kd; d[o + 3] = oa * 255;
      }
    }
  }
  mask(path) { return cover(path.subs || path, this.w, this.h); }
  fill(path, paint, alpha = 1) { const m = this.mask(path); this.paint(m, paint, alpha); return m; }
  stroke(path, paint, width, { cap = 'butt', alpha = 1 } = {}) { const m = cover(strokeOutline(path.subs, width, cap), this.w, this.h); this.paint(m, paint, alpha); return m; }
  // a soft shadow under a shape
  shadow(mask, { dx = 0, dy = 8, blur: r = 10, color: c = '#000', alpha = 0.35 } = {}) {
    if (!mask) return;
    const b = blur(mask, r);
    b.x0 += Math.round(dx); b.y0 += Math.round(dy);
    this.paint(b, c, alpha);
  }
  // a picture: { w, h, data RGBA }, scaled into the box
  image(img, x, y, w, h, alpha = 1) {
    const s = resample(img, w, h), X = Math.round(x), Y = Math.round(y);
    const mask = { x0: X, y0: Y, w: s.w, h: s.h, a: new Float32Array(s.w * s.h) };
    const d = this.data, W = this.w;
    for (let j = 0; j < s.h; j++) {
      for (let i = 0; i < s.w; i++) {
        const so = 4 * (j * s.w + i), sa = (s.data[so + 3] / 255) * alpha;
        mask.a[j * s.w + i] = s.data[so + 3] / 255;
        const px = X + i, py = Y + j;
        if (sa <= 0 || px < 0 || py < 0 || px >= W || py >= this.h) continue;
        const o = 4 * (py * W + px), da = d[o + 3] / 255, oa = sa + da * (1 - sa), kd = (da * (1 - sa)) / oa, ks = sa / oa;
        d[o] = s.data[so] * ks + d[o] * kd; d[o + 1] = s.data[so + 1] * ks + d[o + 1] * kd; d[o + 2] = s.data[so + 2] * ks + d[o + 2] * kd; d[o + 3] = oa * 255;
      }
    }
    return mask;
  }
}

// ---------------------------------------------------------------------------
// Text: a line of it in one Barlow Condensed weight (font.face), y on the baseline
// ---------------------------------------------------------------------------
function measure(fc, text, size, spacing = 0) { return (shape(fc, text, (spacing * fc.upm) / size).width * size) / fc.upm; }
function textPath(fc, text, x, y, size, spacing = 0) {
  const sh = shape(fc, text, (spacing * fc.upm) / size), path = new Path(0.08);
  for (const g of sh.glyphs) {
    const k = size / g.font.upm, ox = x + (g.x * size) / fc.upm;
    for (const pts of outline(g.font, g.glyph)) addContour(path, pts, ox, y, k);
  }
  return { path, width: (sh.width * size) / fc.upm };
}
// TrueType contours: points on the curve, and between them control points of quadratic curves
// (two control points in a row have an on-curve point halfway between them)
function addContour(path, pts, ox, oy, k) {
  const n = pts.length / 3;
  if (n < 2) return;
  const X = i => ox + pts[3 * i] * k, Y = i => oy - pts[3 * i + 1] * k, on = i => pts[3 * i + 2];
  let s = -1;
  for (let i = 0; i < n; i++) if (on(i)) { s = i; break; }
  let sx, sy, first;
  if (s >= 0) { sx = X(s); sy = Y(s); first = s + 1; }
  else { sx = (X(0) + X(n - 1)) / 2; sy = (Y(0) + Y(n - 1)) / 2; first = 0; s = n; }
  path.moveTo(sx, sy);
  let cx = null, cy = null;
  const count = s === n ? n : n - 1;
  for (let q = 0; q <= count; q++) {
    const last = q === count, i = (first + q) % n;
    const px = last ? sx : X(i), py = last ? sy : Y(i), isOn = last ? 1 : on(i);
    if (isOn) {
      if (cx !== null) { path.quadTo(cx, cy, px, py); cx = null; } else path.lineTo(px, py);
    } else {
      if (cx !== null) path.quadTo(cx, cy, (cx + px) / 2, (cy + py) / 2);
      cx = px; cy = py;
    }
  }
  path.close();
}

module.exports = { Canvas, Path, color, mix, luminance, contrast, linear, radial, measure, textPath, cover, blur, resample, strokeOutline };
