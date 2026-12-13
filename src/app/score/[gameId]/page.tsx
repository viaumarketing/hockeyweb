// The scoring console for one game (league office, scorekeepers, and a team's manager for their games).
import type { Metadata } from 'next';
import { forbidden, notFound, redirect } from 'next/navigation';
import { ScoreConsole } from '@/components/scoring/ScoreConsole';
import { requireViewer } from '@/lib/auth/viewer';
import { loadConsoleState, loadGameSheet } from '@/lib/scoring/server';

export const metadata: Metadata = { title: 'Scoring console' };

export default async function ScorePage({ params }: PageProps<'/score/[gameId]'>) {
  const { gameId } = await params;
  const id = Number(gameId);
  if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_646) notFound();
  const viewer = await requireViewer(`/score/${id}`);
  const res = await loadConsoleState(id, viewer);
  if ('error' in res) {
    if (res.status === 404) notFound();
    // an official game (or one this person only reads): the game sheet instead
    if ('state' in (await loadGameSheet(id, viewer))) redirect(`/score/${id}/sheet`);
    forbidden();
  }
  return <ScoreConsole initial={res.state} />;
}
