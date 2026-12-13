import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowRight, CalendarDays, Lock, MonitorPlay, Radio, Ticket } from 'lucide-react';
import { LeagueMark } from '@/components/league/LeagueMark';
import { Card, CardBody } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { getViewer } from '@/lib/auth/viewer';
import { gamePassOn, packagesCovering, packagesUrl } from '@/lib/commerce/access';
import { gamePassGame, gamePassProblem, gameTitle, gameWhen } from '@/lib/commerce/checkout';
import { cadenceShort } from '@/lib/commerce/pricing';
import { getLeagueById } from '@/lib/leagues';
import { formatMoney } from '@/lib/money';
import { demoPayments } from '@/lib/stripe';
import { buyGamePass } from '../../actions';

export const metadata = { title: 'Game pass', robots: { index: false } };

export default async function GamePassPage({ params }: PageProps<'/checkout/game/[gameId]'>) {
  const g = await gamePassGame(Number((await params).gameId));
  const league = g ? await getLeagueById(g.leagueId) : null;
  if (!g || !league || league.status === 'hidden') notFound();
  const viewer = await getViewer();
  const [problem, packages] = await Promise.all([gamePassProblem(viewer, g), packagesCovering(league.id)]);
  const offer = await gamePassOn(league);
  const canWatch = problem === 'You can already watch this game.' || problem === 'This game is free to watch: no pass needed.';
  const gameUrl = `/${league.slug}/games/${g.id}`;

  return (
    <main className="mx-auto max-w-2xl px-4 py-10 sm:py-14">
      <div className="flex items-center gap-3">
        <LeagueMark league={league} size={40} />
        <p className="eyebrow">{league.name}</p>
      </div>
      <h1 className="mt-3 font-display text-3xl font-extrabold uppercase leading-tight sm:text-4xl">{gameTitle(g)}</h1>
      <p className="mt-2 flex items-center gap-2 text-slate-600"><CalendarDays className="size-4" aria-hidden /> {gameWhen(g)}</p>

      <Card className="mt-6">
        <CardBody className="p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="flex items-center gap-2 font-display text-xl font-bold uppercase"><Ticket className="size-5 text-accent" aria-hidden /> Single-game pass</p>
              <ul className="mt-3 space-y-1.5 text-sm text-slate-700">
                <li className="flex items-center gap-2"><Radio className="size-4 text-slate-400" aria-hidden /> Watch this game live</li>
                <li className="flex items-center gap-2"><MonitorPlay className="size-4 text-slate-400" aria-hidden /> Its full replay, whenever you like</li>
              </ul>
            </div>
            {offer && <p className="score text-4xl">{formatMoney(offer.amount, offer.currency)}</p>}
          </div>
          <div className="mt-6">
            {problem ? (
              <Notice tone={canWatch ? 'success' : 'info'}>
                {problem}{' '}
                {canWatch && <Link href={gameUrl} className="font-semibold underline">Go to the game</Link>}
              </Notice>
            ) : (
              <form action={buyGamePass} className="space-y-3">
                <input type="hidden" name="id" value={g.id} />
                <SubmitButton variant="accent" size="lg" className="w-full" pendingText="Starting checkout…">
                  {viewer ? `Buy the pass${offer ? ` · ${formatMoney(offer.amount, offer.currency)}` : ''}` : 'Sign in to buy the pass'}
                </SubmitButton>
                <p className="flex items-center justify-center gap-1.5 text-xs text-slate-500">
                  <Lock className="size-3" aria-hidden />
                  {demoPayments() ? 'Demo store: no card is needed and nothing is charged.' : 'You pay on Stripe’s secure page.'}
                </p>
              </form>
            )}
          </div>
        </CardBody>
      </Card>

      {packages.length > 0 && !canWatch && (
        <div className="card mt-4 flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-semibold text-slate-900">Watching more than one game?</p>
            <p className="text-sm text-slate-600">
              {packages[0].from ? <>Packages that cover every {league.shortName || league.name} game start at {formatMoney(packages[0].from.amount, packages[0].from.currency)}{cadenceShort(packages[0].from)}.</> : 'Packages cover every game.'}
            </p>
          </div>
          <Link href={packagesUrl(league.slug)} className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold text-brand hover:underline">
            See the packages <ArrowRight className="size-4" aria-hidden />
          </Link>
        </div>
      )}
      <p className="mt-6 text-center text-sm"><Link href={gameUrl} className="link">Back to the game</Link></p>
    </main>
  );
}
