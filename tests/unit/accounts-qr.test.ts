// The QR codes of the two-step setup, checked against the standard: its worked examples, and a
// reader written from the standard (ISO/IEC 18004), separately from the encoder, that reads every
// code back.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { dataCodewords, encodeData, formatBits, qrMatrix, qrSvg, rsDivisor, rsRemainder, versionBits } from '@/lib/accounts/qr';
import { newSecret, otpauthUrl } from '@/lib/accounts/totp';

// ---------- a QR code reader (level M, byte mode, versions 1 to 10) ----------
const ALIGN: number[][] = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
// [error correction codewords per block, data codewords in each block]
const LEVEL_M: [number, number[]][] = [[0, []], [10, [16]], [16, [28]], [26, [44]], [18, [32, 32]], [24, [43, 43]], [16, [27, 27, 27, 27]],
  [18, [31, 31, 31, 31]], [22, [38, 38, 39, 39]], [22, [36, 36, 36, 37, 37]], [26, [43, 43, 43, 43, 44]]];
const REMAINDER_BITS = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];
// i: the row, j: the column
const MASK: ((i: number, j: number) => boolean)[] = [
  (i, j) => (i + j) % 2 === 0, i => i % 2 === 0, (_i, j) => j % 3 === 0, (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0, (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0, (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];
function bch(data: number, dataBits: number, gen: number, genBits: number): number {
  let r = data << (genBits - 1);
  for (let b = dataBits + genBits - 2; b >= genBits - 1; b--) if (r & (1 << b)) r ^= gen << (b - genBits + 1);
  return (data << (genBits - 1)) | r;
}
const formatWord = (level: number, mask: number) => bch((level << 3) | mask, 5, 0x537, 11) ^ 0x5412;
const versionWord = (v: number) => bch(v, 6, 0x1f25, 13);
const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
const gmul = (a: number, b: number) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function readQR(dark: boolean[][]): { text: string; version: number; mask: number } {
  const size = dark.length;
  const v = (size - 17) / 4;
  const at = (i: number, j: number) => (dark[i][j] ? 1 : 0);
  expect(Number.isInteger(v) && v >= 1 && v <= 10).toBe(true);
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let i = 0; i < 7; i++) {
      for (let j = 0; j < 7; j++) expect(at(r0 + i, c0 + j)).toBe(Math.max(Math.abs(i - 3), Math.abs(j - 3)) === 2 ? 0 : 1);
    }
  }
  for (let k = 8; k < size - 8; k++) {
    expect(at(6, k)).toBe(k % 2 === 0 ? 1 : 0);
    expect(at(k, 6)).toBe(k % 2 === 0 ? 1 : 0);
  }
  expect(at(size - 8, 8)).toBe(1);
  let f1 = 0;
  let f2 = 0;
  for (let b = 0; b <= 5; b++) f1 |= at(b, 8) << b;
  f1 |= (at(7, 8) << 6) | (at(8, 8) << 7) | (at(8, 7) << 8);
  for (let b = 9; b < 15; b++) f1 |= at(8, 14 - b) << b;
  for (let b = 0; b < 8; b++) f2 |= at(8, size - 1 - b) << b;
  for (let b = 8; b < 15; b++) f2 |= at(size - 15 + b, 8) << b;
  expect(f1).toBe(f2);
  const mask = [0, 1, 2, 3, 4, 5, 6, 7].find(m => formatWord(0, m) === f1);
  expect(mask).toBeDefined();
  if (v >= 7) {
    let a = 0;
    let b = 0;
    for (let k = 0; k < 18; k++) {
      a |= at(Math.floor(k / 3), size - 11 + (k % 3)) << k;
      b |= at(size - 11 + (k % 3), Math.floor(k / 3)) << k;
    }
    expect(a).toBe(versionWord(v));
    expect(b).toBe(versionWord(v));
  }
  const align = ALIGN[v];
  const last = align[align.length - 1];
  const fixed = (i: number, j: number) => {
    if ((i <= 8 && j <= 8) || (i <= 8 && j >= size - 8) || (i >= size - 8 && j <= 8) || i === 6 || j === 6) return true;
    if (v >= 7 && ((i <= 5 && j >= size - 11 && j <= size - 9) || (j <= 5 && i >= size - 11 && i <= size - 9))) return true;
    for (const ci of align) {
      for (const cj of align) {
        if ((ci === 6 && cj === 6) || (ci === 6 && cj === last) || (ci === last && cj === 6)) continue;
        if (Math.abs(i - ci) <= 2 && Math.abs(j - cj) <= 2) return true;
      }
    }
    return false;
  };
  const bits: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let k = 0; k < size; k++) {
      const i = up ? size - 1 - k : k;
      for (const j of [right, right - 1]) if (!fixed(i, j)) bits.push(at(i, j) ^ (MASK[mask!](i, j) ? 1 : 0));
    }
  }
  const [ecLen, lens] = LEVEL_M[v];
  const total = lens.reduce((s, n) => s + n, 0) + ecLen * lens.length;
  expect(bits.length).toBe(total * 8 + REMAINDER_BITS[v]);
  const cw = Array.from({ length: total }, (_, n) => bits.slice(n * 8, n * 8 + 8).reduce((s, x) => (s << 1) | x, 0));
  const blocks = lens.map(n => ({ n, data: [] as number[], ec: [] as number[] }));
  let k = 0;
  for (let i = 0; i < Math.max(...lens); i++) for (const b of blocks) if (i < b.n) b.data.push(cw[k++]);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) b.ec.push(cw[k++]);
  for (const b of blocks) {
    for (let i = 0; i < ecLen; i++) {
      let s = 0;
      for (const c of [...b.data, ...b.ec]) s = gmul(s, EXP[i]) ^ c;
      expect(s).toBe(0); // each block is a Reed-Solomon codeword
    }
  }
  const data = blocks.flatMap(b => b.data);
  let pos = 0;
  const take = (n: number) => {
    let x = 0;
    for (let t = 0; t < n; t++, pos++) x = (x << 1) | ((data[pos >> 3] >> (7 - (pos & 7))) & 1);
    return x;
  };
  expect(take(4)).toBe(0b0100);
  const len = take(v <= 9 ? 8 : 16);
  const bytes = Buffer.from(Array.from({ length: len }, () => take(8)));
  expect(take(Math.min(4, data.length * 8 - pos))).toBe(0);
  while (pos % 8) expect(take(1)).toBe(0);
  for (let p = 0; pos < data.length * 8; p++) expect(take(8)).toBe(p % 2 ? 0x11 : 0xec);
  return { text: bytes.toString('utf8'), version: v, mask: mask! };
}

/** The dark squares of the SVG: one rectangle per run of dark squares in a row. */
function svgModules(svg: string): boolean[][] {
  const w = Number(svg.match(/viewBox="0 0 (\d+) \1"/)![1]);
  const size = w - 8;
  const dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  for (const m of svg.matchAll(/M(\d+),(\d+)h(\d+)v1h-\3z/g)) {
    for (let k = 0; k < Number(m[3]); k++) dark[Number(m[2]) - 4][Number(m[1]) - 4 + k] = true;
  }
  return dark;
}

describe('QR error correction', () => {
  it('computes Reed-Solomon codewords (the "HELLO WORLD" 1-M example)', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(rsRemainder(data, rsDivisor(10))).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });
  it('has the standard format bits for level M', () => {
    const table = ['101010000010010', '101000100100101', '101111001111100', '101101101001011',
      '100010111111001', '100000011001110', '100111110010111', '100101010100000'];
    table.forEach((bits, mask) => {
      expect(formatBits(mask).toString(2).padStart(15, '0')).toBe(bits);
      expect(formatWord(0, mask)).toBe(formatBits(mask));
    });
  });
  it('has the standard version bits', () => {
    expect(versionBits(7)).toBe(0x07c94);
    expect(versionWord(7)).toBe(0x07c94);
    for (let v = 7; v <= 10; v++) expect(versionBits(v)).toBe(versionWord(v));
  });
  it("knows each version's data capacity at level M", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(dataCodewords)).toEqual([16, 28, 44, 64, 86, 108, 124, 154, 182, 216]);
  });
  it('encodes bytes with mode, length, terminator and padding', () => {
    const out = encodeData([...Buffer.from('hi')], 1);
    expect(out).toHaveLength(16);
    // 0100 (byte mode) 00000010 (length 2) 01101000 01101001 0000 (terminator)
    expect(out.slice(0, 4)).toEqual([0x40, 0x26, 0x86, 0x90]);
    expect(out.slice(4, 8)).toEqual([0xec, 0x11, 0xec, 0x11]);
  });
});

describe('QR codes read back', () => {
  const cap = [0, 14, 26, 42, 62, 84, 106, 122, 152, 180, 213]; // bytes, level M
  const versions = new Set<number>();
  const masks = new Set<number>();
  const check = (t: string) => {
    const m = qrMatrix(t);
    expect(m.version).toBe(cap.findIndex(c => c >= Buffer.byteLength(t)));
    const r = readQR(m.dark);
    expect(r.text).toBe(t);
    expect(r.version).toBe(m.version);
    expect(r.mask).toBe(m.mask);
    versions.add(m.version);
    masks.add(m.mask);
  };
  it('in the smallest version that holds the text, at every version', () => {
    const texts = ['HELLO WORLD', 'x'.repeat(14), 'x'.repeat(15), 'Montréal — Été 2026 ✓', otpauthUrl(newSecret(), 'fan@example.com', 'HockeyWeb'),
      'a'.repeat(122), 'b'.repeat(123), 'c'.repeat(180), 'd'.repeat(181), randomBytes(200).toString('base64').slice(0, 213)];
    texts.forEach(check);
    expect([...versions].sort((a, b) => a - b)).toEqual([1, 2, 3, 6, 7, 8, 9, 10]);
  });
  it('with each of the eight masks', () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 8) % n;
    };
    for (let k = 0; k < 400 && masks.size < 8; k++) check(Array.from({ length: 1 + rnd(213) }, () => String.fromCharCode(32 + rnd(95))).join(''));
    expect(masks.size).toBe(8);
  });
  it('refuses text that is too long', () => {
    expect(() => qrMatrix('z'.repeat(214))).toThrow(/Too long/);
  });
  it('draws an SVG with a quiet zone and a safe accessible name, that reads back', () => {
    const svg = qrSvg('hello', { title: 'A <b>"code"</b>' });
    expect(svg).toMatch(/^<svg [^>]*viewBox="0 0 29 29"/);
    expect(svg).toContain('aria-label="A &lt;b&gt;&quot;code&quot;&lt;/b&gt;"');
    expect(readQR(svgModules(svg)).text).toBe('hello');
  });
});
