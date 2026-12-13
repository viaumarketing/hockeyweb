// The league office menu, by role. Icons are passed as elements so the client sidebar can show them.
import {
  Award, BarChart3, BellRing, CalendarDays, ClipboardList, CreditCard, Gavel, History, Home, Image, LayoutGrid, ListOrdered,
  MapPin, Megaphone, Newspaper, Repeat, Settings, Shield, Shirt, Trophy, UserCog, Video, Whistle,
} from 'lucide-react';
import type { NavGroup } from './SideNav';
import type { LeagueRole } from '@/db/schema/leagues';

/** badges: counts to show, by the item's path after the office's (movement, playoffs, discipline...). */
export function officeNav(
  slug: string, roles: { admin: boolean; editor: boolean; scorekeeper: boolean; team: boolean }, badges: Record<string, string | number> = {},
): NavGroup[] {
  const b = `/office/${slug}`;
  const groups: NavGroup[] = [{ items: [{ href: b, label: 'Dashboard', icon: <Home />, exact: true }] }];
  const games: NavGroup = { label: 'Game day', items: [
    { href: `${b}/games`, label: 'Games & scoring', icon: <ClipboardList /> },
  ] };
  if (roles.admin) games.items.push({ href: `${b}/schedule`, label: 'Schedule builder', icon: <CalendarDays /> });
  if (roles.admin || roles.scorekeeper) games.items.push({ href: `${b}/officials`, label: 'Officials', icon: <Whistle /> });
  groups.push(games);
  if (roles.admin || roles.team) {
    groups.push({ label: 'League', items: [
      ...(roles.admin ? [{ href: `${b}/seasons`, label: 'Seasons & divisions', icon: <LayoutGrid /> }] : []),
      { href: `${b}/teams`, label: 'Teams', icon: <Shield /> },
      { href: `${b}/players`, label: 'Players & rosters', icon: <Shirt /> },
      ...(roles.admin ? [
        { href: `${b}/venues`, label: 'Venues', icon: <MapPin /> },
        { href: `${b}/playoffs`, label: 'Playoffs', icon: <Trophy /> },
        { href: `${b}/movement`, label: 'Trades, waivers & lists', icon: <Repeat /> },
        { href: `${b}/discipline`, label: 'Discipline', icon: <Gavel /> },
        { href: `${b}/awards`, label: 'Awards', icon: <Award /> },
      ] : []),
    ] });
  }
  if (roles.admin || roles.editor || roles.team) {
    groups.push({ label: 'Content', items: [
      { href: `${b}/news`, label: 'News', icon: <Newspaper /> },
      ...(roles.admin || roles.editor ? [
        { href: `${b}/sponsors`, label: 'Sponsors', icon: <Megaphone /> },
        { href: `${b}/media`, label: 'Media library', icon: <Image /> },
      ] : []),
    ] });
  }
  if (roles.admin) {
    groups.push({ label: 'Video & store', items: [
      { href: `${b}/video`, label: 'Cameras & video', icon: <Video /> },
      { href: `${b}/store`, label: 'Passes & packages', icon: <CreditCard /> },
      { href: `${b}/reports`, label: 'Reports', icon: <BarChart3 /> },
    ] });
    groups.push({ label: 'Settings', items: [
      { href: `${b}/settings`, label: 'League settings', icon: <Settings /> },
      { href: `${b}/fans`, label: 'Fans & alerts', icon: <BellRing /> },
      { href: `${b}/rules`, label: 'Rules & standings', icon: <ListOrdered /> },
      { href: `${b}/staff`, label: 'Staff & roles', icon: <UserCog /> },
      { href: `${b}/history`, label: 'Change history', icon: <History /> },
    ] });
  }
  for (const g of groups) {
    for (const item of g.items) {
      const badge = badges[item.href.slice(b.length + 1).split('/')[0]];
      if (badge && !item.badge) item.badge = badge;
    }
  }
  return groups;
}

export const roleFlags = (roles: LeagueRole[], isAdmin: boolean) => ({
  admin: isAdmin,
  editor: roles.includes('editor'),
  scorekeeper: roles.includes('scorekeeper'),
  team: roles.includes('team'),
});

