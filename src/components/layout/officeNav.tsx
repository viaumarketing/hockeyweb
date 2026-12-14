// The league office menu, by role. Icons are passed as elements so the client sidebar can show them.
import {
  Award, BarChart3, BellRing, CalendarDays, ClipboardCheck, ClipboardList, CreditCard, FileText, Gavel, History, Home, Image, Images,
  LayoutGrid, ListOrdered, MapPin, Megaphone, Newspaper, Puzzle, Repeat, Settings, Share2, Shield, Shirt, Trophy, UserCog, Users,
  Video, Vote, Wallet, Whistle,
} from 'lucide-react';
import type { NavGroup } from './SideNav';
import type { LeagueRole } from '@/db/schema/leagues';

/** opts.locked: the plan isn't paid for (Plan & billing only). opts.badges: counts to show, by the item's path after the
 *  office's (movement, playoffs, discipline...). */
export function officeNav(
  slug: string,
  roles: { admin: boolean; editor: boolean; scorekeeper: boolean; team: boolean },
  opts: { locked?: boolean; badges?: Record<string, string | number> } = {},
): NavGroup[] {
  const b = `/office/${slug}`;
  // a league whose plan isn't paid for: its office opens on Plan & billing only
  if (opts.locked) return [{ items: [{ href: `${b}/billing`, label: 'Plan & billing', icon: <Wallet /> }] }];
  const groups: NavGroup[] = [{ items: [{ href: b, label: 'Dashboard', icon: <Home />, exact: true }] }];
  const games: NavGroup = { label: 'Game day', items: [
    { href: `${b}/games`, label: 'Games & scoring', icon: <ClipboardList /> },
  ] };
  // team managers send their lineups before games; the office sees every team's
  if (roles.admin || roles.team) games.items.push({ href: `${b}/lineups`, label: 'Lineups', icon: <Users /> });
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
        { href: `${b}/registration`, label: 'Registration', icon: <ClipboardCheck /> },
      ] : []),
      // team managers: their own team's trades, claims, lists, suspensions and home dates
      ...(!roles.admin && roles.team ? [
        { href: `${b}/movement`, label: 'Trades, waivers & lists', icon: <Repeat /> },
        { href: `${b}/discipline/suspensions`, label: 'Suspensions', icon: <Gavel /> },
        { href: `${b}/schedule/home-dates`, label: 'Home dates', icon: <CalendarDays /> },
      ] : []),
      { href: `${b}/drafts`, label: 'Draft', icon: <ListOrdered /> },
    ] });
  }
  if (roles.admin || roles.editor || roles.team) {
    groups.push({ label: 'Content', items: [
      { href: `${b}/news`, label: 'News', icon: <Newspaper /> },
      ...(roles.admin || roles.editor ? [
        { href: `${b}/sponsors`, label: 'Sponsors', icon: <Megaphone /> },
        { href: `${b}/media`, label: 'Media library', icon: <Image /> },
        { href: `${b}/photos`, label: 'Photos', icon: <Images /> },
        { href: `${b}/pages`, label: 'Pages & menu', icon: <FileText /> },
        { href: `${b}/voting`, label: 'Fan voting', icon: <Vote /> },
      ] : []),
      ...(roles.admin ? [{ href: `${b}/social`, label: 'Social media', icon: <Share2 /> }] : []),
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
      { href: `${b}/widgets`, label: 'Widgets & API', icon: <Puzzle /> },
      { href: `${b}/history`, label: 'Change history', icon: <History /> },
      { href: `${b}/billing`, label: 'Plan & billing', icon: <Wallet /> },
    ] });
  }
  const badges = opts.badges ?? {};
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

