// Small pieces for people and teams in tables and lists: a player with photo and link (with the C
// or A they wear and a rookie mark), a team with its logo and link, a roster status badge.
import Link from 'next/link';
import { TeamLogo, type LogoTeam } from '@/components/hockey/TeamLogo';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { cx } from '@/lib/cx';
import { LETTER_LABEL, ROSTER_STATUS_LABEL } from '@/lib/hockey/format';
import type { Translator } from '@/lib/i18n';
import { siteText } from '@/lib/site/language';

/** The C or A a player wears. */
export async function LetterMark({ letter, className, t: given }: { letter: string | null | undefined; className?: string; t?: Translator }) {
  if (!letter) return null;
  const t = await siteText(given);
  return <abbr title={LETTER_LABEL[letter] ? t(LETTER_LABEL[letter]) : letter} className={cx('ml-1 text-xs font-bold text-accent no-underline', className)}>{letter}</abbr>;
}

/** R: a rookie this season. */
export async function RookieMark({ className, t: given }: { className?: string; t?: Translator }) {
  const t = await siteText(given);
  return (
    <abbr title={t('Rookie')} className={cx('ml-1.5 inline-block rounded bg-slate-100 px-1 align-[1px] text-[0.625rem] font-bold leading-4 text-slate-600 no-underline ring-1 ring-inset ring-slate-200', className)}>R</abbr>
  );
}

export function PlayerCell({ player, href, letter, rookie, sub, photo = true, className, t }: {
  player: { firstName: string; lastName: string; photoKey?: string | null };
  href: string;
  letter?: string | null;
  rookie?: boolean;
  /** a second line, or a note after the name (team, position) */
  sub?: React.ReactNode;
  photo?: boolean;
  className?: string;
  t?: Translator;
}) {
  const name = `${player.firstName} ${player.lastName}`;
  return (
    <span className={cx('flex min-w-0 items-center gap-2.5', className)}>
      {photo && <Avatar name={name} photoKey={player.photoKey} size={28} />}
      <span className="min-w-0">
        <Link href={href} className="font-medium text-slate-900 hover:text-brand hover:underline">{name}</Link>
        <LetterMark letter={letter} t={t} />
        {rookie && <RookieMark t={t} />}
        {sub && <span className="block text-xs text-slate-500">{sub}</span>}
      </span>
    </span>
  );
}

export function TeamCell({ team, href, short, size = 24, className }: {
  team: LogoTeam & { abbr?: string | null };
  href: string;
  short?: boolean;
  size?: number;
  className?: string;
}) {
  return (
    <Link href={href} className={cx('group flex min-w-0 items-center gap-2', className)}>
      <TeamLogo team={team} size={size} />
      <span className="truncate font-medium text-slate-800 group-hover:text-brand group-hover:underline">
        {short ? team.abbr || team.name : `${team.city ? `${team.city} ` : ''}${team.name}`}
      </span>
    </Link>
  );
}

/** A badge for a roster status worth pointing out (affiliate, injured, suspended...). */
export async function RosterStatus({ status, t: given }: { status: string | null | undefined; t?: Translator }) {
  if (!status || status === 'active') return null;
  const t = await siteText(given);
  const tone = status === 'ap' ? 'blue' : status === 'injured' ? 'amber' : status === 'suspended' ? 'red' : 'neutral';
  const full = ROSTER_STATUS_LABEL[status] ? t(ROSTER_STATUS_LABEL[status]) : status;
  const label = status === 'ap' ? 'AP' : full;
  return <Badge tone={tone} className="ml-1.5 align-middle !text-[0.625rem] uppercase"><span title={full}>{label}</span></Badge>;
}
