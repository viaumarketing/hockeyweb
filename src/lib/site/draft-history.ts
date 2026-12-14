// Where a player was drafted, and a team's picks in recent drafts, for the public player and team
// pages and their API answers. Only picks made in the league's public drafts that are under way
// (live or paused) or complete count. A pick names its player by the player's id, or through the
// prospect it took once that prospect has a player profile. Skipped picks don't show.
import 'server-only';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { draftPicks, draftProspects, drafts } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { leagueTeams, type TeamRow } from '@/lib/hockey/queries';
import { teamJson } from '@/lib/site/api';
import { ordinal, teamName } from '@/lib/text';

/** Draft statuses whose picks show on the site: a draft under way or complete. */
export const SHOWN_DRAFT_STATUSES = ['live', 'paused', 'complete'] as const;

export interface DraftedPick {
  draftId: number;
  /** the draft's name, e.g. "2026 Entry Draft" */
  draft: string;
  draftSlug: string;
  /** live | paused | complete */
  status: string;
  round: number;
  /** the pick's number within its round */
  pick: number;
  overall: number;
  /** the team that made the pick */
  teamId: number;
  /** the team the pick first belonged to (another team when it came in a trade) */
  originalTeamId: number;
  /** the player's profile, when there is one */
  playerId: number | null;
  /** the player's name as the pick recorded it */
  name: string;
  position: string | null;
}

/** "Drafted by Kingston Frontenacs, 2026 Entry Draft, round 2, 15th pick (35th overall)" */
export function draftedText(p: Pick<DraftedPick, 'draft' | 'round' | 'pick' | 'overall'>, team: string): string {
  return `Drafted by ${team}, ${p.draft}, round ${p.round}, ${ordinal(p.pick)} pick (${ordinal(p.overall)} overall)`;
}

/** The league's picks that show on the site, newest draft first and in draft order within a draft. */
export function shownPicks(leagueId: number): Promise<DraftedPick[]> {
  return cached(`drafted:${leagueId}`, [scopes.league(leagueId)], async () => {
    const rows = await db.select({
      draftId: drafts.id, draft: drafts.name, draftSlug: drafts.slug, status: drafts.status,
      round: draftPicks.round, pick: draftPicks.pick, overall: draftPicks.overall,
      teamId: draftPicks.teamId, originalTeamId: draftPicks.originalTeamId,
      playerId: sql<number | null>`coalesce(${draftPicks.playerId}, ${draftProspects.playerId})`,
      playerName: draftPicks.playerName, first: draftProspects.firstName, last: draftProspects.lastName,
      position: sql<string | null>`coalesce(${draftPicks.position}, ${draftProspects.position})`,
    })
      .from(draftPicks)
      .innerJoin(drafts, eq(drafts.id, draftPicks.draftId))
      .leftJoin(draftProspects, eq(draftProspects.id, draftPicks.prospectId))
      .where(and(
        eq(drafts.leagueId, leagueId), eq(drafts.public, true), inArray(drafts.status, [...SHOWN_DRAFT_STATUSES]),
        eq(draftPicks.skipped, false),
        sql`(${draftPicks.playerId} is not null or ${draftPicks.playerName} is not null or ${draftPicks.prospectId} is not null)`,
      ))
      .orderBy(desc(sql`coalesce(${drafts.draftAt}, ${drafts.createdAt})`), desc(drafts.id), asc(draftPicks.overall));
    return rows.map(r => ({
      draftId: r.draftId, draft: r.draft, draftSlug: r.draftSlug, status: r.status,
      round: r.round, pick: r.pick, overall: r.overall, teamId: r.teamId, originalTeamId: r.originalTeamId,
      playerId: r.playerId == null ? null : Number(r.playerId),
      name: r.playerName?.trim() || [r.first, r.last].filter(Boolean).join(' ').trim() || 'Unnamed player',
      position: r.position,
    }));
  });
}

export interface PlayerDraft extends DraftedPick {
  team: TeamRow | null;
  /** "Drafted by …" */
  text: string;
}

/** Where a player was drafted: usually one pick; more when they went back into a later draft (newest first). */
export async function playerDraft(leagueId: number, playerId: number): Promise<PlayerDraft[]> {
  const [picks, teams] = await Promise.all([shownPicks(leagueId), leagueTeams(leagueId)]);
  return picks.filter(p => p.playerId === playerId).map(p => {
    const team = teams.get(p.teamId) ?? null;
    return { ...p, team, text: draftedText(p, team ? teamName(team) : 'a team that has left the league') };
  });
}

export interface TeamDraft {
  draftId: number;
  draft: string;
  draftSlug: string;
  status: string;
  picks: (DraftedPick & { from: TeamRow | null })[];
}

/** A team's picks in its most recent drafts (the ones it picked in), newest draft first. */
export async function teamDraftPicks(leagueId: number, teamId: number, drafts = 3): Promise<TeamDraft[]> {
  const [picks, teams] = await Promise.all([shownPicks(leagueId), leagueTeams(leagueId)]);
  const out: TeamDraft[] = [];
  for (const p of picks) {
    if (p.teamId !== teamId) continue;
    let d = out.find(x => x.draftId === p.draftId);
    if (!d) {
      if (out.length >= drafts) continue;
      d = { draftId: p.draftId, draft: p.draft, draftSlug: p.draftSlug, status: p.status, picks: [] };
      out.push(d);
    }
    d.picks.push({ ...p, from: p.originalTeamId !== teamId ? teams.get(p.originalTeamId) ?? null : null });
  }
  return out;
}

const draftRef = (p: { draftId: number; draft: string; draftSlug: string; status: string }, site: string) => ({
  id: p.draftId, name: p.draft, slug: p.draftSlug, status: p.status, url: `${site}/draft/${p.draftSlug}`,
});

/** The player API's `drafted` list. */
export function playerDraftJson(rows: PlayerDraft[], site: string) {
  return rows.map(p => ({
    draft: draftRef(p, site),
    round: p.round, pick: p.pick, overall: p.overall,
    team: p.team ? teamJson(p.team) : null,
    text: p.text,
  }));
}

/** The team API's `draftPicks` list. */
export function teamDraftJson(rows: TeamDraft[], site: string) {
  return rows.map(d => ({
    draft: draftRef(d, site),
    picks: d.picks.map(p => ({
      round: p.round, pick: p.pick, overall: p.overall,
      player: { id: p.playerId, name: p.name, position: p.position, url: p.playerId ? `${site}/players/${p.playerId}` : null },
      // the pick came in a trade
      from: p.from ? teamJson(p.from) : null,
    })),
  }));
}
