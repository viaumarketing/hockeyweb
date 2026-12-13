// Home dates the schedule can't fill: on a day when more than half the league's active teams are at
// home, there aren't enough visitors to go round (each game takes a home team and a visitor).

/** Days when more than half the active teams have a home date, earliest first. */
export function crowdedDays(dates: { date: string; teamId: number }[], activeTeams: number): { date: string; teamIds: number[] }[] {
  const most = Math.floor(activeTeams / 2);
  const byDay = new Map<string, Set<number>>();
  for (const d of dates) byDay.set(d.date, (byDay.get(d.date) ?? new Set<number>()).add(d.teamId));
  return [...byDay]
    .filter(([, teams]) => teams.size > most)
    .map(([date, teams]) => ({ date, teamIds: [...teams].sort((a, b) => a - b) }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
