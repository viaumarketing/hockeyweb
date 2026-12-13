// A team's logo, or a shield in its colours with its abbreviation when it has none.
import { cx } from '@/lib/cx';
import { mediaUrl } from '@/lib/storage-url';

export interface LogoTeam {
  name: string;
  city?: string | null;
  abbr?: string | null;
  primaryColor?: string | null;
  secondaryColor?: string | null;
  logoKey?: string | null;
}

const hex = (c: string | null | undefined, d: string) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c! : d);

function readable(bg: string) {
  const n = parseInt(bg.slice(1), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.6 ? '#0f172a' : '#ffffff';
}

export function TeamLogo({ team, size = 40, className }: { team: LogoTeam; size?: number; className?: string }) {
  const label = `${team.city ? `${team.city} ` : ''}${team.name}`;
  const url = mediaUrl(team.logoKey);
  if (url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={url} alt={label} width={size} height={size} loading="lazy" decoding="async" className={cx('shrink-0 object-contain', className)} style={{ width: size, height: size }} />
    );
  }
  const primary = hex(team.primaryColor, '#334155');
  const secondary = hex(team.secondaryColor, '#cbd5e1');
  const text = (team.abbr || team.name || '?').slice(0, 3).toUpperCase();
  return (
    <svg viewBox="0 0 40 44" width={size} height={size * 1.1} role="img" aria-label={label} className={cx('shrink-0', className)} style={{ width: size, height: size }}>
      <path d="M20 1.5 37.5 7v14.5c0 10.6-7.4 17.4-17.5 21-10.1-3.6-17.5-10.4-17.5-21V7L20 1.5Z" fill={primary} stroke={secondary} strokeWidth="2.5" />
      <text x="20" y={text.length > 2 ? 25.5 : 26.5} textAnchor="middle" fontFamily="var(--font-barlow), sans-serif" fontWeight="800" fontSize={text.length > 2 ? 12.5 : 15} fill={readable(primary)}>
        {text}
      </text>
    </svg>
  );
}
