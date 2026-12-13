/** A place to go back to after signing in: only this site's own paths. */
export function safeNext(next: unknown, fallback = '/account'): string {
  const s = typeof next === 'string' ? next : '';
  if (!s.startsWith('/') || s.startsWith('//') || s.startsWith('/\\') || /[\r\n]/.test(s) || s.length > 500) return fallback;
  if (/^\/(login|logout|signup|two-step)(\/|\?|$)/.test(s)) return fallback;
  return s;
}
