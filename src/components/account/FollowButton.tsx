// Follow a team (alerts, My Hockey). Owned by the accounts module. Renders nothing on a league's
// own domain, where the platform's sign-in does not reach.
import type { Site } from '@/lib/leagues';

export async function FollowButton(_props: { site: Site; teamId: number }) {
  return null;
}
