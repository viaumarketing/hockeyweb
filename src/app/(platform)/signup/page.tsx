import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/account/AuthShell';
import { teamsToPick } from '@/lib/accounts/follows';
import { safeNext } from '@/lib/auth/next-path';
import { getViewer } from '@/lib/auth/viewer';
import { platformName } from '@/lib/commerce/settings';
import { listLeagues } from '@/lib/leagues';
import { SignupForm } from './SignupForm';

export const metadata = { title: 'Create your account', robots: { index: false } };

export default async function SignupPage({ searchParams }: PageProps<'/signup'>) {
  const sp = await searchParams;
  const next = safeNext(sp.next, '/my');
  if (await getViewer()) redirect(next);
  const q = sp.next ? `?next=${encodeURIComponent(String(sp.next))}` : '';
  // a team to follow from the start (optional): the public leagues' teams
  const leagues = await listLeagues();
  const teams = (await Promise.all(leagues.map(async l => ({
    league: l.shortName || l.name, options: (await teamsToPick(l.id)).map(t => ({ id: t.id, label: `${t.city} ${t.name}` })),
  })))).filter(g => g.options.length);
  const team = Number(sp.team) || null;
  return (
    <AuthShell
      title="Create your account"
      subtitle={`One account for every league on ${await platformName()}.`}
      footer={<>Already have an account? <Link href={`/login${q}`} className="link">Sign in</Link></>}
    >
      <SignupForm next={next} teams={teams} team={teams.some(g => g.options.some(o => o.id === team)) ? team : null} />
    </AuthShell>
  );
}
