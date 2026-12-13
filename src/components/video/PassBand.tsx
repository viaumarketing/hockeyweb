// The band on a watch page for someone who can't watch yet: the packages that cover the league
// (or a free account, or the platform's site when on the league's own domain).
import { ArrowRight, LogIn, Ticket } from 'lucide-react';
import { cx } from '@/lib/cx';
import type { AccessPromptProps } from './AccessPrompt';

const btn = 'inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition whitespace-nowrap';

export function PassBand({ prompt: p, leagueName, gamePassFrom, className }: {
  prompt: AccessPromptProps;
  leagueName: string;
  /** "$7.99", when the league sells single games */
  gamePassFrom: string | null;
  className?: string;
}) {
  const accountOnly = p.access === 'account';
  return (
    <section
      aria-labelledby="pass-band-title"
      className={cx('relative overflow-hidden rounded-2xl bg-gradient-to-br from-white/[0.09] to-white/[0.02] p-5 ring-1 ring-white/10 sm:p-7', className)}
    >
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full bg-accent/25 blur-3xl" />
      <div className="relative grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] lg:items-center">
        <div>
          <p className="text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-white/55">{p.platformHref ? p.platformName : accountOnly ? 'Free with an account' : 'Get access'}</p>
          <h2 id="pass-band-title" className="mt-1 font-display text-2xl font-extrabold uppercase leading-tight sm:text-3xl">
            {accountOnly ? `Sign in to watch the ${leagueName}` : `Every ${leagueName} game, live and on demand`}
          </h2>
          <p className="mt-2 max-w-xl text-white/70">
            {p.platformHref
              ? `Accounts and passes live on ${p.platformName}. Sign in there to watch every game live and every replay.`
              : accountOnly
                ? 'Every game streams live, with the replay up after the final horn. All it takes is a free account.'
                : `Watch every game live with full replays on any screen.${gamePassFrom ? ` Or buy a single game from ${gamePassFrom}.` : ''}`}
          </p>
          {p.needs === 'signin' && !p.platformHref && !accountOnly && (
            <p className="mt-3 text-sm text-white/65">
              Already have a pass? <a href={p.loginHref} className="font-semibold text-white underline underline-offset-2 hover:text-white/80">Sign in</a>
            </p>
          )}
        </div>
        {p.platformHref ? (
          <div className="flex lg:justify-end">
            <a href={p.platformHref} className={cx(btn, 'h-11 bg-accent px-5 text-accent-contrast hover:brightness-110')}>Watch on {p.platformName} <ArrowRight className="size-4" aria-hidden /></a>
          </div>
        ) : accountOnly ? (
          <div className="flex flex-wrap gap-2 lg:justify-end">
            <a href={p.loginHref} className={cx(btn, 'h-11 bg-white px-5 text-slate-900 hover:bg-slate-100')}><LogIn className="size-4" aria-hidden /> Sign in</a>
            <a href={p.signupHref} className={cx(btn, 'h-11 px-5 text-white ring-1 ring-inset ring-white/40 hover:bg-white/10')}>Create a free account</a>
          </div>
        ) : p.offers.length ? (
          <div>
            <ul className="grid gap-3 sm:grid-cols-2">
              {p.offers.slice(0, 4).map((o, i) => (
                <li key={o.href}>
                  <a
                    href={o.href}
                    className={cx(
                      'group flex h-full flex-col rounded-xl p-4 ring-1 ring-inset transition',
                      i === 0 ? 'bg-white text-slate-900 ring-white hover:bg-slate-50' : 'bg-white/[0.06] text-white ring-white/15 hover:bg-white/10',
                    )}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="font-display text-lg font-bold uppercase leading-tight">{o.name}</span>
                      {o.highlight && (
                        <span className={cx('shrink-0 rounded-full px-2 py-0.5 text-[0.6875rem] font-bold uppercase tracking-wide', i === 0 ? 'bg-accent text-accent-contrast' : 'bg-white/15 text-white')}>{o.highlight}</span>
                      )}
                    </span>
                    {o.tagline && <span className={cx('mt-1 text-sm', i === 0 ? 'text-slate-600' : 'text-white/65')}>{o.tagline}</span>}
                    <span className="mt-auto flex items-center justify-between gap-2 pt-3">
                      <span className="font-semibold">{o.price}</span>
                      <ArrowRight className="size-4 transition group-hover:translate-x-0.5" aria-hidden />
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-white/70">
              <a href={p.packagesHref} className="inline-flex items-center gap-1 font-semibold text-white hover:underline">Compare packages <ArrowRight className="size-3.5" aria-hidden /></a>
              {gamePassFrom && <span className="inline-flex items-center gap-1.5"><Ticket className="size-3.5" aria-hidden /> Single games from {gamePassFrom}</span>}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2 lg:justify-end">
            <a href={p.packagesHref} className={cx(btn, 'h-11 bg-accent px-5 text-accent-contrast hover:brightness-110')}>See the packages <ArrowRight className="size-4" aria-hidden /></a>
            {gamePassFrom && <span className="inline-flex h-11 items-center gap-1.5 px-2 text-sm text-white/70"><Ticket className="size-4" aria-hidden /> Single games from {gamePassFrom}</span>}
          </div>
        )}
      </div>
    </section>
  );
}
