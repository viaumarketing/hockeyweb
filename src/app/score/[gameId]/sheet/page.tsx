// The printable game sheet: the official report of one game, for the people who score it and the
// league's staff. The numbers come from the same game detail the public game centre shows.
import type { Metadata } from 'next';
import { forbidden, notFound } from 'next/navigation';
import { cache } from 'react';
import { GameSheet } from '@/components/scoring/GameSheet';
import { getViewer, requireViewer } from '@/lib/auth/viewer';
import { gameDetail } from '@/lib/hockey/queries';
import { getLeagueById } from '@/lib/leagues';
import { loadGameSheet } from '@/lib/scoring/server';

const gameIdOf = (s: string) => {
  const id = Number(s);
  return Number.isInteger(id) && id > 0 && id <= 2_147_483_646 ? id : null;
};

// once per request, for the title and the page
const load = cache(async (id: number) => loadGameSheet(id, await getViewer()));

export async function generateMetadata({ params }: PageProps<'/score/[gameId]/sheet'>): Promise<Metadata> {
  const id = gameIdOf((await params).gameId);
  const res = id ? await load(id) : null;
  if (!res || 'error' in res) return { title: 'Game sheet' };
  const { away, home, info } = res.state;
  // also the file name when the sheet is saved as a PDF
  return { title: `Game sheet ${away.abbr} at ${home.abbr} ${info.date}` };
}

export default async function GameSheetPage({ params }: PageProps<'/score/[gameId]/sheet'>) {
  const id = gameIdOf((await params).gameId);
  if (!id) notFound();
  await requireViewer(`/score/${id}/sheet`);
  const res = await load(id);
  if ('error' in res) {
    if (res.status === 404) notFound();
    forbidden();
  }
  const league = await getLeagueById(res.state.league.id);
  const detail = league ? await gameDetail(league, id) : null;
  if (!detail) notFound();
  return <GameSheet state={res.state} detail={detail} scorer={res.scorer} />;
}
