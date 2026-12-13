import Link from 'next/link';
import { getViewer } from '@/lib/auth/viewer';
import { officeLeaguesFor } from '@/lib/auth/office';
import { platformName } from '@/lib/commerce/settings';
import { AccountMenu } from './AccountMenu';
import { PlatformMark } from './PlatformMark';

const NAV = [
  { href: '/scores', label: 'Scores' },
  { href: '/leagues', label: 'Leagues' },
  { href: '/watch', label: 'Watch' },
  { href: '/packages', label: 'Packages' },
];

export async function PlatformHeader() {
  const viewer = await getViewer();
  const office = await officeLeaguesFor(viewer);
  return (
    <header className="sticky top-0 z-30 border-b border-white/10 bg-[#0b1f3a]/95 text-white backdrop-blur">
      <div className="mx-auto flex h-16 max-w-7xl items-center gap-6 px-4 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5">
          <PlatformMark />
          <span className="font-display text-xl font-extrabold uppercase tracking-wide">{await platformName()}</span>
        </Link>
        <nav className="hidden items-center gap-1 md:flex">
          {NAV.map(n => (
            <Link key={n.href} href={n.href} className="rounded-lg px-3 py-2 text-sm font-semibold text-white/80 hover:bg-white/10 hover:text-white">
              {n.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <AccountMenu viewer={viewer} officeLeagues={office} />
        </div>
      </div>
      <nav className="no-scrollbar flex gap-1 overflow-x-auto border-t border-white/10 px-3 py-1.5 md:hidden">
        {NAV.map(n => (
          <Link key={n.href} href={n.href} className="shrink-0 rounded-md px-3 py-1.5 text-sm font-semibold text-white/80">{n.label}</Link>
        ))}
      </nav>
    </header>
  );
}
