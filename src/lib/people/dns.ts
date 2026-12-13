// Where a league's domain points now, looked up from the server: a hint for the office while
// DNS is being set up, not a guarantee (DNS changes take time to reach everywhere).
import 'server-only';
import { Resolver } from 'node:dns/promises';
import { env } from '@/lib/env';

export interface DnsStatus {
  /** ok: points at the platform | elsewhere: points somewhere else | none: no records | unknown: couldn't tell */
  state: 'ok' | 'elsewhere' | 'none' | 'unknown';
  /** what the domain points at: "CNAME x.up.railway.app", "A 66.33.22.1" */
  records: string[];
}

/** The platform's public host name, or null in development (localhost). */
export function platformTarget(): string | null {
  const railway = process.env.RAILWAY_PUBLIC_DOMAIN;
  let host: string | null = null;
  try {
    host = new URL(env.appUrl).hostname;
  } catch { /* none */ }
  if (host && host !== 'localhost' && !/^127\.|^\[/.test(host)) return host;
  return railway || null;
}

const clean = (h: string) => h.toLowerCase().replace(/\.$/, '');

async function lookup(r: Resolver, name: string): Promise<{ cname: string[]; a: string[]; found: boolean; error: boolean }> {
  const out = { cname: [] as string[], a: [] as string[], found: false, error: false };
  const results = await Promise.allSettled([r.resolveCname(name), r.resolve4(name)]);
  for (const [i, res] of results.entries()) {
    if (res.status === 'fulfilled') {
      out.found = true;
      if (i === 0) out.cname = res.value.map(clean);
      else out.a = res.value;
    } else {
      const code = (res.reason as { code?: string })?.code;
      if (code && !['ENODATA', 'ENOTFOUND', 'ENONAME'].includes(code)) out.error = true;
    }
  }
  return out;
}

export async function checkDomain(domain: string): Promise<DnsStatus> {
  const target = platformTarget();
  const r = new Resolver({ timeout: 2500, tries: 1 });
  try {
    const [www, apex, tgt] = await Promise.all([
      lookup(r, `www.${domain}`),
      lookup(r, domain),
      target ? lookup(r, target) : Promise.resolve(null),
    ]);
    const records = [
      ...www.cname.map(c => `www → CNAME ${c}`), ...www.a.map(a => `www → A ${a}`),
      ...apex.cname.map(c => `${domain} → CNAME ${c}`), ...apex.a.map(a => `${domain} → A ${a}`),
    ];
    if (!www.found && !apex.found) return { state: www.error || apex.error ? 'unknown' : 'none', records };
    if (!target || !tgt) return { state: 'unknown', records };
    const targetAddrs = new Set(tgt.a);
    const pointsHere = (x: { cname: string[]; a: string[] }) =>
      x.cname.some(c => c === clean(target) || c.endsWith('.up.railway.app')) || x.a.some(a => targetAddrs.has(a));
    return { state: pointsHere(www) || pointsHere(apex) ? 'ok' : 'elsewhere', records };
  } catch {
    return { state: 'unknown', records: [] };
  }
}
