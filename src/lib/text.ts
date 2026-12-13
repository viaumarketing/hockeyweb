// Text helpers shared by the server and the browser.

/** Lowercase, without accents: fold('Gagné') === 'gagne'. */
export function fold(s: string | null | undefined): string {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Folded words separated by single spaces: 'Marc-Antoine Gagné' → 'marc antoine gagne'. */
export function words(s: string | null | undefined): string {
  return fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** What a player is searched by. */
export function playerSearchName(first: string, last: string): string {
  return words(`${first} ${last}`);
}

export function slugify(s: string | null | undefined, max = 80): string {
  return fold(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max).replace(/-+$/, '') || 'item';
}

export function initials(first?: string | null, last?: string | null): string {
  return `${(first || '').charAt(0)}${(last || '').charAt(0)}`.toUpperCase();
}

export function safeColor(c: string | null | undefined, fallback = '#0b2346'): string {
  return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(String(c || '')) ? String(c) : fallback;
}

function rgb(hex: string): [number, number, number] {
  const c = safeColor(hex).slice(1);
  const full = c.length === 3 ? c.split('').map(x => x + x).join('') : c;
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}

/** Black or white, whichever reads better on this background. */
export function contrastText(hex: string): string {
  const [r, g, b] = rgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? '#0f172a' : '#ffffff';
}

/** Mix a colour with white (amount > 0) or black (amount < 0): for tints of a league's colours. */
export function shade(hex: string, amount: number): string {
  const [r, g, b] = rgb(hex);
  const t = amount < 0 ? 0 : 255;
  const p = Math.abs(amount);
  const mix = (c: number) => Math.round((t - c) * p + c).toString(16).padStart(2, '0');
  return `#${mix(r)}${mix(g)}${mix(b)}`;
}

/**
 * Links typed by staff show on public pages, so they must be web addresses: "www.x.ca" becomes
 * "https://www.x.ca"; anything else (a javascript: link, a bare word) becomes null.
 */
export function cleanUrl(u: string | null | undefined): string | null {
  let v = String(u ?? '').trim();
  if (!v) return null;
  if (/^www\./i.test(v)) v = `https://${v}`;
  if (!/^https?:\/\/[^\s/$.?#][^\s]*$/i.test(v)) return null;
  try {
    const url = new URL(v);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

export function escapeHtml(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** 1st, 2nd, 3rd, 4th ... 11th, 12th, 13th, 21st */
export function ordinal(n: number): string {
  const v = n % 100;
  return n + (v >= 11 && v <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] || 'th');
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function truncate(s: string | null | undefined, max: number): string {
  const v = String(s ?? '');
  return v.length <= max ? v : `${v.slice(0, max - 1).trimEnd()}…`;
}

export function normalizeEmail(e: string | null | undefined): string {
  return String(e ?? '').trim().toLowerCase();
}

export function isEmail(e: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 254;
}

export function teamName(t: { city: string; name: string } | null | undefined): string {
  return t ? `${t.city} ${t.name}` : '';
}

export function personName(p: { firstName: string; lastName: string } | null | undefined): string {
  return p ? `${p.firstName} ${p.lastName}` : '';
}
