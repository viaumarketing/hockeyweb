// Domains a league (or one of its teams) uses for its own website. Stored lowercase and without
// "www."; proxy.ts serves both the bare domain and its www. address.

/** "https://WWW.Example.ca/path" → "example.ca". */
export function normalizeDomain(input: string | null | undefined): string {
  let d = String(input ?? '').trim().toLowerCase();
  d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''); // scheme
  d = d.replace(/[/?#].*$/, ''); // path, query
  d = d.replace(/^[^@]*@/, ''); // user info
  d = d.replace(/:\d+$/, ''); // port
  d = d.replace(/\.+$/, ''); // trailing dot
  d = d.replace(/^www\./, '');
  return d;
}

/** Why a domain can't be used, or null. platformHosts: the platform's own names. */
export function domainProblem(domain: string, opts: { platformHosts?: string[]; baseDomain?: string | null } = {}): string | null {
  const d = domain;
  if (!d) return 'Enter a domain, like www.yourleague.ca';
  if (d.length > 253) return 'That domain is too long.';
  if (!d.includes('.')) return 'Enter the whole domain, with its ending (.ca, .com, .org...).';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(d)) return 'Enter a domain name, not an IP address.';
  const labels = d.split('.');
  if (labels.some(l => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return 'Domains use letters, digits and dashes, separated by dots.';
  if (!/^[a-z]{2,63}$|^xn--[a-z0-9-]+$/.test(labels[labels.length - 1])) return 'That domain ending doesn\'t look right.';
  if (d === 'localhost' || d.endsWith('.localhost') || d.endsWith('.local') || d.endsWith('.internal')) return 'That is not a public domain.';
  if (d.endsWith('.railway.app') || d.endsWith('.up.railway.app')) return 'Railway addresses belong to the platform. Use a domain the league owns.';
  const base = opts.baseDomain?.toLowerCase().replace(/^\.+/, '');
  if (base && (d === base || d.endsWith(`.${base}`))) {
    return `Addresses under ${base} are given by the platform (the league's own is its slug). Use a domain the league owns.`;
  }
  for (const h of opts.platformHosts || []) {
    const host = normalizeDomain(h);
    if (host && d === host) return 'That is the platform\'s own address.';
  }
  return null;
}

/** The bare domain is the "apex" (example.ca); a CNAME can't sit there at most DNS providers. */
export function isApex(domain: string): boolean {
  const labels = domain.split('.');
  // two labels (example.ca), or a second-level country domain (example.co.uk, example.com.au)
  if (labels.length <= 2) return true;
  return labels.length === 3 && /^(co|com|org|net|gov|ac|edu)$/.test(labels[1]) && labels[2].length === 2;
}
