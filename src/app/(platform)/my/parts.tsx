// The pieces of My Hockey: section headings, team cards, news, what you can watch.
import { ArrowRight, Check, CirclePlay, Lock, Ticket } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { GameSummary } from '@/components/hockey/summary';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Badge } from '@/components/ui/Badge';
import { buttonClass } from '@/components/ui/Button';
import type { NewsItem, TeamCard, WatchInfo } from '@/lib/accounts/my-hockey';
import type { Entitlement } from '@/lib/commerce/access';
import { packagesUrl } from '@/lib/commerce/access';
import { cx } from '@/lib/cx';
import { formatDay, formatTime, relativeTime } from '@/lib/dates';
import { intervalLabel, formatMoney } from '@/lib/money';
import { storyImage } from '@/lib/site/story-image';
import { ordinal } from '@/lib/text';

export function Section({ id, title, icon, action, children, className }: {
  id: string; title: ReactNode; icon?: ReactNode; action?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <section aria-labelledby={id} className={className}>
      <div className="mb-3 flex items-end justify-between gap-3">
        <h2 id={id} className="flex items-center gap-2 font-display text-xl font-bold uppercase tracking-wide text-slate-900 [&_svg]:size-5">{icon}{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function QuietNote({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed border-slate-300 bg-white/60 px-4 py-6 text-center text-sm text-slate-500">{children}</p>;
}

/** "W 4–2", "L 2–3 OT" for a team's game. */
function resultFor(g: GameSummary, teamId: number): { text: string; tone: 'green' | 'red' | 'neutral' } {
  const home = g.home.id === teamId;
  const us = home ? g.homeScore : g.awayScore;
  const them = home ? g.awayScore : g.homeScore;
  const extra = g.finalType === 'OT' || g.finalType === 'SO' ? ` ${g.finalType}` : '';
  if (us > them) return { text: `W ${us}–${them}${extra}`, tone: 'green' };
  if (us < them) return { text: `${extra ? 'OTL' : 'L'} ${us}–${them}${extra}`, tone: extra ? 'neutral' : 'red' };
  return { text: `T ${us}–${them}`, tone: 'neutral' };
}

function opponent(g: GameSummary, teamId: number): string {
  return g.home.id === teamId ? `vs ${g.away.abbr || g.away.name}` : `at ${g.home.abbr || g.home.name}`;
}

export function TeamCards({ cards, multiLeague }: { cards: TeamCard[]; multiLeague: boolean }) {
  return (
    <ul className="space-y-3">
      {cards.map(({ team: t, href, standing: s, next, last }) => {
        const r = last ? resultFor(last, t.id) : null;
        return (
          <li key={t.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
            <div className="h-1" style={{ background: `linear-gradient(90deg, ${t.primaryColor}, ${t.secondaryColor})` }} aria-hidden />
            <div className="p-4">
              <div className="flex items-center gap-3">
                <TeamLogo team={t} size={44} />
                <div className="min-w-0 flex-1">
                  <Link href={href} className="block truncate font-semibold text-slate-900 hover:underline">{t.city} {t.name}</Link>
                  <p className="truncate text-xs text-slate-500">
                    {multiLeague && <>{t.leagueAbbr} · </>}
                    {s ? <>{ordinal(s.position)} {s.group ? `in ${s.group}` : 'in the league'}</> : 'Season not started'}
                  </p>
                </div>
                {s && (
                  <div className="text-right">
                    <p className="score text-2xl text-slate-900">{s.row.pts}</p>
                    <p className="text-[0.625rem] font-semibold uppercase tracking-wider text-slate-400">pts</p>
                  </div>
                )}
              </div>
              {s && (
                <dl className="mt-3 grid grid-cols-3 divide-x divide-slate-100 rounded-lg bg-slate-50 py-2 text-center">
                  <div><dt className="text-[0.625rem] font-semibold uppercase tracking-wider text-slate-400">Record</dt><dd className="text-sm font-semibold tabular-nums text-slate-800">{s.row.w}-{s.row.l}-{s.row.otl + s.row.sol}</dd></div>
                  <div><dt className="text-[0.625rem] font-semibold uppercase tracking-wider text-slate-400">Last 10</dt><dd className="text-sm font-semibold tabular-nums text-slate-800">{s.row.l10 || '–'}</dd></div>
                  <div><dt className="text-[0.625rem] font-semibold uppercase tracking-wider text-slate-400">Streak</dt><dd className={cx('text-sm font-semibold tabular-nums', s.row.streak?.startsWith('W') ? 'text-emerald-700' : 'text-slate-800')}>{s.row.streak || '–'}</dd></div>
                </dl>
              )}
              {(next || last) && (
                <div className="mt-3 space-y-1.5 text-xs">
                  {next && (
                    <Link href={next.href} className="flex items-center justify-between gap-2 text-slate-600 hover:text-slate-900">
                      <span className="font-semibold uppercase tracking-wide text-slate-400">Next</span>
                      <span className="truncate">{next.status === 'live' ? <span className="font-semibold text-live">Live now</span> : `${formatDay(next.date)} · ${formatTime(next.time)}`} {opponent(next, t.id)}</span>
                    </Link>
                  )}
                  {last && r && (
                    <Link href={last.href} className="flex items-center justify-between gap-2 text-slate-600 hover:text-slate-900">
                      <span className="font-semibold uppercase tracking-wide text-slate-400">Last</span>
                      <span className="flex items-center gap-1.5 truncate">
                        {last.hasVideo && <CirclePlay className="size-3.5 text-brand" aria-label="Replay" />}
                        <Badge tone={r.tone}>{r.text}</Badge> {opponent(last, t.id)}
                      </span>
                    </Link>
                  )}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function NewsGrid({ items }: { items: NewsItem[] }) {
  return (
    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      {items.map((n, i) => {
        const img = storyImage(n);
        return (
          <li key={n.id} className={cx(i === 0 && img ? 'sm:col-span-2' : '')}>
            <Link href={n.href} className="group flex h-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card transition-shadow hover:shadow-lift">
              {img && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={img} alt="" loading="lazy" className={cx('w-full bg-slate-100 object-cover', i === 0 ? 'aspect-[21/9]' : 'aspect-[16/9]')} />
              )}
              <div className="flex flex-1 flex-col p-4">
                <p className="eyebrow">{n.team || n.league}</p>
                <h3 className="mt-1 font-display text-lg font-bold leading-snug text-slate-900 group-hover:underline">{n.title}</h3>
                {n.summary && <p className="mt-1 line-clamp-2 text-sm text-slate-600">{n.summary}</p>}
                <p className="mt-auto pt-3 text-xs text-slate-400">{n.team ? `${n.league} · ` : ''}{relativeTime(n.publishedAt)}</p>
              </div>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

const FEATURE: Record<string, string> = { live: 'Live', replays: 'Replays', premium_stats: 'Premium stats', ad_free: 'No ads', downloads: 'Downloads' };

function accessText(w: WatchInfo): string {
  if (!w.access.ok) return w.access.reason === 'signin' ? 'Sign in to watch' : 'Not included yet';
  switch (w.access.reason) {
    case 'free': return 'Free to watch';
    case 'account': return 'Free with your account';
    case 'staff': return 'You’re on the staff';
    case 'comp': return 'Included (given by the league)';
    default: return 'Included in your pass';
  }
}

export function WatchCard({ watch, passes }: { watch: WatchInfo[]; passes: Entitlement[] }) {
  const named = passes.filter(p => p.kind !== 'game_pass');
  const gamePasses = passes.length - named.length;
  return (
    <div className="space-y-4">
      {named.length > 0 && (
        <ul className="space-y-2">
          {named.map(p => (
            <li key={p.purchaseId} className="rounded-lg bg-brand-soft/60 p-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-slate-900"><Ticket className="size-4 text-brand" aria-hidden />{p.label}</p>
              <p className="mt-0.5 text-xs text-slate-600">
                {p.leagues === 'all' ? 'Every league' : `${p.leagues.length} ${p.leagues.length === 1 ? 'league' : 'leagues'}`}
                {' · '}{p.features.map(f => FEATURE[f] || f).join(', ')}
                {p.endsAt ? ` · until ${formatDay(p.endsAt.toISOString().slice(0, 10), 'medium')}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
      {gamePasses > 0 && <p className="text-xs text-slate-500">Plus {gamePasses} single-game {gamePasses === 1 ? 'pass' : 'passes'}.</p>}
      {watch.length > 0 && (
        <ul className="divide-y divide-slate-100 text-sm">
          {watch.map(w => (
            <li key={w.league.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0">
                <span className="block truncate font-medium text-slate-800">{w.league.shortName || w.league.name}</span>
                <span className={cx('flex items-center gap-1 text-xs', w.access.ok ? 'text-emerald-700' : 'text-slate-500')}>
                  {w.access.ok ? <Check className="size-3.5" aria-hidden /> : <Lock className="size-3.5" aria-hidden />}{accessText(w)}
                </span>
              </span>
              {!w.access.ok && (
                <Link href={packagesUrl(w.league.slug)} className={buttonClass('accent', 'xs', 'shrink-0')}>
                  {w.offer?.from ? `From ${formatMoney(w.offer.from.amount, w.offer.from.currency, { compact: true })}${w.offer.from.kind === 'recurring' ? intervalLabel(w.offer.from.interval, w.offer.from.intervalCount) : ''}` : 'Get access'}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      <Link href="/account/purchases" className="inline-flex items-center gap-1 text-sm font-semibold text-brand hover:underline">
        Packages &amp; passes <ArrowRight className="size-4" aria-hidden />
      </Link>
    </div>
  );
}
