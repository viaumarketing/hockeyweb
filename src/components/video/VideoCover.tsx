// The backdrop of a video panel without a player: the two teams' colours and logos. The caller
// places and sizes it (absolute over a thumbnail, or in the flow where the player would be).
import type { ReactNode } from 'react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import type { CardTeam } from '@/components/hockey/summary';
import { cx } from '@/lib/cx';
import { safeColor } from '@/lib/text';

export function VideoCover({ home, away, children, className, compact = false }: {
  home: Pick<CardTeam, 'name' | 'city' | 'abbr' | 'primaryColor' | 'secondaryColor' | 'logoKey'>;
  away: Pick<CardTeam, 'name' | 'city' | 'abbr' | 'primaryColor' | 'secondaryColor' | 'logoKey'>;
  children?: ReactNode;
  className?: string;
  compact?: boolean;
}) {
  const a = safeColor(away.primaryColor, '#334155');
  const h = safeColor(home.primaryColor, '#1e293b');
  return (
    <div
      className={cx('isolate flex flex-col items-center justify-center overflow-hidden text-center text-white', className)}
      style={{ background: `linear-gradient(120deg, ${a} 0%, #0b1220 48%, #0b1220 52%, ${h} 100%)` }}
    >
      <div aria-hidden className="absolute inset-0 -z-10 bg-[radial-gradient(60%_80%_at_50%_50%,rgba(2,6,23,0.35),rgba(2,6,23,0.85))]" />
      <div aria-hidden className={cx('flex items-center', compact ? 'gap-3' : 'mb-4 gap-5')}>
        <TeamLogo team={away} size={compact ? 36 : 56} className="drop-shadow-lg" />
        <span className={cx('font-display font-bold text-white/50', compact ? 'text-sm' : 'text-lg')}>@</span>
        <TeamLogo team={home} size={compact ? 36 : 56} className="drop-shadow-lg" />
      </div>
      {children}
    </div>
  );
}
