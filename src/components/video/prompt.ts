// The facts behind an access prompt: where to sign in, the packages covering the league, and the
// game pass, with links that work from any of the league's addresses.
import 'server-only';
import { gamePassOn, gamePassUrl, packagesCovering, packagesUrl, packageUrl, type Access } from '@/lib/commerce/access';
import { platformName as getPlatformName } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { resolveSettings } from '@/lib/hockey/settings';
import type { Site } from '@/lib/leagues';
import { formatMoney } from '@/lib/money';
import { offerPrice, type AccessPromptProps } from './AccessPrompt';

export async function promptFor(opts: {
  site: Site;
  access: Extract<Access, { ok: false }>;
  kind: 'live' | 'replay';
  game: { id: number; freeVideo: boolean } | null;
  /** the page to come back to, on the platform's address: "/gljhl/games/12#watch" */
  returnPath: string;
  compact?: boolean;
}): Promise<AccessPromptProps> {
  const { league } = opts.site;
  const rule = resolveSettings(league.settings).video.access;
  // a league's own domain doesn't share the platform's sign-in
  const onDomain = opts.site.mode === 'domain';
  const app = onDomain ? env.appUrl : '';
  const next = encodeURIComponent(opts.returnPath);
  const offers = rule === 'package' && !(opts.game?.freeVideo) ? await packagesCovering(league.id) : [];
  const pass = rule === 'package' && opts.game && !opts.game.freeVideo ? await gamePassOn(league) : null;
  return {
    needs: opts.access.reason,
    access: rule,
    kind: opts.kind,
    freeGame: !!opts.game?.freeVideo && rule === 'package',
    loginHref: `${app}/login?next=${next}`,
    signupHref: `${app}/signup?next=${next}`,
    packagesHref: `${app}${packagesUrl(league.slug)}`,
    offers: offers.map(o => ({ name: o.name, price: offerPrice(o.from), href: `${app}${packageUrl(o.slug)}`, highlight: o.highlight, tagline: o.tagline })),
    gamePass: pass && opts.game ? { price: formatMoney(pass.amount, pass.currency), href: `${app}${gamePassUrl(opts.game.id)}` } : null,
    platformHref: onDomain ? `${env.appUrl}${opts.returnPath}` : null,
    platformName: await getPlatformName(),
    compact: opts.compact,
  };
}
