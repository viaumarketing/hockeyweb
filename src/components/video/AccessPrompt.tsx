// What it takes to watch, shown in place of the player: sign in (video free with an account), or
// a package or game pass. Links go to the platform's own pages (sign-in, packages, checkout),
// which work from any league site.
import { ArrowRight, Check, LogIn, Ticket } from 'lucide-react';
import type { PackageOffer } from '@/lib/commerce/access';
import { cx } from '@/lib/cx';
import { formatMoney, intervalLabel } from '@/lib/money';

export function offerPrice(f: PackageOffer['from']): string {
  if (!f) return '';
  const m = formatMoney(f.amount, f.currency, { compact: true });
  if (f.kind === 'recurring') return `${m}${intervalLabel(f.interval, f.intervalCount)}`;
  return `${m} · ${f.label}`;
}

export interface AccessPromptProps {
  /** signin: nobody is signed in | purchase: signed in, without a pass for this */
  needs: 'signin' | 'purchase';
  /** the league's rule */
  access: 'free' | 'account' | 'package';
  kind: 'live' | 'replay';
  /** the office made this game free with an account */
  freeGame: boolean;
  loginHref: string;
  signupHref: string;
  packagesHref: string;
  offers: { name: string; price: string; href: string; highlight: string | null; tagline: string | null }[];
  gamePass: { price: string; href: string } | null;
  /** a league's own domain: sign-in and passes are on the platform's site */
  platformHref: string | null;
  platformName: string;
  compact?: boolean;
}

const btn = 'inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors whitespace-nowrap';

export function AccessPrompt(p: AccessPromptProps) {
  const what = p.kind === 'live' ? 'live' : 'the replay';
  const accountOnly = p.access === 'account' || p.freeGame;
  if (p.platformHref) {
    return (
      <div className="max-w-md px-5">
        <p className={cx('font-display font-bold uppercase', p.compact ? 'text-lg' : 'text-2xl sm:text-3xl')}>Watch {what} on {p.platformName}</p>
        <p className="mt-1.5 text-sm text-white/75">
          {accountOnly ? 'Watching is free with an account.' : 'Video is included with a package or a game pass.'} Accounts and passes live on {p.platformName}.
        </p>
        <div className="mt-4 flex justify-center">
          <a href={p.platformHref} className={cx(btn, 'h-11 bg-accent px-5 text-accent-contrast hover:brightness-110')}>Watch on {p.platformName} <ArrowRight className="size-4" /></a>
        </div>
      </div>
    );
  }
  if (accountOnly) {
    return (
      <div className="max-w-md px-5">
        <p className={cx('font-display font-bold uppercase', p.compact ? 'text-lg' : 'text-2xl sm:text-3xl')}>Sign in to watch {what}</p>
        <p className="mt-1.5 text-sm text-white/75">{p.freeGame ? 'This game is free to watch with an account.' : 'Watching is free with an account.'}</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <a href={p.loginHref} className={cx(btn, 'h-11 bg-white px-5 text-slate-900 hover:bg-slate-100')}><LogIn className="size-4" /> Sign in</a>
          <a href={p.signupHref} className={cx(btn, 'h-11 px-5 text-white ring-1 ring-inset ring-white/40 hover:bg-white/10')}>Create a free account</a>
        </div>
      </div>
    );
  }
  const offers = p.offers.slice(0, p.compact ? 2 : 3);
  return (
    <div className="w-full max-w-2xl px-4">
      <p className={cx('font-display font-bold uppercase', p.compact ? 'text-lg' : 'text-2xl sm:text-3xl')}>Watch {what} with a pass</p>
      {!offers.length && !p.gamePass ? (
        <p className="mt-1.5 text-sm text-white/75">Passes for this league aren&apos;t on sale right now.</p>
      ) : (
        <>
          <p className="mt-1.5 hidden text-sm text-white/75 sm:block">Every game, live and on demand, on any device.</p>
          <div className={cx('mt-4 grid gap-2', offers.length + (p.gamePass ? 1 : 0) > 1 ? 'sm:grid-cols-2' : '', !p.compact && offers.length + (p.gamePass ? 1 : 0) > 2 ? 'lg:grid-cols-3' : '')}>
            {offers.map((o, i) => (
              <a
                key={o.href}
                href={o.href}
                className={cx(
                  'group relative flex flex-col items-start rounded-xl px-4 py-3 text-left ring-1 ring-inset transition-colors',
                  i === 0 ? 'bg-accent text-accent-contrast ring-transparent hover:brightness-110' : 'bg-white/10 text-white ring-white/20 hover:bg-white/15',
                )}
              >
                {o.highlight && <span className="mb-1 rounded-full bg-black/20 px-2 py-0.5 text-[0.6875rem] font-bold uppercase tracking-wide">{o.highlight}</span>}
                <span className="font-semibold leading-tight">{o.name}</span>
                <span className="mt-0.5 text-sm opacity-85">{o.price}</span>
              </a>
            ))}
            {p.gamePass && (
              <a href={p.gamePass.href} className="flex flex-col items-start rounded-xl bg-white/10 px-4 py-3 text-left text-white ring-1 ring-inset ring-white/20 transition-colors hover:bg-white/15">
                <span className="flex items-center gap-1.5 font-semibold leading-tight"><Ticket className="size-4" /> Just this game</span>
                <span className="mt-0.5 text-sm opacity-85">{p.gamePass.price}</span>
              </a>
            )}
          </div>
        </>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm text-white/75">
        <a href={p.packagesHref} className="inline-flex items-center gap-1 font-semibold text-white hover:underline">Compare packages <ArrowRight className="size-3.5" /></a>
        {p.needs === 'signin' && <a href={p.loginHref} className="hover:text-white hover:underline">Already have a pass? Sign in</a>}
        {p.needs === 'purchase' && <span className="inline-flex items-center gap-1"><Check className="size-3.5" /> Signed in</span>}
      </div>
    </div>
  );
}
