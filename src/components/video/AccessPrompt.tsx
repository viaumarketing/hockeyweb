// What it takes to watch, shown in place of the player: sign in (video free with an account), or
// a package or game pass. Links go to the platform's own pages (sign-in, packages, checkout),
// which work from any league site. In the league site's language (`t`).
import { ArrowRight, Check, LogIn, Ticket } from 'lucide-react';
import type { PackageOffer } from '@/lib/commerce/access';
import { cx } from '@/lib/cx';
import { translator, type Translator } from '@/lib/i18n';
import { siteMoney } from '@/lib/i18n/format';
import { formatMoney, intervalLabel } from '@/lib/money';

/** A package's price, "$99/year" or "$40 · Season" (in French "99 $/an"). */
export function offerPrice(f: PackageOffer['from'], t: Translator = translator('en')): string {
  if (!f) return '';
  const fr = t.locale === 'fr';
  // whole amounts without the cents, as in English: "99 $/an"
  const whole = f.amount % 100 === 0;
  const m = fr ? siteMoney('fr', f.amount, f.currency).replace(whole ? /,00(?=\s)/ : /(?!)/, '') : formatMoney(f.amount, f.currency, { compact: true });
  if (f.kind !== 'recurring') return `${m} · ${f.label}`;
  if (!fr || !f.interval) return `${m}${intervalLabel(f.interval, f.intervalCount)}`;
  const many = (f.intervalCount ?? 1) > 1;
  return f.interval === 'year'
    ? (many ? t('{price} every {n} years', { price: m, n: f.intervalCount ?? 1 }) : t('{price}/year', { price: m }))
    : (many ? t('{price} every {n} months', { price: m, n: f.intervalCount ?? 1 }) : t('{price}/month', { price: m }));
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
  /** the league site's language */
  t?: Translator;
}

const btn = 'inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors whitespace-nowrap';

export function AccessPrompt(p: AccessPromptProps) {
  const t = p.t ?? translator('en');
  const live = p.kind === 'live';
  const accountOnly = p.access === 'account' || p.freeGame;
  if (p.platformHref) {
    return (
      <div className="max-w-md px-5">
        <p className={cx('font-display font-bold uppercase', p.compact ? 'text-lg' : 'text-2xl sm:text-3xl')}>{live ? t('Watch live on {platform}', { platform: p.platformName }) : t('Watch the replay on {platform}', { platform: p.platformName })}</p>
        <p className="mt-1.5 text-sm text-white/75">
          {accountOnly ? t('Watching is free with an account.') : t('Video is included with a package or a game pass.')} {t('Accounts and passes live on {platform}.', { platform: p.platformName })}
        </p>
        <div className="mt-4 flex justify-center">
          <a href={p.platformHref} className={cx(btn, 'h-11 bg-accent px-5 text-accent-contrast hover:brightness-110')}>{t('Watch on {platform}', { platform: p.platformName })} <ArrowRight className="size-4" /></a>
        </div>
      </div>
    );
  }
  if (accountOnly) {
    return (
      <div className="max-w-md px-5">
        <p className={cx('font-display font-bold uppercase', p.compact ? 'text-lg' : 'text-2xl sm:text-3xl')}>{live ? t('Sign in to watch live') : t('Sign in to watch the replay')}</p>
        <p className="mt-1.5 text-sm text-white/75">{p.freeGame ? t('This game is free to watch with an account.') : t('Watching is free with an account.')}</p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <a href={p.loginHref} className={cx(btn, 'h-11 bg-white px-5 text-slate-900 hover:bg-slate-100')}><LogIn className="size-4" /> {t('Sign in')}</a>
          <a href={p.signupHref} className={cx(btn, 'h-11 px-5 text-white ring-1 ring-inset ring-white/40 hover:bg-white/10')}>{t('Create a free account')}</a>
        </div>
      </div>
    );
  }
  const offers = p.offers.slice(0, p.compact ? 2 : 3);
  return (
    <div className="w-full max-w-2xl px-4">
      <p className={cx('font-display font-bold uppercase', p.compact ? 'text-lg' : 'text-2xl sm:text-3xl')}>{live ? t('Watch live with a pass') : t('Watch the replay with a pass')}</p>
      {!offers.length && !p.gamePass ? (
        <p className="mt-1.5 text-sm text-white/75">{t('Passes for this league aren’t on sale right now.')}</p>
      ) : (
        <>
          <p className="mt-1.5 hidden text-sm text-white/75 sm:block">{t('Every game, live and on demand, on any device.')}</p>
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
                <span className="flex items-center gap-1.5 font-semibold leading-tight"><Ticket className="size-4" /> {t('Just this game')}</span>
                <span className="mt-0.5 text-sm opacity-85">{p.gamePass.price}</span>
              </a>
            )}
          </div>
        </>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm text-white/75">
        <a href={p.packagesHref} className="inline-flex items-center gap-1 font-semibold text-white hover:underline">{t('Compare packages')} <ArrowRight className="size-3.5" /></a>
        {p.needs === 'signin' && <a href={p.loginHref} className="hover:text-white hover:underline">{t('Already have a pass? Sign in')}</a>}
        {p.needs === 'purchase' && <span className="inline-flex items-center gap-1"><Check className="size-3.5" /> {t('Signed in')}</span>}
      </div>
    </div>
  );
}
