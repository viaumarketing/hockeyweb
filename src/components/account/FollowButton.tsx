// Follow a team (alerts, My Hockey), for team pages. Owned by the accounts module. On a league's own
// domain the platform's sign-in doesn't reach, so it links to the platform to follow there.
import { Plus } from 'lucide-react';
import { headers } from 'next/headers';
import { isFollowingTeam, teamLabel } from '@/lib/accounts/follows';
import { getViewer } from '@/lib/auth/viewer';
import { env } from '@/lib/env';
import type { Site } from '@/lib/leagues';
import { FollowToggle } from './FollowToggle';

const linkClass = 'inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-white px-4 text-sm font-semibold text-slate-800 ring-1 ring-inset ring-slate-300 hover:bg-slate-50';

export async function FollowButton({ site, teamId }: { site: Site; teamId: number }) {
  if (site.mode === 'domain') {
    return (
      <a href={`${env.appUrl}/account/following?league=${encodeURIComponent(site.league.slug)}&team=${teamId}`} className={linkClass}>
        <Plus className="size-4" aria-hidden /> Follow
      </a>
    );
  }
  const viewer = await getViewer();
  if (!viewer) {
    // back to this page after signing in (on the platform's address, where sign-in lives)
    const path = (await headers()).get('x-hw-path') || '/';
    const back = site.mode === 'path' ? path : `/${site.league.slug}${path === '/' ? '' : path}`;
    return (
      <a href={`/login?next=${encodeURIComponent(back)}`} className={linkClass}>
        <Plus className="size-4" aria-hidden /> Follow
      </a>
    );
  }
  const [following, label] = await Promise.all([isFollowingTeam(viewer.id, teamId), teamLabel(teamId)]);
  return <FollowToggle id={teamId} following={following} label={label} />;
}
