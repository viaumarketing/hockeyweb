// The canonical address of a page of a site that answers at several addresses (a team's site: its
// domain, its subdomain and its path on the platform): the same page on the site's primary address,
// without tracking and one-off query parameters. Pure, for the tests; teamsite.ts reads the request.

/** Query parameters that don't change what a page shows. */
const DROP = /^(utm_[a-z_]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|_rsc|lang|ok|err)$/i;

/**
 * The page's path on its site, from the request's path: '/tjhl/sites/stallions/roster?season=3&utm_source=x'
 * on the site '/tjhl/sites/stallions' → '/roster?season=3'.
 */
export function sitePath(requestPath: string | null | undefined, base: string): string {
  const raw = String(requestPath || '/');
  const q = raw.indexOf('?');
  let path = (q >= 0 ? raw.slice(0, q) : raw).split('#')[0];
  const search = q >= 0 ? raw.slice(q + 1).split('#')[0] : '';
  if (!path.startsWith('/')) path = `/${path}`;
  path = path.replace(/\/{2,}/g, '/');
  if (base && base !== '/' && (path === base || path.startsWith(`${base}/`))) path = path.slice(base.length) || '/';
  if (path.length > 1) path = path.replace(/\/+$/, '');
  const params = new URLSearchParams(search);
  for (const k of [...new Set(params.keys())]) if (DROP.test(k)) params.delete(k);
  const s = params.toString();
  return s ? `${path}?${s}` : path;
}

/** The page on the site's primary address: ('https://stallions.ca', '/roster') → 'https://stallions.ca/roster'. */
export function canonicalUrl(primary: string, path: string): string {
  const origin = primary.replace(/\/+$/, '');
  // an origin alone ('https://stallions.ca') or with a path of its own ('https://sportnex.app/tjhl/sites/stallions')
  const bare = /^https?:\/\/[^/]+$/i.test(origin);
  const p = !path || path === '/' ? '' : path.startsWith('/?') ? path.slice(1) : path.startsWith('/') || path.startsWith('?') ? path : `/${path}`;
  if (!p) return bare ? `${origin}/` : origin;
  if (p.startsWith('?')) return `${origin}${bare ? '/' : ''}${p}`;
  return `${origin}${p}`;
}
