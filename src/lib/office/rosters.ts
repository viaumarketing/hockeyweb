// Season rosters in the league office: adding players (existing or new), saving numbers, statuses,
// letters and rookies, removing and moving players, and importing a whole roster from a spreadsheet.
// Changes to the current season's rosters are also recorded as roster moves (the transactions
// page): added, ap, moved, released. A same-day mistake undone the same day leaves no move behind.
import { and, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { withActor } from '@/db/actor';
import { players, rookieSeasons, rosterEntries, rosterMoves, seasons, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { todayIn } from '@/lib/dates';
import { ROSTER_STATUS_LABEL } from '@/lib/hockey/format';
import { playerSearchName, teamName } from '@/lib/text';
import { actorFor, type Office } from './context';
import type { RowFields, SheetRow } from './roster-read';
import { readRosterRow } from './roster-read';

/** Statuses that mean "not on the team any more". */
export const OFF_ROSTER = ['released', 'traded'];
/** Statuses that count as "on another team" when someone tries to add the player. */
const AWAY_STATUSES = ['active', 'injured', 'suspended'];

export interface MoveFacts {
  leagueId: number;
  seasonId: number;
  teamId: number;
  playerId: number;
  status: string;
  otherTeamId?: number | null;
  date: string;
  userId: number;
}

/** A player joined a team's roster (current season only). */
export async function recordJoined(tx: Tx, m: MoveFacts): Promise<void> {
  if (OFF_ROSTER.includes(m.status)) return;
  await tx.insert(rosterMoves).values({
    leagueId: m.leagueId, seasonId: m.seasonId, teamId: m.teamId, playerId: m.playerId,
    kind: m.status === 'ap' ? 'ap' : m.otherTeamId ? 'moved' : 'added', otherTeamId: m.otherTeamId ?? null, date: m.date, createdBy: m.userId,
  });
}

/** A player left a team's roster: a release, unless they only joined today (then the join is undone). */
export async function recordLeft(tx: Tx, m: MoveFacts): Promise<void> {
  const [same] = await tx.select({ id: rosterMoves.id }).from(rosterMoves)
    .where(and(
      eq(rosterMoves.seasonId, m.seasonId), eq(rosterMoves.teamId, m.teamId), eq(rosterMoves.playerId, m.playerId),
      eq(rosterMoves.date, m.date), inArray(rosterMoves.kind, ['added', 'ap', 'moved']),
    )).limit(1);
  if (same) {
    await tx.delete(rosterMoves).where(eq(rosterMoves.id, same.id));
    return;
  }
  await tx.insert(rosterMoves).values({
    leagueId: m.leagueId, seasonId: m.seasonId, teamId: m.teamId, playerId: m.playerId, kind: 'released', date: m.date, createdBy: m.userId,
  });
}

/** A roster status changed: back on the team, or off it. */
export async function recordStatus(tx: Tx, m: MoveFacts, oldStatus: string): Promise<void> {
  const wasOff = OFF_ROSTER.includes(oldStatus);
  const isOff = OFF_ROSTER.includes(m.status);
  if (wasOff && !isOff) await recordJoined(tx, m);
  else if (!wasOff && m.status === 'released') await recordLeft(tx, m);
}

export interface RosterSeason {
  id: number;
  isCurrent: boolean;
}

/** The players among `playerIds` who are rookies in the season. */
export async function rookiesAmong(ex: Pick<Tx, 'select'>, seasonId: number, playerIds: number[]): Promise<Set<number>> {
  if (!playerIds.length) return new Set();
  const rows = await ex.select({ playerId: rookieSeasons.playerId }).from(rookieSeasons)
    .where(and(eq(rookieSeasons.seasonId, seasonId), inArray(rookieSeasons.playerId, playerIds)));
  return new Set(rows.map(r => r.playerId));
}

/** Mark players as rookies in a season, or not (player id → rookie). Returns how many changed. */
export async function setRookies(tx: Tx, leagueId: number, seasonId: number, want: Map<number, boolean>): Promise<number> {
  if (!want.size) return 0;
  const ids = [...want.keys()];
  const have = await rookiesAmong(tx, seasonId, ids);
  const add = ids.filter(id => want.get(id) && !have.has(id));
  const drop = ids.filter(id => !want.get(id) && have.has(id));
  if (add.length) await tx.insert(rookieSeasons).values(add.map(playerId => ({ leagueId, seasonId, playerId }))).onConflictDoNothing();
  if (drop.length) await tx.delete(rookieSeasons).where(and(eq(rookieSeasons.seasonId, seasonId), inArray(rookieSeasons.playerId, drop)));
  return add.length + drop.length;
}

/** What a roster entry gets when a player is added: rookie is for the season, not the entry. */
export interface EntryInput {
  number: string | null;
  status: string;
  letter: string | null;
  rookie?: boolean;
}

/** A season of this league, or null. */
export async function leagueSeason(leagueId: number, seasonId: number | null): Promise<(typeof seasons.$inferSelect) | null> {
  if (!seasonId) return null;
  const [s] = await db.select().from(seasons).where(and(eq(seasons.id, seasonId), eq(seasons.leagueId, leagueId))).limit(1);
  return s ?? null;
}

/** Team managers change the current season's rosters only. */
export function rosterLocked(o: Office, season: RosterSeason): string | null {
  if (o.isAdmin || season.isCurrent) return null;
  return 'Past seasons’ rosters are kept as they were. Ask the league office to change them.';
}

export interface RosterWarning {
  tone: 'warning' | 'danger';
  text: string;
}

/** Things to check on a roster: numbers worn twice, two captains, not enough goalies. */
export function rosterWarnings(rows: { number: string | null; status: string; letter: string | null; position: string; name: string }[]): RosterWarning[] {
  const on = rows.filter(r => !OFF_ROSTER.includes(r.status) && r.status !== 'inactive');
  const out: RosterWarning[] = [];
  const byNumber = new Map<string, string[]>();
  for (const r of on) {
    if (!r.number) continue;
    byNumber.set(r.number, [...(byNumber.get(r.number) || []), r.name]);
  }
  for (const [n, names] of byNumber) if (names.length > 1) out.push({ tone: 'danger', text: `#${n} is worn by ${names.join(' and ')}.` });
  const captains = on.filter(r => r.letter === 'C');
  if (captains.length > 1) out.push({ tone: 'warning', text: `${captains.length} players wear the C (${captains.map(c => c.name).join(', ')}).` });
  const alternates = on.filter(r => r.letter === 'A');
  if (alternates.length > 3) out.push({ tone: 'warning', text: `${alternates.length} players wear an A.` });
  const goalies = on.filter(r => r.position === 'G' && (r.status === 'active' || r.status === 'ap'));
  if (on.length && goalies.length < 2) out.push({ tone: 'warning', text: goalies.length ? 'Only one goalie is active.' : 'No goalie is active.' });
  const missing = on.filter(r => !r.number).length;
  if (missing) out.push({ tone: 'warning', text: `${missing} player${missing === 1 ? ' has' : 's have'} no number.` });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Adding, saving, removing, moving
// ---------------------------------------------------------------------------------------------

/** Where else a player is on a roster this season (not released, not traded). */
async function elsewhere(leagueId: number, seasonId: number, playerId: number, teamId: number) {
  const rows = await db.select({ teamId: rosterEntries.teamId, status: rosterEntries.status, city: teams.city, name: teams.name })
    .from(rosterEntries).innerJoin(teams, eq(teams.id, rosterEntries.teamId))
    .where(and(
      eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.seasonId, seasonId), eq(rosterEntries.playerId, playerId),
      ne(rosterEntries.teamId, teamId), inArray(rosterEntries.status, AWAY_STATUSES),
    ));
  return rows;
}

export interface AddResult {
  error?: string;
  field?: string;
  /** a player with the same name exists: confirm it's a different person */
  sameName?: string;
  ok?: string;
}

/** Put a player of this league on a team's roster for a season. */
export async function addExisting(o: Office, season: RosterSeason, teamId: number, playerId: number, input: EntryInput): Promise<AddResult> {
  const { rookie, ...entry } = input;
  const [p] = await db.select().from(players).where(and(eq(players.id, playerId), eq(players.leagueId, o.league.id))).limit(1);
  if (!p) return { error: 'That player isn’t in this league.' };
  const [cur] = await db.select().from(rosterEntries)
    .where(and(eq(rosterEntries.seasonId, season.id), eq(rosterEntries.teamId, teamId), eq(rosterEntries.playerId, playerId))).limit(1);
  if (cur && !OFF_ROSTER.includes(cur.status)) return { error: `${p.firstName} ${p.lastName} is already on this roster.` };
  if (entry.status !== 'ap') {
    const other = await elsewhere(o.league.id, season.id, playerId, teamId);
    if (other.length) {
      return {
        error: `${p.firstName} ${p.lastName} is on the ${teamName(other[0])} roster this season. Add them as an affiliate (AP)${o.isAdmin ? ', or move them from that roster' : ''}.`,
        field: 'status',
      };
    }
  }
  const date = todayIn(o.league.timezone);
  await withActor(await actorFor(o, `teams/${teamId}/roster`), async tx => {
    if (cur) {
      await tx.update(rosterEntries).set({ status: entry.status, number: entry.number, letter: entry.letter }).where(eq(rosterEntries.id, cur.id));
    } else {
      await tx.insert(rosterEntries).values({ leagueId: o.league.id, seasonId: season.id, teamId, playerId, ...entry });
    }
    if (rookie) await setRookies(tx, o.league.id, season.id, new Map([[playerId, true]]));
    if (season.isCurrent) await recordJoined(tx, { leagueId: o.league.id, seasonId: season.id, teamId, playerId, status: entry.status, date, userId: o.viewer.id });
  });
  invalidateLeague(o.league.id);
  return { ok: `${p.firstName} ${p.lastName} added to the roster.` };
}

export interface NewPlayer {
  firstName: string;
  lastName: string;
  position: string;
  shoots: string | null;
  birthdate: string | null;
  hometown: string | null;
}

/** Players of the league with this name (to catch adding someone twice). */
export async function sameNamePlayers(leagueId: number, firstName: string, lastName: string) {
  return db.select({ id: players.id, firstName: players.firstName, lastName: players.lastName, birthdate: players.birthdate })
    .from(players).where(and(eq(players.leagueId, leagueId), eq(players.searchName, playerSearchName(firstName, lastName)))).limit(5);
}

/** Create a player and put them on the roster. */
export async function addNew(o: Office, season: RosterSeason, teamId: number, p: NewPlayer, input: EntryInput, differentPerson: boolean): Promise<AddResult> {
  const { rookie, ...entry } = input;
  if (!differentPerson) {
    const same = await sameNamePlayers(o.league.id, p.firstName, p.lastName);
    if (same.length) {
      const s = same[0];
      return { sameName: `${s.firstName} ${s.lastName}${s.birthdate ? ` (born ${s.birthdate})` : ''} is already in the league. Add them from the search above, or tick “This is a different person”.` };
    }
  }
  const date = todayIn(o.league.timezone);
  await withActor(await actorFor(o, `teams/${teamId}/roster`), async tx => {
    const [row] = await tx.insert(players).values({ leagueId: o.league.id, ...p, searchName: playerSearchName(p.firstName, p.lastName) }).returning({ id: players.id });
    await tx.insert(rosterEntries).values({ leagueId: o.league.id, seasonId: season.id, teamId, playerId: row.id, ...entry });
    if (rookie) await setRookies(tx, o.league.id, season.id, new Map([[row.id, true]]));
    if (season.isCurrent) await recordJoined(tx, { leagueId: o.league.id, seasonId: season.id, teamId, playerId: row.id, status: entry.status, date, userId: o.viewer.id });
  });
  invalidateLeague(o.league.id);
  return { ok: `${p.firstName} ${p.lastName} added to the league and the roster.` };
}

export interface RosterRowInput {
  rosterId: number;
  number: string | null;
  status: string;
  letter: string | null;
  remove: boolean;
  /** a rookie this season (left out: unchanged) */
  rookie?: boolean;
}

/** Save the whole roster table at once. Rows must belong to this team and season. */
export async function saveRoster(o: Office, season: RosterSeason, teamId: number, rows: RosterRowInput[]): Promise<{ changed: number; removed: number }> {
  if (!rows.length) return { changed: 0, removed: 0 };
  const current = await db.select().from(rosterEntries)
    .where(and(eq(rosterEntries.leagueId, o.league.id), eq(rosterEntries.seasonId, season.id), eq(rosterEntries.teamId, teamId), inArray(rosterEntries.id, rows.map(r => r.rosterId))));
  const byId = new Map(current.map(r => [r.id, r]));
  const wasRookie = await rookiesAmong(db, season.id, current.map(r => r.playerId));
  const date = todayIn(o.league.timezone);
  let changed = 0;
  let removed = 0;
  await withActor(await actorFor(o, `teams/${teamId}/roster`), async tx => {
    const rookies = new Map<number, boolean>();
    for (const r of rows) {
      const cur = byId.get(r.rosterId);
      if (!cur) continue;
      const facts: MoveFacts = { leagueId: o.league.id, seasonId: season.id, teamId, playerId: cur.playerId, status: r.status, date, userId: o.viewer.id };
      if (r.remove) {
        await tx.delete(rosterEntries).where(eq(rosterEntries.id, cur.id));
        if (season.isCurrent && !OFF_ROSTER.includes(cur.status)) await recordLeft(tx, facts);
        removed++;
        continue;
      }
      const rookieChanged = r.rookie !== undefined && r.rookie !== wasRookie.has(cur.playerId);
      if (rookieChanged) rookies.set(cur.playerId, r.rookie!);
      const entryChanged = cur.number !== r.number || cur.status !== r.status || (cur.letter || null) !== r.letter;
      if (!entryChanged && !rookieChanged) continue;
      if (entryChanged) {
        await tx.update(rosterEntries).set({ number: r.number, status: r.status, letter: r.letter }).where(eq(rosterEntries.id, cur.id));
        if (season.isCurrent && cur.status !== r.status) await recordStatus(tx, facts, cur.status);
      }
      changed++;
    }
    await setRookies(tx, o.league.id, season.id, rookies);
  });
  if (changed || removed) invalidateLeague(o.league.id);
  return { changed, removed };
}

/** League office: move a player from one team's roster to another's this season. */
export async function movePlayer(o: Office, season: RosterSeason, rosterId: number, toTeamId: number): Promise<{ error?: string; ok?: string }> {
  const [cur] = await db.select().from(rosterEntries)
    .where(and(eq(rosterEntries.id, rosterId), eq(rosterEntries.leagueId, o.league.id), eq(rosterEntries.seasonId, season.id))).limit(1);
  if (!cur) return { error: 'That roster entry is gone. Reload the page.' };
  if (cur.teamId === toTeamId) return { error: 'Pick another team.' };
  const [to] = await db.select().from(teams).where(and(eq(teams.id, toTeamId), eq(teams.leagueId, o.league.id))).limit(1);
  if (!to) return { error: 'Pick a team of this league.' };
  const [p] = await db.select({ firstName: players.firstName, lastName: players.lastName }).from(players).where(eq(players.id, cur.playerId));
  const [there] = await db.select().from(rosterEntries)
    .where(and(eq(rosterEntries.seasonId, season.id), eq(rosterEntries.teamId, toTeamId), eq(rosterEntries.playerId, cur.playerId))).limit(1);
  const date = todayIn(o.league.timezone);
  await withActor(await actorFor(o, `teams/${cur.teamId}/roster`), async tx => {
    await tx.update(rosterEntries).set({ status: 'released', letter: null }).where(eq(rosterEntries.id, cur.id));
    if (there) await tx.update(rosterEntries).set({ status: 'active', number: there.number ?? cur.number }).where(eq(rosterEntries.id, there.id));
    else await tx.insert(rosterEntries).values({ leagueId: o.league.id, seasonId: season.id, teamId: toTeamId, playerId: cur.playerId, number: cur.number, status: 'active' });
    if (season.isCurrent) {
      await recordJoined(tx, { leagueId: o.league.id, seasonId: season.id, teamId: toTeamId, playerId: cur.playerId, status: 'active', otherTeamId: cur.teamId, date, userId: o.viewer.id });
    }
  });
  invalidateLeague(o.league.id);
  return { ok: `${p?.firstName} ${p?.lastName} moved to the ${teamName(to)}.` };
}

// ---------------------------------------------------------------------------------------------
// Importing a roster from a spreadsheet
// ---------------------------------------------------------------------------------------------

export interface ImportPlayer {
  id: number;
  firstName: string;
  lastName: string;
  birthdate: string | null;
  position: string;
  shoots: string | null;
  hometown: string | null;
  height: string | null;
  weight: number | null;
}

export interface ImportContext {
  /** the league's players */
  players: ImportPlayer[];
  /** players on this team's roster in any season */
  onTeamEver: Set<number>;
  /** this team's roster this season, by player */
  roster: Map<number, { rosterId: number; number: string | null; status: string; letter: string | null }>;
  /** players on another team's roster this season → that team's name */
  elsewhere: Map<number, string>;
  /** players who are rookies this season */
  rookies: Set<number>;
}

export type ImportKind = 'new' | 'add' | 'update' | 'same' | 'skip';

export interface ImportRow {
  line: number;
  kind: ImportKind;
  name: string;
  f: RowFields;
  playerId: number | null;
  rosterId: number | null;
  /** what an update changes */
  changes: string[];
  /** cells that couldn't be used, and why a row is skipped */
  notes: string[];
}

const PLAYER_FIELDS = ['position', 'shoots', 'birthdate', 'hometown', 'height', 'weight'] as const;

/** What the import preview shows (the action's state). */
export interface ImportPreviewData {
  preview: {
    line: number;
    kind: string;
    name: string;
    number: string | null;
    position: string | null;
    status: string | null;
    changes: string[];
    notes: string[];
  }[];
  ignored: string[];
  counts: Record<string, number>;
}

/** What importing these rows would do: pure, so the preview and the import agree. */
export function planRosterImport(rows: SheetRow[], ctx: ImportContext): ImportRow[] {
  const byName = new Map<string, ImportPlayer[]>();
  for (const p of ctx.players) {
    const k = playerSearchName(p.firstName, p.lastName);
    byName.set(k, [...(byName.get(k) || []), p]);
  }
  const seen = new Set<string>();
  const matched = new Set<number>();
  const out: ImportRow[] = [];
  for (const r of rows) {
    const { f, problems } = readRosterRow(r.raw);
    const name = `${f.firstName || ''} ${f.lastName || ''}`.trim();
    const row: ImportRow = { line: r.line, kind: 'skip', name: name || '(no name)', f, playerId: null, rosterId: null, changes: [], notes: [...problems] };
    out.push(row);
    if (!f.firstName || !f.lastName) {
      if (Object.keys(r.raw).length) row.notes.unshift('No first and last name.');
      else row.notes.unshift('Empty row.');
      continue;
    }
    const key = playerSearchName(f.firstName, f.lastName);
    const dupKey = `${key}|${f.birthdate || ''}`;
    if (seen.has(dupKey)) {
      row.notes.unshift('Listed twice in the file.');
      continue;
    }
    seen.add(dupKey);
    const same = byName.get(key) || [];
    const match = same.find(p => ctx.roster.has(p.id) && (!f.birthdate || !p.birthdate || p.birthdate === f.birthdate))
      || same.find(p => ctx.onTeamEver.has(p.id) && (!f.birthdate || !p.birthdate || p.birthdate === f.birthdate))
      || (f.birthdate ? same.find(p => p.birthdate === f.birthdate) : undefined);
    const status = f.status || 'active';
    if (!match) {
      row.kind = 'new';
      if (same.length) {
        const s = same[0];
        row.notes.push(`Another ${s.firstName} ${s.lastName}${s.birthdate ? ` (born ${s.birthdate})` : ''} is in the league: this row adds a new player. Add the birthdate to the file if it’s the same person.`);
      }
      continue;
    }
    // two rows for one player (one with a birthdate, one without) would fight over the roster
    if (matched.has(match.id)) {
      row.notes.unshift('Listed twice in the file.');
      continue;
    }
    matched.add(match.id);
    row.playerId = match.id;
    const entry = ctx.roster.get(match.id);
    const playerChanges: string[] = [];
    for (const k of PLAYER_FIELDS) {
      const v = f[k];
      if (v != null && v !== '' && String(v) !== String(match[k] ?? '')) playerChanges.push(`${k} ${match[k] ?? '–'} → ${v}`);
    }
    if (f.rookie !== undefined && f.rookie !== ctx.rookies.has(match.id)) playerChanges.push(f.rookie ? 'rookie' : 'not a rookie');
    if (entry && !OFF_ROSTER.includes(entry.status)) {
      row.rosterId = entry.rosterId;
      if (f.number !== undefined && f.number !== (entry.number || undefined)) row.changes.push(`#${entry.number || '–'} → #${f.number}`);
      if (f.status && f.status !== entry.status) row.changes.push(`${ROSTER_STATUS_LABEL[entry.status] || entry.status} → ${ROSTER_STATUS_LABEL[f.status]}`);
      if (f.letter && f.letter !== entry.letter) row.changes.push(`letter ${f.letter}`);
      row.changes.push(...playerChanges);
      row.kind = row.changes.length ? 'update' : 'same';
      continue;
    }
    const away = ctx.elsewhere.get(match.id);
    if (away && status !== 'ap') {
      row.notes.unshift(`On the ${away} roster this season. Give the row the status AP to add them as an affiliate.`);
      continue;
    }
    if (entry) row.rosterId = entry.rosterId;
    row.kind = 'add';
    row.changes.push(...playerChanges);
  }
  return out;
}

/** Everything planRosterImport needs to know about the league, for one team and season. */
export async function importContext(leagueId: number, seasonId: number, teamId: number): Promise<ImportContext> {
  const [all, ever, roster, away, rookies] = await Promise.all([
    db.select({
      id: players.id, firstName: players.firstName, lastName: players.lastName, birthdate: players.birthdate, position: players.position,
      shoots: players.shoots, hometown: players.hometown, height: players.height, weight: players.weight,
    }).from(players).where(eq(players.leagueId, leagueId)),
    db.selectDistinct({ playerId: rosterEntries.playerId }).from(rosterEntries).where(and(eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.teamId, teamId))),
    db.select({ rosterId: rosterEntries.id, playerId: rosterEntries.playerId, number: rosterEntries.number, status: rosterEntries.status, letter: rosterEntries.letter })
      .from(rosterEntries).where(and(eq(rosterEntries.seasonId, seasonId), eq(rosterEntries.teamId, teamId))),
    db.select({ playerId: rosterEntries.playerId, city: teams.city, name: teams.name })
      .from(rosterEntries).innerJoin(teams, eq(teams.id, rosterEntries.teamId))
      .where(and(eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.seasonId, seasonId), ne(rosterEntries.teamId, teamId), inArray(rosterEntries.status, AWAY_STATUSES))),
    db.select({ playerId: rookieSeasons.playerId }).from(rookieSeasons).where(and(eq(rookieSeasons.leagueId, leagueId), eq(rookieSeasons.seasonId, seasonId))),
  ]);
  return {
    players: all,
    onTeamEver: new Set(ever.map(e => e.playerId)),
    roster: new Map(roster.map(r => [r.playerId, r])),
    elsewhere: new Map(away.map(a => [a.playerId, teamName(a)])),
    rookies: new Set(rookies.map(r => r.playerId)),
  };
}

/** Do what the plan says, in one transaction. */
export async function applyRosterImport(o: Office, season: RosterSeason, teamId: number, plan: ImportRow[]): Promise<{ created: number; added: number; updated: number }> {
  const date = todayIn(o.league.timezone);
  let created = 0;
  let added = 0;
  let updated = 0;
  await withActor(await actorFor(o, `teams/${teamId}/roster import`), async tx => {
    // rookie cells, by player: set once every row has its player
    const rookies = new Map<number, boolean>();
    for (const r of plan) {
      const f = r.f;
      const playerSet: Partial<typeof players.$inferInsert> = {};
      for (const k of PLAYER_FIELDS) if (f[k] != null && f[k] !== '') (playerSet as Record<string, unknown>)[k] = f[k];
      const entry = { number: f.number ?? null, status: f.status || 'active', letter: f.letter ?? null };
      if (r.kind === 'new') {
        const [p] = await tx.insert(players).values({
          leagueId: o.league.id, firstName: f.firstName!, lastName: f.lastName!, searchName: playerSearchName(f.firstName!, f.lastName!),
          position: f.position || 'F', shoots: f.shoots ?? null, birthdate: f.birthdate ?? null, hometown: f.hometown ?? null, height: f.height ?? null, weight: f.weight ?? null,
        }).returning({ id: players.id });
        await tx.insert(rosterEntries).values({ leagueId: o.league.id, seasonId: season.id, teamId, playerId: p.id, ...entry });
        if (season.isCurrent) await recordJoined(tx, { leagueId: o.league.id, seasonId: season.id, teamId, playerId: p.id, status: entry.status, date, userId: o.viewer.id });
        if (f.rookie) rookies.set(p.id, true);
        created++;
      } else if (r.kind === 'add' && r.playerId) {
        if (Object.keys(playerSet).length) await tx.update(players).set(playerSet).where(and(eq(players.id, r.playerId), eq(players.leagueId, o.league.id)));
        if (r.rosterId) await tx.update(rosterEntries).set(entry).where(and(eq(rosterEntries.id, r.rosterId), eq(rosterEntries.teamId, teamId)));
        else await tx.insert(rosterEntries).values({ leagueId: o.league.id, seasonId: season.id, teamId, playerId: r.playerId, ...entry });
        if (season.isCurrent) await recordJoined(tx, { leagueId: o.league.id, seasonId: season.id, teamId, playerId: r.playerId, status: entry.status, date, userId: o.viewer.id });
        if (f.rookie !== undefined) rookies.set(r.playerId, f.rookie);
        added++;
      } else if (r.kind === 'update' && r.playerId && r.rosterId) {
        if (Object.keys(playerSet).length) await tx.update(players).set(playerSet).where(and(eq(players.id, r.playerId), eq(players.leagueId, o.league.id)));
        const set: Partial<typeof rosterEntries.$inferInsert> = {};
        if (f.number !== undefined) set.number = f.number;
        if (f.status) set.status = f.status;
        if (f.letter) set.letter = f.letter;
        if (Object.keys(set).length) {
          const [old] = await tx.select({ status: rosterEntries.status }).from(rosterEntries).where(eq(rosterEntries.id, r.rosterId));
          await tx.update(rosterEntries).set(set).where(and(eq(rosterEntries.id, r.rosterId), eq(rosterEntries.teamId, teamId)));
          if (season.isCurrent && old && f.status && f.status !== old.status) {
            await recordStatus(tx, { leagueId: o.league.id, seasonId: season.id, teamId, playerId: r.playerId, status: f.status, date, userId: o.viewer.id }, old.status);
          }
        }
        if (f.rookie !== undefined) rookies.set(r.playerId, f.rookie);
        updated++;
      }
    }
    await setRookies(tx, o.league.id, season.id, rookies);
  });
  if (created || added || updated) invalidateLeague(o.league.id);
  return { created, added, updated };
}

/** Players on the current roster of one of these teams (what a team manager may edit). */
export async function playerOnTeams(leagueId: number, playerId: number, teamIds: number[]): Promise<boolean> {
  if (!teamIds.length) return false;
  const [r] = await db.select({ id: rosterEntries.id }).from(rosterEntries)
    .innerJoin(seasons, eq(seasons.id, rosterEntries.seasonId))
    .where(and(
      eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.playerId, playerId), inArray(rosterEntries.teamId, teamIds),
      eq(seasons.isCurrent, true), notInArray(rosterEntries.status, OFF_ROSTER),
    )).limit(1);
  return !!r;
}

/** Has a player ever dressed or scored? (then they can't be deleted) */
export async function playerHasGames(playerId: number): Promise<boolean> {
  const r = await db.execute<{ played: boolean }>(sql`select exists (select 1 from game_lineups where player_id = ${playerId})
    or exists (select 1 from game_events where player_id = ${playerId} or assist1_id = ${playerId} or assist2_id = ${playerId}) as played`);
  return !!r.rows[0]?.played;
}
