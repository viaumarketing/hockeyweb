'use server';
// Discipline: suspensions, the penalty review list and incident reports. League admins only.
import { and, eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { db, type Tx } from '@/db';
import { gameEvents, games, incidentReports, penaltyReviews, players, seasons, staff, suspensionMoves, suspensions, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { isIsoDay, todayIn } from '@/lib/dates';
import { withFlash, type FormState } from '@/lib/forms';
import { confirmedStart, tellManagers } from '@/lib/people/auto-suspensions';
import { adminOffice, audited, idOf, type Office } from '@/lib/people/context';
import { getSuspension } from '@/lib/people/discipline';
import { multiline, refuse } from '@/lib/people/forms';
import { fileIncidentReport, queueIncidentAlert, ReportError } from '@/lib/people/reports';
import { isKind, REPORT_DECISIONS } from '@/lib/people/suspensions';

const text = (fd: FormData, k: string, max: number) => String(fd.get(k) ?? '').trim().slice(0, max);
const num = (fd: FormData, k: string) => idOf(fd.get(k));

type Person = { personType: 'player' | 'staff' | 'other'; playerId: number | null; staffId: number | null; personName: string; personRole: string | null };

/** Who a form names: a player of the league, a staff member of the team, or someone typed in. */
async function readPerson(o: Office, fd: FormData, teamId: number | null, optional = false): Promise<Person | { error: string; field: string } | null> {
  const v = text(fd, 'person', 40);
  const [type, raw] = v.split(':');
  const pid = idOf(raw);
  if (type === 'player' && pid) {
    const [p] = await db.select({ id: players.id, first: players.firstName, last: players.lastName }).from(players)
      .where(and(eq(players.id, pid), eq(players.leagueId, o.league.id))).limit(1);
    if (!p) return { error: 'That player isn’t in this league.', field: 'person' };
    return { personType: 'player', playerId: p.id, staffId: null, personName: `${p.first} ${p.last}`.trim(), personRole: null };
  }
  if (type === 'staff' && pid) {
    const [m] = await db.select().from(staff).where(and(eq(staff.id, pid), eq(staff.leagueId, o.league.id))).limit(1);
    if (!m || (teamId && m.teamId !== teamId)) return { error: 'That staff member isn’t with this team.', field: 'person' };
    return { personType: 'staff', playerId: null, staffId: m.id, personName: m.name, personRole: m.role };
  }
  if (type === 'other') {
    const name = text(fd, 'personName', 80);
    if (!name) return { error: 'Type the name of the person.', field: 'personName' };
    return { personType: 'other', playerId: null, staffId: null, personName: name, personRole: text(fd, 'personRole', 60) || null };
  }
  if (optional && (v === 'none' || !v)) return null;
  return { error: 'Pick who it is about.', field: 'person' };
}

async function teamOf(o: Office, id: number | null) {
  if (!id) return null;
  const [t] = await db.select({ id: teams.id, city: teams.city, name: teams.name }).from(teams)
    .where(and(eq(teams.id, id), eq(teams.leagueId, o.league.id))).limit(1);
  return t ?? null;
}

async function gameOf(o: Office, id: number | null) {
  if (!id) return null;
  const [g] = await db.select().from(games).where(and(eq(games.id, id), eq(games.leagueId, o.league.id))).limit(1);
  return g ?? null;
}

/** A suspension as the form describes it, or the reason it can't be saved. */
async function readSuspension(o: Office, fd: FormData) {
  const team = await teamOf(o, num(fd, 'teamId'));
  if (!team) return refuse(fd, 'Pick the team.', 'teamId');
  const person = await readPerson(o, fd, team.id);
  if (!person) return refuse(fd, 'Pick who is suspended.', 'person');
  if ('error' in person) return refuse(fd, person.error, person.field);
  const infraction = text(fd, 'infraction', 200);
  if (!infraction) return refuse(fd, 'Say what it is for.', 'infraction');
  let gameId: number | null = null, eventId: number | null = null, incidentDate: string | null = null, seasonId: number | null = null;
  const game = await gameOf(o, num(fd, 'gameId'));
  if (num(fd, 'gameId') && !game) return refuse(fd, 'That game isn’t in this league.', 'gameId');
  if (game) {
    if (game.homeTeamId !== team.id && game.awayTeamId !== team.id) return refuse(fd, 'The incident game must be one this team played.', 'gameId');
    gameId = game.id;
    incidentDate = game.date;
    seasonId = game.seasonId;
    const ev = num(fd, 'eventId');
    if (ev) {
      const [e] = await db.select({ id: gameEvents.id }).from(gameEvents)
        .where(and(eq(gameEvents.id, ev), eq(gameEvents.gameId, game.id), eq(gameEvents.type, 'penalty'))).limit(1);
      eventId = e?.id ?? null;
    }
  }
  if (!seasonId) {
    const [cur] = await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.leagueId, o.league.id), eq(seasons.isCurrent, true))).limit(1);
    seasonId = cur?.id ?? null;
  }
  const startDate = text(fd, 'startDate', 10) || incidentDate || todayIn(o.league.timezone);
  if (!isIsoDay(startDate)) return refuse(fd, 'Pick the first day.', 'startDate');
  const kindRaw = text(fd, 'kind', 20);
  const kind = isKind(kindRaw) ? kindRaw : 'games';
  let nGames: number | null = null, servedAdjust = 0, endDate: string | null = null;
  if (kind === 'games') {
    nGames = Math.floor(Number(text(fd, 'games', 3)));
    if (!(nGames >= 1 && nGames <= 99)) return refuse(fd, 'Enter 1 to 99 games.', 'games');
    servedAdjust = Math.floor(Number(text(fd, 'servedAdjust', 3) || 0));
    if (!(servedAdjust >= 0 && servedAdjust <= nGames)) return refuse(fd, `Already served: 0 to ${nGames}.`, 'servedAdjust');
  } else if (kind === 'date') {
    endDate = text(fd, 'endDate', 10);
    if (!isIsoDay(endDate)) return refuse(fd, 'Pick the last day of the suspension.', 'endDate');
    if (endDate < startDate) return refuse(fd, 'The last day is before the first day.', 'endDate');
  }
  return {
    ok: true as const,
    team,
    row: {
      teamId: team.id, ...person, infraction, gameId, eventId, seasonId, startDate, kind, games: nGames, servedAdjust, endDate,
      public: fd.get('public') === 'on', notes: multiline(text(fd, 'notes', 2000)),
    },
  };
}

export async function createSuspension(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const r = await readSuspension(o, fd);
  if (!('row' in r)) return r;
  const reportId = num(fd, 'reportId');
  const id = await audited(o, 'discipline', async (tx: Tx) => {
    const [row] = await tx.insert(suspensions).values({ leagueId: o.league.id, ...r.row, status: 'active', createdBy: o.viewer.id }).returning({ id: suspensions.id });
    if (reportId) {
      await tx.update(incidentReports).set({ status: 'closed', decision: 'suspension', suspensionId: row.id, decidedBy: o.viewer.id, decidedAt: new Date() })
        .where(and(eq(incidentReports.id, reportId), eq(incidentReports.leagueId, o.league.id)));
    }
    return row.id;
  });
  invalidateLeague(o.league.id);
  const length = r.row.kind === 'games' ? `${r.row.games} game${r.row.games === 1 ? '' : 's'}` : r.row.kind === 'date' ? `until ${r.row.endDate}` : 'until the league lifts it';
  redirect(withFlash(`${o.base}/discipline/suspensions/${id}`, { ok: `${r.row.personName} is suspended (${length}). Game sheets and rosters show it now.` }));
}

export async function saveSuspension(slug: string, suspensionId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const s = await getSuspension(o.league.id, Number(suspensionId));
  if (!s) return refuse(fd, 'This suspension was deleted.');
  const r = await readSuspension(o, fd);
  if (!('row' in r)) return r;
  await audited(o, `discipline/suspensions/${s.id}`, async tx => {
    await tx.update(suspensions).set(r.row).where(and(eq(suspensions.id, s.id), eq(suspensions.leagueId, o.league.id)));
    // a different first team makes the trade moves meaningless
    if (r.row.teamId !== s.teamId) await tx.delete(suspensionMoves).where(eq(suspensionMoves.suspensionId, s.id));
  });
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: 'Saved. The games it covers are worked out again.' };
}

async function ownSuspension(slug: string, id: number) {
  const o = await adminOffice(slug);
  const s = await getSuspension(o.league.id, Number(id));
  if (!s) redirect(withFlash(`${o.base}/discipline`, { err: 'That suspension was deleted.' }));
  return { o, s, back: `${o.base}/discipline/suspensions/${s.id}` };
}

export async function endSuspension(slug: string, id: number, how: 'lifted' | 'rescinded', fd: FormData): Promise<void> {
  const { o, s, back } = await ownSuspension(slug, id);
  if (s.status === 'pending') redirect(withFlash(back, { err: 'This suspension waits for the office: confirm or dismiss it.' }));
  if (s.status !== 'active') redirect(withFlash(back, { err: `This suspension is already ${s.status}.` }));
  await audited(o, `discipline/suspensions/${s.id}`, tx => tx.update(suspensions)
    .set({ status: how, endedAt: new Date(), endNote: multiline(String(fd.get('endNote') ?? '').slice(0, 300)) })
    .where(and(eq(suspensions.id, s.id), eq(suspensions.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, {
    ok: how === 'lifted' ? `${s.personName} may play again: the suspension is lifted.` : 'Rescinded: it doesn’t count and no longer shows on the site.',
  }));
}

export async function reinstateSuspension(slug: string, id: number): Promise<void> {
  const { o, s, back } = await ownSuspension(slug, id);
  if (s.status === 'pending') redirect(withFlash(back, { err: 'This suspension waits for the office: confirm or dismiss it.' }));
  // an automatic suspension the office dismissed never started: putting it in effect confirms it
  const dismissed = s.ruleId != null && s.status === 'rescinded' && s.endNote === 'Dismissed';
  const startDate = dismissed ? await confirmedStart(o.league.id, o.league.timezone, s.servingTeamId, s.startDate) : s.startDate;
  await audited(o, `discipline/suspensions/${s.id}`, tx => tx.update(suspensions)
    .set({ status: 'active', endedAt: null, endNote: null, ...(dismissed ? { public: true, startDate } : {}) })
    .where(and(eq(suspensions.id, s.id), eq(suspensions.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  if (dismissed) {
    try {
      await tellManagers(o.league, s.id, [o.viewer.id]);
    } catch (err) {
      console.error(`[discipline] the managers' alert for suspension ${s.id} failed:`, (err as Error).message);
    }
  }
  redirect(withFlash(back, { ok: dismissed ? 'The suspension is in effect from the next game and shows on the site.' : 'The suspension is in effect again.' }));
}

// ---- Automatic suspensions waiting for the office (status pending) ----

const PENDING_BACK = { overview: '/discipline', list: '/discipline/suspensions', detail: '' } as const;
type PendingFrom = keyof typeof PENDING_BACK;

async function pendingSuspension(slug: string, id: number, from: PendingFrom) {
  const o = await adminOffice(slug);
  const sid = idOf(id);
  const s = sid ? await getSuspension(o.league.id, sid) : null;
  const where = from in PENDING_BACK ? from : 'detail';
  const back = where === 'detail' && s ? `${o.base}/discipline/suspensions/${s.id}` : `${o.base}${PENDING_BACK[where] || '/discipline/suspensions'}`;
  if (!s) redirect(withFlash(`${o.base}/discipline/suspensions`, { err: 'That suspension was deleted.' }));
  if (s.status !== 'pending') {
    redirect(withFlash(back, { err: `${s.personName}’s suspension isn’t waiting any more: someone confirmed or dismissed it already.` }));
  }
  return { o, s, back };
}

/** Confirm an automatic suspension: in effect and on the site. Games played while it waited don't count. */
export async function confirmSuspension(slug: string, id: number, from: PendingFrom): Promise<void> {
  const { o, s, back } = await pendingSuspension(slug, id, from);
  const startDate = await confirmedStart(o.league.id, o.league.timezone, s.servingTeamId, s.startDate);
  await audited(o, `discipline/suspensions/${s.id}`, tx => tx.update(suspensions)
    .set({ status: 'active', public: true, startDate })
    .where(and(eq(suspensions.id, s.id), eq(suspensions.leagueId, o.league.id), eq(suspensions.status, 'pending'))));
  invalidateLeague(o.league.id);
  // the team's managers: don't dress the player
  try {
    await tellManagers(o.league, s.id, [o.viewer.id]);
  } catch (err) {
    console.error(`[discipline] the managers' alert for suspension ${s.id} failed:`, (err as Error).message);
  }
  const length = s.kind === 'games' ? `${s.games} game${s.games === 1 ? '' : 's'}` : s.kind === 'date' ? s.lengthText.replace(/^Through/, 'through') : 'until the league lifts it';
  redirect(withFlash(back, { ok: `Confirmed: ${s.personName} is suspended (${length}) and it shows on the site.` }));
}

/** Dismiss an automatic suspension: it never counts (rescinded, noted "Dismissed"). */
export async function dismissSuspension(slug: string, id: number, from: PendingFrom): Promise<void> {
  const { o, s, back } = await pendingSuspension(slug, id, from);
  await audited(o, `discipline/suspensions/${s.id}`, tx => tx.update(suspensions)
    .set({ status: 'rescinded', endedAt: new Date(), endNote: 'Dismissed' })
    .where(and(eq(suspensions.id, s.id), eq(suspensions.leagueId, o.league.id), eq(suspensions.status, 'pending'))));
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `Dismissed: ${s.personName} isn’t suspended for it.` }));
}

export async function deleteSuspension(slug: string, id: number): Promise<void> {
  const { o, s } = await ownSuspension(slug, id);
  await audited(o, `discipline/suspensions/${s.id}`, async tx => {
    await tx.update(incidentReports).set({ suspensionId: null, status: 'open', decision: null })
      .where(and(eq(incidentReports.suspensionId, s.id), eq(incidentReports.leagueId, o.league.id)));
    await tx.delete(suspensions).where(and(eq(suspensions.id, s.id), eq(suspensions.leagueId, o.league.id)));
  });
  invalidateLeague(o.league.id);
  redirect(withFlash(`${o.base}/discipline`, { ok: `Deleted ${s.personName}’s suspension.` }));
}

/** A penalty on the review list that needs no suspension. */
export async function dismissPenalty(slug: string, eventId: number, fd: FormData): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/discipline`;
  const id = idOf(eventId);
  const [e] = id ? await db.select({ id: gameEvents.id }).from(gameEvents)
    .where(and(eq(gameEvents.id, id), eq(gameEvents.leagueId, o.league.id), eq(gameEvents.type, 'penalty'))).limit(1) : [];
  if (!e) redirect(withFlash(back, { err: 'That penalty was deleted from its game.' }));
  const note = multiline(String(fd.get('note') ?? '').slice(0, 300));
  await audited(o, 'discipline', tx => tx.insert(penaltyReviews).values({ eventId: e.id, decidedBy: o.viewer.id, note })
    .onConflictDoUpdate({ target: penaltyReviews.eventId, set: { decidedBy: o.viewer.id, note, decidedAt: new Date() } }));
  redirect(withFlash(back, { ok: 'Reviewed: no suspension. It is off the list.' }));
}

/** Put a reviewed penalty back on the list. */
export async function undoReview(slug: string, eventId: number): Promise<void> {
  const o = await adminOffice(slug);
  const id = idOf(eventId);
  if (id) {
    const [e] = await db.select({ id: gameEvents.id }).from(gameEvents).where(and(eq(gameEvents.id, id), eq(gameEvents.leagueId, o.league.id))).limit(1);
    if (e) await audited(o, 'discipline', tx => tx.delete(penaltyReviews).where(eq(penaltyReviews.eventId, e.id)));
  }
  redirect(withFlash(`${o.base}/discipline`, { ok: 'The penalty is back on the review list.' }));
}

// ---- Incident reports ----

export async function fileReport(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const game = await gameOf(o, num(fd, 'gameId'));
  if (!game) return refuse(fd, 'Pick the game.', 'gameId');
  const teamId = num(fd, 'teamId');
  if (teamId && teamId !== game.homeTeamId && teamId !== game.awayTeamId) return refuse(fd, 'Pick one of the two teams of the game.', 'teamId');
  const person = await readPerson(o, fd, teamId, true);
  if (person && 'error' in person) return refuse(fd, person.error, person.field);
  // the same checks as a report sent from the scoring console (lib/people/reports.ts)
  let id: number;
  try {
    id = await audited(o, 'discipline', tx => fileIncidentReport(tx, o.league.id, {
      gameId: game.id, kind: text(fd, 'kind', 60), body: multiline(text(fd, 'body', 10_000)) ?? '', reporter: text(fd, 'reporter', 120),
      teamId, playerId: person?.playerId ?? null, staffId: person?.staffId ?? null,
      personName: person?.personType === 'other' ? person.personName : null, eventId: num(fd, 'eventId'), createdBy: o.viewer.id,
    }));
  } catch (err) {
    if (err instanceof ReportError) return refuse(fd, err.message, err.field);
    throw err;
  }
  // the other admins hear about it
  await queueIncidentAlert(id, o.viewer.id);
  redirect(withFlash(`${o.base}/discipline/reports/${id}`, { ok: 'The report is filed. Decide on it here, or from the discipline page.' }));
}

async function ownReport(slug: string, id: number) {
  const o = await adminOffice(slug);
  const rid = idOf(id);
  const [r] = rid ? await db.select().from(incidentReports).where(and(eq(incidentReports.id, rid), eq(incidentReports.leagueId, o.league.id))).limit(1) : [];
  if (!r) redirect(withFlash(`${o.base}/discipline/reports`, { err: 'That report was deleted.' }));
  return { o, r, back: `${o.base}/discipline/reports/${r.id}` };
}

export async function closeReport(slug: string, id: number, fd: FormData): Promise<void> {
  const { o, r, back } = await ownReport(slug, id);
  const decision = String(fd.get('decision') ?? '');
  if (decision !== 'warning' && decision !== 'none') redirect(withFlash(back, { err: 'Pick a decision.' }));
  await audited(o, `discipline/reports/${r.id}`, tx => tx.update(incidentReports).set({
    status: 'closed', decision, decisionNote: multiline(String(fd.get('decisionNote') ?? '').slice(0, 1000)), decidedBy: o.viewer.id, decidedAt: new Date(),
  }).where(eq(incidentReports.id, r.id)));
  redirect(withFlash(back, { ok: `Closed: ${REPORT_DECISIONS[decision].toLowerCase()}.` }));
}

export async function reopenReport(slug: string, id: number): Promise<void> {
  const { o, r, back } = await ownReport(slug, id);
  await audited(o, `discipline/reports/${r.id}`, tx => tx.update(incidentReports)
    .set({ status: 'open', decision: null, decisionNote: null, decidedBy: null, decidedAt: null }).where(eq(incidentReports.id, r.id)));
  redirect(withFlash(back, { ok: 'The report is open again.' }));
}

export async function deleteReport(slug: string, id: number): Promise<void> {
  const { o, r } = await ownReport(slug, id);
  await audited(o, `discipline/reports/${r.id}`, tx => tx.delete(incidentReports).where(eq(incidentReports.id, r.id)));
  redirect(withFlash(`${o.base}/discipline/reports`, { ok: 'The report is deleted.' }));
}
