// The signed-in person's menu (or Sign in), shown in every header; on a league's site or a team's
// site, in the site's language (the platform's own pages are in English).
import { ChevronDown, CreditCard, House, LayoutDashboard, LogOut, Settings, Shield, Star, Timer, User, Whistle } from 'lucide-react';
import Link from 'next/link';
import { Avatar } from '@/components/ui/Avatar';
import { Menu, MenuDivider, MenuItem, MenuLabel } from '@/components/ui/Menu';
import { displayName, isPlatformAdmin, type Viewer } from '@/lib/auth/permissions';
import { cached } from '@/lib/cache';
import { cx } from '@/lib/cx';
import { env } from '@/lib/env';
import { translator, type Locale } from '@/lib/i18n';
import { isOfficialUser } from '@/lib/office/officials';

/** Account links always point at the platform (league sites may be on their own domains). */
const app = (path: string, absolute: boolean) => (absolute ? `${env.appUrl}${path}` : path);

export async function AccountMenu({ viewer, officeLeagues = [], absolute = false, tone = 'dark', next, locale = 'en' }: {
  viewer: Viewer | null;
  officeLeagues?: { slug: string; name: string }[];
  /** links to the platform's own address (on custom domains) */
  absolute?: boolean;
  tone?: 'dark' | 'light';
  next?: string;
  /** the site's language */
  locale?: Locale;
}) {
  const t = translator(locale);
  if (!viewer) {
    return (
      <Link
        href={app(`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`, absolute)}
        className={cx('whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-semibold', tone === 'dark' ? 'bg-white/10 text-white hover:bg-white/20' : 'bg-slate-900 text-white hover:bg-slate-700')}
      >
        {t('Sign in')}
      </Link>
    );
  }
  const name = displayName(viewer);
  const scores = isPlatformAdmin(viewer) || viewer.memberships.some(m => m.role === 'admin' || m.role === 'scorekeeper' || m.role === 'team');
  // an account linked to a league's official: their games, availability and pay
  const official = await cached(`account:official:${viewer.id}`, [], () => isOfficialUser(viewer.id), 5 * 60_000).catch(() => false);
  return (
    <Menu
      buttonClassName={cx('py-1 pl-1 pr-2', tone === 'dark' ? 'text-white hover:bg-white/10' : 'text-slate-800 hover:bg-slate-100')}
      label={
        <>
          <Avatar name={name} size={30} />
          <span className="hidden max-w-36 truncate text-sm font-semibold sm:inline">{name}</span>
          <ChevronDown className="size-4 opacity-60" aria-hidden />
        </>
      }
    >
      <div className="border-b border-slate-100 px-3.5 pb-2.5 pt-1.5">
        <p className="truncate font-semibold text-slate-900">{name}</p>
        <p className="truncate text-xs text-slate-500">{viewer.email}</p>
      </div>
      <div className="py-1">
        <MenuItem href={app('/my', absolute)} icon={<House />}>{t('My Hockey')}</MenuItem>
        {official && <MenuItem href={app('/my/officiating', absolute)} icon={<Whistle />}>{t('Officiating')}</MenuItem>}
        <MenuItem href={app('/account', absolute)} icon={<User />}>{t('Your account')}</MenuItem>
        <MenuItem href={app('/account/following', absolute)} icon={<Star />}>{t('Teams you follow')}</MenuItem>
        <MenuItem href={app('/account/purchases', absolute)} icon={<CreditCard />}>{t('Packages & passes')}</MenuItem>
        <MenuItem href={app('/account/security', absolute)} icon={<Settings />}>{t('Sign-in & security')}</MenuItem>
      </div>
      {(officeLeagues.length > 0 || isPlatformAdmin(viewer) || scores) && (
        <>
          <MenuDivider />
          {officeLeagues.length > 0 && <MenuLabel>{t('League office')}</MenuLabel>}
          {officeLeagues.slice(0, 6).map(l => (
            <MenuItem key={l.slug} href={app(`/office/${l.slug}`, absolute)} icon={<LayoutDashboard />}>{l.name}</MenuItem>
          ))}
          {scores && <MenuItem href={app('/score', absolute)} icon={<Timer />}>{t('Score games')}</MenuItem>}
          {isPlatformAdmin(viewer) && <MenuItem href={app('/admin', absolute)} icon={<Shield />}>{t('Platform console')}</MenuItem>}
        </>
      )}
      <MenuDivider />
      <form action={app('/logout', absolute)} method="post">
        <button type="submit" className="flex w-full items-center gap-2.5 px-3.5 py-2 text-left hover:bg-slate-50 [&_svg]:size-4 [&_svg]:text-slate-400">
          <LogOut />
          {t('Sign out')}
        </button>
      </form>
    </Menu>
  );
}
