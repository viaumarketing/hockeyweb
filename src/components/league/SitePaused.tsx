// What the public sees while a league's site is paused (its plan ran out and the grace period
// with it). No word about money: the league's own people see why in their office.
import Link from 'next/link';
import { LeagueMark } from './LeagueMark';
import { platformName } from '@/lib/commerce/settings';
import { translator, type Locale } from '@/lib/i18n';

export async function SitePaused({ league, locale = 'en' }: { locale?: Locale; league: { name: string; abbreviation?: string | null; shortName?: string | null; logoKey?: string | null; primaryColor?: string | null; secondaryColor?: string | null; contactEmail?: string | null } }) {
  const t = translator(locale);
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-brand px-6 py-16 text-center text-brand-contrast">
      <LeagueMark league={league} size={72} />
      <h1 className="mt-6 font-display text-3xl font-extrabold uppercase tracking-tight sm:text-4xl">{league.name}</h1>
      <p className="mt-3 max-w-md text-base opacity-80">{t('This site is taking a short break. Scores, schedules and stats will be back soon.')}</p>
      {league.contactEmail && (
        <p className="mt-2 text-sm opacity-70">
          {t('Questions?')} <a href={`mailto:${league.contactEmail}`} className="underline underline-offset-2">{t('Write to the league')}</a>.
        </p>
      )}
      <Link href="/" className="mt-10 text-xs font-semibold uppercase tracking-wider opacity-60 hover:opacity-90">{await platformName()}</Link>
    </main>
  );
}
