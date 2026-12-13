// Small pieces for people and teams in tables and lists: a player with photo and link, a team with
// its logo and link, a roster status badge.
import Link from 'next/link';
import { TeamLogo, type LogoTeam } from '@/components/hockey/TeamLogo';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { cx } from '@/lib/cx';
import { ROSTER_STATUS_LABEL } from '@/lib/hockey/format';

export function PlayerCell({ player, href, letter, sub, photo = true, className }: {
  player: { firstName: string; lastName: string; photoKey?: string | null };
  href: string;
  letter?: string | null;
  /** a second line, or a note after the name (team, position) */
  sub?: React.ReactNode;
  photo?: boolean;
  className?: string;
}) {
  const name = `${player.firstName} ${player.lastName}`;
  return (
    <span className={cx('flex min-w-0 items-center gap-2.5', className)}>
      {photo && <Avatar name={name} photoKey={player.photoKey} size={28} />}
      <span className="min-w-0">
        <Link href={href} className="font-medium text-slate-900 hover:text-brand hover:underline">{name}</Link>
        {letter && <span className="ml-1 text-xs font-bold text-accent" title={letter === 'C' ? 'Captain' : 'Alternate captain'}>{letter}</span>}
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
export function RosterStatus({ status }: { status: string | null | undefined }) {
  if (!status || status === 'active') return null;
  const tone = status === 'ap' ? 'blue' : status === 'injured' ? 'amber' : status === 'suspended' ? 'red' : 'neutral';
  const label = status === 'ap' ? 'AP' : ROSTER_STATUS_LABEL[status] || status;
  return <Badge tone={tone} className="ml-1.5 align-middle !text-[0.625rem] uppercase"><span title={ROSTER_STATUS_LABEL[status] || status}>{label}</span></Badge>;
}
