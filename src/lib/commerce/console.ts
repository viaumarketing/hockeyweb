// The platform console's data: leagues, people, sales, the email log and the system's health.
// Every write here runs inside withActor() so the change history records who made it.
import 'server-only';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import { withActor, type Actor } from '@/db/actor';
import type { Tx } from '@/db';
import { emailLog, games, leagueMembers, leagues, packages, payments, purchases, seasons, sessions, stripeEvents, teams, users } from '@/db/schema';
import { displayName, type Viewer } from '@/lib/auth/permissions';
import { invalidate, invalidateLeague, scopes } from '@/lib/cache';
import { platformName } from './settings';
import { env } from '@/lib/env';
import { createDefaultPenalties } from '@/lib/hockey/penalties';
import { enqueue, jobsRunning } from '@/lib/jobs';
import { slugProblem, slugTaken } from '@/lib/leagues';
import { bus } from '@/lib/live/bus';
import { liveClients } from '@/lib/live/clients';
import { compose, fromLine, leagueBrand, mailConfigured, sendMail } from '@/lib/mail';
import { checkStorage, storageKind } from '@/lib/storage';
import { normalizeEmail } from '@/lib/text';

export const PAGE_SIZE = 50;

/** Who is saving, for the change history. */
export function consoleActor(viewer: Viewer, via = 'console'): Actor {
  return { userId: viewer.id, name: displayName(viewer), role: `platform-${viewer.platformRole ?? 'admin'}`, via };
}

const n = (v: unknown) => Number(v) || 0;

// ---------------------------------------------------------------------------------------------
// Leagues

export interface ConsoleLeague {
  id: number;
  slug: string;
  name: string;
  shortName: string | null;
  abbreviation: string;
  level: string | null;
  region: string | null;
  status: string;
  listed: boolean;
  sortOrder: number;
  logoKey: string | null;
  primaryColor: string;
  secondaryColor: string;
  createdAt: Date;
  teams: number;
  admins: number;
  staff: number;
  /** money taken by the league's own sales in the last 30 days (its packages, game passes) */
  sales30: number;
  /** seconds of its games watched in the last 30 days */
  watched30: number;
}

export async function consoleLeagues(): Promise<ConsoleLeague[]> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    select l.id, l.slug, l.name, l.short_name, l.abbreviation, l.level, l.region, l.status, l.listed, l.sort_order, l.logo_key,
      l.primary_color, l.secondary_color, l.created_at,
      (select count(*) from teams t where t.league_id = l.id and t.active) as teams,
      (select count(*) from league_members m where m.league_id = l.id and m.role = 'admin') as admins,
      (select count(distinct m.user_id) from league_members m where m.league_id = l.id) as staff,
      (select coalesce(sum(case when kind = 'refund' then -amount else amount end), 0) from payments
        where league_id = l.id and occurred_at >= now() - interval '30 days') as sales30,
      (select coalesce(sum(seconds), 0) from video_views where league_id = l.id and started_at >= now() - interval '30 days') as watched30
    from leagues l order by l.sort_order, l.name`);
  return rows.rows.map(r => ({
    id: n(r.id), slug: String(r.slug), name: String(r.name), shortName: (r.short_name as string) ?? null, abbreviation: String(r.abbreviation),
    level: (r.level as string) ?? null, region: (r.region as string) ?? null, status: String(r.status), listed: !!r.listed, sortOrder: n(r.sort_order),
    logoKey: (r.logo_key as string) ?? null, primaryColor: String(r.primary_color), secondaryColor: String(r.secondary_color),
    createdAt: new Date(r.created_at as string), teams: n(r.teams), admins: n(r.admins), staff: n(r.staff),
    sales30: n(r.sales30), watched30: n(r.watched30),
  }));
}

export interface NewLeague {
  name: string;
  slug: string;
  shortName: string | null;
  abbreviation: string;
  level: string | null;
  region: string | null;
  country: string | null;
  timezone: string;
  seasonName: string;
  seasonStart: string | null;
  status: 'active' | 'hidden';
  listed: boolean;
  adminEmails: string[];
}

/** Why a league address can't be used, or null. */
export async function leagueSlugProblem(slug: string, exceptId?: number): Promise<string | null> {
  return slugProblem(slug) ?? ((await slugTaken(slug, exceptId)) ? 'Another league already has that address.' : null);
}

/** The league row with what every league starts with: the standard penalties and a current season. */
export async function insertLeague(tx: Tx, input: Omit<NewLeague, 'adminEmails'>): Promise<typeof leagues.$inferSelect> {
  const [{ next }] = (await tx.execute<{ next: number }>(sql`select coalesce(max(sort_order), -1) + 1 as next from leagues`)).rows;
  const [league] = await tx.insert(leagues).values({
    slug: input.slug, name: input.name, shortName: input.shortName, abbreviation: input.abbreviation, level: input.level,
    region: input.region, country: input.country, timezone: input.timezone, status: input.status, listed: input.listed,
    sortOrder: Number(next) || 0,
  }).returning();
  await createDefaultPenalties(tx, league.id);
  await tx.insert(seasons).values({ leagueId: league.id, name: input.seasonName, startDate: input.seasonStart, isCurrent: true });
  return league;
}

/**
 * A new league, ready for its office: the standard penalty list, a current season, and its
 * admins (accounts are made for addresses that don't have one yet, and each admin is emailed).
 */
export async function createLeague(input: NewLeague, viewer: Viewer): Promise<{ id: number; slug: string } | { error: string; field?: string }> {
  const slugWhy = await leagueSlugProblem(input.slug);
  if (slugWhy) return { error: slugWhy, field: 'slug' };
  const emails = [...new Set(input.adminEmails.map(normalizeEmail).filter(Boolean))];
  const made = await withActor(consoleActor(viewer), async tx => {
    const league = await insertLeague(tx, input);
    const admins: { email: string; isNew: boolean }[] = [];
    for (const email of emails) {
      let [u] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
      const isNew = !u;
      if (!u) [u] = await tx.insert(users).values({ email }).returning({ id: users.id });
      await tx.insert(leagueMembers).values({ leagueId: league.id, userId: u.id, role: 'admin', createdBy: viewer.id }).onConflictDoNothing();
      admins.push({ email, isNew });
    }
    return { league, admins };
  });
  invalidate(scopes.platform());
  for (const a of made.admins) await notifyLeagueAdmin(made.league.id, made.league.name, made.league.slug, a.email, a.isNew, viewer);
  return { id: made.league.id, slug: made.league.slug };
}

async function notifyLeagueAdmin(leagueId: number, name: string, slug: string, email: string, isNew: boolean, by: Viewer) {
  await sendMail({
    to: email,
    leagueId,
    kind: 'staff',
    subject: `You're an admin of the ${name}`,
    heading: `Welcome to the ${name} office`,
    lines: [
      `${displayName(by)} made you an admin of the ${name} on ${await platformName()}.`,
      'From the league office you run the schedule, teams, rosters, scoring, news, video and the league’s store.',
      isNew
        ? `Your account uses this email address (${email}). Set a password with "Forgot your password?" on the sign-in page, then open the office.`
        : 'Sign in with this email address to open the office.',
    ],
    button: { label: 'Open the league office', url: `${env.appUrl}/office/${slug}` },
    after: isNew ? [`Set your password: ${env.appUrl}/forgot`] : [],
  }).catch(err => console.error('[console] admin email:', (err as Error).message));
}

export interface LeagueMemberRow { id: number; userId: number; email: string; name: string | null; role: string; teamId: number | null; createdAt: Date }

export async function leagueMembersOf(leagueId: number): Promise<LeagueMemberRow[]> {
  return db.select({
    id: leagueMembers.id, userId: users.id, email: users.email, name: users.name, role: leagueMembers.role,
    teamId: leagueMembers.teamId, createdAt: leagueMembers.createdAt,
  }).from(leagueMembers).innerJoin(users, eq(users.id, leagueMembers.userId))
    .where(eq(leagueMembers.leagueId, leagueId)).orderBy(asc(leagueMembers.role), asc(users.email));
}

/** Add an admin to a league by email (making the account if needed). */
export async function addLeagueAdmin(leagueId: number, rawEmail: string, viewer: Viewer): Promise<{ ok: true; isNew: boolean } | { error: string }> {
  const email = normalizeEmail(rawEmail);
  const [league] = await db.select().from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  if (!league) return { error: 'That league was not found.' };
  const r = await withActor({ ...consoleActor(viewer), leagueId }, async tx => {
    let [u] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    const isNew = !u;
    if (!u) [u] = await tx.insert(users).values({ email }).returning({ id: users.id });
    const added = await tx.insert(leagueMembers).values({ leagueId, userId: u.id, role: 'admin', createdBy: viewer.id }).onConflictDoNothing().returning();
    return { isNew, added: added.length > 0 };
  });
  if (!r.added) return { error: `${email} is already an admin of this league.` };
  await notifyLeagueAdmin(league.id, league.name, league.slug, email, r.isNew, viewer);
  return { ok: true, isNew: r.isNew };
}

export async function removeLeagueMember(leagueId: number, memberId: number, viewer: Viewer): Promise<void> {
  await withActor({ ...consoleActor(viewer), leagueId }, tx =>
    tx.delete(leagueMembers).where(and(eq(leagueMembers.id, memberId), eq(leagueMembers.leagueId, leagueId))));
}

export async function updateLeagueListing(leagueId: number, v: { status: string; listed: boolean; sortOrder: number }, viewer: Viewer): Promise<void> {
  await withActor({ ...consoleActor(viewer), leagueId }, tx =>
    tx.update(leagues).set({ status: v.status, listed: v.listed, sortOrder: v.sortOrder, updatedAt: new Date() }).where(eq(leagues.id, leagueId)));
  invalidate(scopes.platform());
  invalidateLeague(leagueId);
}

// ---------------------------------------------------------------------------------------------
// People

export interface UserListRow {
  id: number;
  email: string;
  name: string | null;
  platformRole: string | null;
  createdAt: Date;
  lastLoginAt: Date | null;
  disabledAt: Date | null;
  verified: boolean;
  leagues: number;
  active: number;
}

export async function searchUsers(opts: { q?: string; filter?: string; page?: number }): Promise<{ rows: UserListRow[]; total: number }> {
  const conds: SQL[] = [];
  const q = (opts.q || '').trim();
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, m => `\\${m}`)}%`;
    conds.push(or(ilike(users.email, like), ilike(users.name, like))!);
  }
  if (opts.filter === 'admins') conds.push(isNotNull(users.platformRole));
  if (opts.filter === 'staff') conds.push(sql`exists (select 1 from league_members m where m.user_id = ${users.id})`);
  if (opts.filter === 'buyers') conds.push(sql`exists (select 1 from purchases p where p.user_id = ${users.id} and p.status in ('active', 'trialing', 'past_due', 'canceled') and (p.access_until is null or p.access_until > now()))`);
  if (opts.filter === 'disabled') conds.push(isNotNull(users.disabledAt));
  const where = conds.length ? and(...conds) : undefined;
  const page = Math.max(1, opts.page || 1);
  const [rows, [{ total }]] = await Promise.all([
    db.select({
      id: users.id, email: users.email, name: users.name, platformRole: users.platformRole, createdAt: users.createdAt,
      lastLoginAt: users.lastLoginAt, disabledAt: users.disabledAt, verifiedAt: users.emailVerifiedAt,
      leagues: sql<number>`(select count(distinct m.league_id) from league_members m where m.user_id = ${users.id})::int`,
      active: sql<number>`(select count(*) from purchases p where p.user_id = ${users.id} and p.status in ('active', 'trialing', 'past_due', 'canceled') and (p.access_until is null or p.access_until > now()))::int`,
    }).from(users).where(where).orderBy(desc(users.createdAt), desc(users.id)).limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE),
    db.select({ total: sql<number>`count(*)::int` }).from(users).where(where),
  ]);
  return { rows: rows.map(({ verifiedAt, ...r }) => ({ ...r, verified: !!verifiedAt })), total };
}

export async function userById(id: number) {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [u] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!u) return null;
  const [memberships, bought, sessionCount] = await Promise.all([
    db.select({ id: leagueMembers.id, role: leagueMembers.role, leagueId: leagues.id, league: leagues.name, slug: leagues.slug, teamId: leagueMembers.teamId })
      .from(leagueMembers).innerJoin(leagues, eq(leagues.id, leagueMembers.leagueId)).where(eq(leagueMembers.userId, id)).orderBy(asc(leagues.name)),
    db.select().from(purchases).where(eq(purchases.userId, id)).orderBy(desc(purchases.createdAt)),
    db.select({ c: sql<number>`count(*)::int` }).from(sessions).where(and(eq(sessions.userId, id), sql`${sessions.expiresAt} > now()`)),
  ]);
  return { user: u, memberships, purchases: bought, sessions: sessionCount[0]?.c ?? 0 };
}

/** Make someone a platform admin or owner, or take the role away. Only owners may (checked by the caller). */
export async function setPlatformRole(userId: number, role: 'owner' | 'admin' | null, viewer: Viewer): Promise<{ ok: true } | { error: string }> {
  if (userId === viewer.id && role !== 'owner') {
    return { error: "You can't change your own role: ask another owner." };
  }
  const result = await withActor(consoleActor(viewer), async tx => {
    if (role !== 'owner') {
      // the platform always keeps an owner
      const [{ owners }] = (await tx.execute<{ owners: number }>(sql`select count(*)::int as owners from users where platform_role = 'owner' and disabled_at is null and id <> ${userId}`)).rows;
      const [target] = await tx.select({ role: users.platformRole }).from(users).where(eq(users.id, userId)).limit(1);
      if (target?.role === 'owner' && Number(owners) < 1) return 'The platform needs at least one owner.';
    }
    await tx.update(users).set({ platformRole: role, updatedAt: new Date() }).where(eq(users.id, userId));
    return null;
  });
  return result ? { error: result } : { ok: true };
}

/** Turn an account off (signed out everywhere, can't sign in) or back on. */
export async function setDisabled(userId: number, disabled: boolean, viewer: Viewer): Promise<{ ok: true } | { error: string }> {
  if (userId === viewer.id) return { error: "You can't turn off your own account." };
  const [target] = await db.select({ role: users.platformRole }).from(users).where(eq(users.id, userId)).limit(1);
  if (!target) return { error: 'That account was not found.' };
  if (target.role && viewer.platformRole !== 'owner') return { error: 'Only an owner can turn off a platform admin.' };
  await withActor(consoleActor(viewer), async tx => {
    await tx.update(users).set({ disabledAt: disabled ? new Date() : null, updatedAt: new Date() }).where(eq(users.id, userId));
    if (disabled) await tx.delete(sessions).where(eq(sessions.userId, userId));
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Sales

export interface SalesFilter {
  q?: string;
  status?: string;
  kind?: string;
  packageId?: number;
  leagueId?: number;
  source?: string;
  /** YYYY-MM-DD, by when the purchase was made */
  from?: string;
  to?: string;
  page?: number;
}

export interface SaleRow {
  id: number;
  userId: number | null;
  email: string;
  label: string;
  kind: string;
  status: string;
  source: string;
  amount: number;
  currency: string;
  createdAt: Date;
  startsAt: Date;
  accessUntil: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  promoCode: string | null;
  packageName: string | null;
  leagueName: string | null;
  paid: number;
  refunded: number;
}

/** A sales filter from a page's query string (the list and its CSV share it). */
export function salesFilterFrom(sp: Record<string, string | string[] | undefined>): SalesFilter {
  const one = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string).trim().slice(0, 100) : '');
  const id = (k: string) => {
    const v = Number(one(k));
    return Number.isInteger(v) && v > 0 ? v : undefined;
  };
  const day = (k: string) => (/^\d{4}-\d{2}-\d{2}$/.test(one(k)) ? one(k) : undefined);
  return {
    q: one('q') || undefined, status: one('status') || undefined, kind: one('kind') || undefined, source: one('source') || undefined,
    packageId: id('packageId'), leagueId: id('leagueId'), from: day('from'), to: day('to'), page: Math.max(1, Number(one('page')) || 1),
  };
}

function salesWhere(f: SalesFilter, opts: { leagueScope?: 'money' | 'covers' }): SQL | undefined {
  const conds: SQL[] = [];
  if (f.status) conds.push(eq(purchases.status, f.status));
  else conds.push(sql`${purchases.status} <> 'pending'`);
  if (f.kind) conds.push(eq(purchases.kind, f.kind));
  if (f.source) conds.push(eq(purchases.source, f.source));
  if (f.packageId) conds.push(eq(purchases.packageId, f.packageId));
  if (f.leagueId) {
    conds.push(opts.leagueScope === 'covers'
      ? sql`(${purchases.leagueId} = ${f.leagueId} or ${purchases.packageId} in (
          select id from packages where owner_league_id = ${f.leagueId} or (owner_league_id is null and scope = 'all')
          union select package_id from package_leagues where league_id = ${f.leagueId}))`
      : sql`(${purchases.leagueId} = ${f.leagueId} or ${purchases.packageId} in (select id from packages where owner_league_id = ${f.leagueId}))`);
  }
  if (f.from && /^\d{4}-\d{2}-\d{2}$/.test(f.from)) conds.push(sql`${purchases.startsAt} >= ${f.from}::date`);
  if (f.to && /^\d{4}-\d{2}-\d{2}$/.test(f.to)) conds.push(sql`${purchases.startsAt} < ${f.to}::date + 1`);
  const q = (f.q || '').trim();
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, m => `\\${m}`)}%`;
    conds.push(or(ilike(purchases.email, like), ilike(purchases.label, like), ilike(purchases.promoCode, like))!);
  }
  return and(...conds);
}

/**
 * Purchases, newest first. leagueId: the ones whose money goes to that league, or that cover it
 * (scope 'covers'). `limit` reads past one page (the CSV).
 */
export async function salesList(f: SalesFilter, opts: { leagueScope?: 'money' | 'covers'; limit?: number } = {}): Promise<{ rows: SaleRow[]; total: number }> {
  const where = salesWhere(f, opts);
  const page = Math.max(1, f.page || 1);
  const size = opts.limit ?? PAGE_SIZE;
  const [rows, [{ total }]] = await Promise.all([
    db.select({
      id: purchases.id, userId: purchases.userId, email: purchases.email, label: purchases.label, kind: purchases.kind, status: purchases.status,
      source: purchases.source, amount: purchases.amount, currency: purchases.currency, createdAt: purchases.createdAt, startsAt: purchases.startsAt,
      accessUntil: purchases.accessUntil, currentPeriodEnd: purchases.currentPeriodEnd, cancelAtPeriodEnd: purchases.cancelAtPeriodEnd,
      promoCode: purchases.promoCode, packageName: packages.name, leagueName: leagues.name,
      paid: sql<number>`(select coalesce(sum(amount), 0) from payments where purchase_id = ${purchases.id} and kind = 'charge')::int`,
      refunded: sql<number>`(select coalesce(sum(amount), 0) from payments where purchase_id = ${purchases.id} and kind = 'refund')::int`,
    }).from(purchases)
      .leftJoin(packages, eq(packages.id, purchases.packageId))
      .leftJoin(leagues, eq(leagues.id, purchases.leagueId))
      .where(where).orderBy(desc(purchases.startsAt), desc(purchases.id)).limit(size).offset(opts.limit ? 0 : (page - 1) * size),
    db.select({ total: sql<number>`count(*)::int` }).from(purchases).where(where),
  ]);
  return { rows, total };
}

/** What the matching purchases brought in: charges and refunds, by currency. */
export async function salesTotals(f: SalesFilter, opts: { leagueScope?: 'money' | 'covers' } = {}): Promise<{ currency: string; paid: number; refunded: number }[]> {
  const where = salesWhere(f, opts);
  const rows = await db.select({
    currency: payments.currency,
    paid: sql<number>`coalesce(sum(case when ${payments.kind} = 'charge' then ${payments.amount} else 0 end), 0)::int`,
    refunded: sql<number>`coalesce(sum(case when ${payments.kind} = 'refund' then ${payments.amount} else 0 end), 0)::int`,
  }).from(payments).innerJoin(purchases, eq(purchases.id, payments.purchaseId)).where(where).groupBy(payments.currency);
  return rows.sort((a, b) => b.paid - a.paid);
}

/** One purchase with everything the console shows about it. */
export async function saleDetail(id: number) {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [row] = await db.select({
    p: purchases, packageName: packages.name, packageSlug: packages.slug, packageOwner: packages.ownerLeagueId,
    leagueName: leagues.name, leagueSlug: leagues.slug,
  }).from(purchases)
    .leftJoin(packages, eq(packages.id, purchases.packageId))
    .leftJoin(leagues, eq(leagues.id, purchases.leagueId))
    .where(eq(purchases.id, id)).limit(1);
  if (!row) return null;
  const p = row.p;
  const [pays, [creator], [buyer], [game]] = await Promise.all([
    db.select().from(payments).where(eq(payments.purchaseId, id)).orderBy(asc(payments.occurredAt), asc(payments.id)),
    p.createdBy ? db.select({ email: users.email, name: users.name }).from(users).where(eq(users.id, p.createdBy)).limit(1) : Promise.resolve([]),
    p.userId ? db.select({ id: users.id, email: users.email, name: users.name }).from(users).where(eq(users.id, p.userId)).limit(1) : Promise.resolve([]),
    p.gameId
      ? db.execute<{ date: string; away: string; home: string }>(sql`
          select g.date::text as date, a.abbr as away, h.abbr as home from ${games} g
          join ${teams} a on a.id = g.away_team_id join ${teams} h on h.id = g.home_team_id where g.id = ${p.gameId}`).then(r => r.rows)
      : Promise.resolve([]),
  ]);
  return { ...row, payments: pays, creator: creator ?? null, buyer: buyer ?? null, game: game ?? null };
}

/** A line in a purchase's note (who refunded or ended it, and why), kept in the change history. */
export async function noteOnSale(id: number, line: string, viewer: Viewer, opts: { replace?: boolean } = {}): Promise<void> {
  await withActor(consoleActor(viewer, `console: sales/${id}`), async tx => {
    const [cur] = await tx.select({ note: purchases.note }).from(purchases).where(eq(purchases.id, id)).limit(1);
    if (!cur) return;
    const keep = cur.note && !/^trial:\d+$/.test(cur.note) && !opts.replace ? `${cur.note}\n` : '';
    await tx.update(purchases).set({ note: `${keep}${line}`.slice(0, 2000) || null, updatedAt: new Date() }).where(eq(purchases.id, id));
  });
}

// ---------------------------------------------------------------------------------------------
// Email

export async function emailList(opts: { q?: string; status?: string; kind?: string; page?: number }) {
  const conds: SQL[] = [];
  if (opts.status) conds.push(eq(emailLog.status, opts.status));
  if (opts.kind) conds.push(eq(emailLog.kind, opts.kind));
  const q = (opts.q || '').trim();
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, m => `\\${m}`)}%`;
    conds.push(or(ilike(emailLog.toAddr, like), ilike(emailLog.subject, like))!);
  }
  const where = conds.length ? and(...conds) : undefined;
  const page = Math.max(1, opts.page || 1);
  const [rows, [{ total }], counts, kinds] = await Promise.all([
    db.select({
      id: emailLog.id, toAddr: emailLog.toAddr, subject: emailLog.subject, kind: emailLog.kind, status: emailLog.status,
      error: emailLog.error, createdAt: emailLog.createdAt, leagueName: leagues.name,
    }).from(emailLog).leftJoin(leagues, eq(leagues.id, emailLog.leagueId))
      .where(where).orderBy(desc(emailLog.createdAt), desc(emailLog.id)).limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE),
    db.select({ total: sql<number>`count(*)::int` }).from(emailLog).where(where),
    db.select({ status: emailLog.status, c: sql<number>`count(*)::int` }).from(emailLog).groupBy(emailLog.status),
    db.selectDistinct({ kind: emailLog.kind }).from(emailLog).where(isNotNull(emailLog.kind)).orderBy(asc(emailLog.kind)),
  ]);
  return { rows, total, counts: Object.fromEntries(counts.map(c => [c.status, c.c])) as Record<string, number>, kinds: kinds.map(k => k.kind!).filter(Boolean) };
}

export async function emailById(id: number) {
  if (!Number.isInteger(id) || id <= 0) return null;
  const [row] = await db.select().from(emailLog).where(eq(emailLog.id, id)).limit(1);
  return row ?? null;
}

/**
 * Send a logged message again, as a new message (the log keeps both). A sent message keeps
 * only its text, so the copy is rebuilt from it in the sender's style.
 */
export async function resendEmail(id: number): Promise<{ id: number } | { error: string }> {
  const m = await emailById(id);
  if (!m) return { error: 'That message was not found.' };
  const brand = await leagueBrand(m.leagueId);
  const text = m.bodyText || '';
  const html = m.bodyHtml || compose(brand, { heading: m.subject, lines: text.split(/\n{2,}/).map(s => s.trim()).filter(Boolean) }).html;
  const status = mailConfigured() ? 'queued' : 'outbox';
  const [row] = await db.insert(emailLog).values({
    leagueId: m.leagueId, toAddr: m.toAddr, subject: m.subject, kind: m.kind, status, bodyText: text, bodyHtml: html, userId: m.userId,
  }).returning({ id: emailLog.id });
  if (status === 'queued') {
    await enqueue('mail.send', { id: row.id, from: fromLine(brand.name), replyTo: null, unsubscribe: null });
  }
  return { id: row.id };
}

// ---------------------------------------------------------------------------------------------
// System

function nextVersion(): string {
  try {
    return (JSON.parse(readFileSync(join(process.cwd(), 'node_modules/next/package.json'), 'utf8')) as { version?: string }).version ?? '';
  } catch {
    return '';
  }
}

export interface QueueCount { name: string; queued: number; active: number; failed: number; completed: number }

export async function systemStatus() {
  const t0 = Date.now();
  const [dbInfo, storage, queues] = await Promise.all([
    db.execute<{ version: string; size: string; now: string; conns: string }>(sql`
      select version() as version, pg_size_pretty(pg_database_size(current_database())) as size, now()::text as now,
        (select count(*) from pg_stat_activity where datname = current_database()) as conns`)
      .then(r => ({ ok: true as const, ...r.rows[0], ms: Date.now() - t0 }))
      .catch(err => ({ ok: false as const, error: String((err as Error).message) })),
    checkStorage().catch(err => ({ ok: false, kind: storageKind(), message: String((err as Error).message) })),
    db.execute<{ name: string; state: string; c: string }>(sql`
      select name, state, count(*) as c from pgboss.job
      where state in ('created', 'retry', 'active', 'failed') or (state = 'completed' and completed_on > now() - interval '1 day')
      group by 1, 2 order by 1`)
      .then(r => {
        const map = new Map<string, QueueCount>();
        for (const x of r.rows) {
          const q = map.get(x.name) ?? { name: x.name, queued: 0, active: 0, failed: 0, completed: 0 };
          if (x.state === 'created' || x.state === 'retry') q.queued += n(x.c);
          if (x.state === 'active') q.active += n(x.c);
          if (x.state === 'failed') q.failed += n(x.c);
          if (x.state === 'completed') q.completed += n(x.c);
          map.set(x.name, q);
        }
        return { ok: true as const, list: [...map.values()] };
      })
      .catch(err => ({ ok: false as const, error: String((err as Error).message), list: [] as QueueCount[] })),
  ]);
  const jobs = jobsRunning();
  const next = process.env.__NEXT_VERSION || nextVersion();
  return {
    db: dbInfo,
    storage,
    bus: { connected: bus.connected },
    jobs: { ...jobs, queues },
    live: { clients: liveClients.n },
    mail: { configured: mailConfigured() },
    versions: { node: process.version, next, app: '2.0.0', env: env.isProd ? 'production' : process.env.NODE_ENV || 'development' },
    users: await db.select({ c: sql<number>`count(*)::int` }).from(users).then(r => r[0]?.c ?? 0),
    owners: await db.select({ email: users.email }).from(users).where(and(eq(users.platformRole, 'owner'), isNull(users.disabledAt))).then(r => r.map(x => x.email)),
    leagues: await db.select({ c: sql<number>`count(*)::int` }).from(leagues).where(inArray(leagues.status, ['active', 'hidden'])).then(r => r[0]?.c ?? 0),
  };
}

/** Stripe notices that failed or are still waiting, newest first (the system page). */
export async function stripeEventProblems(limit = 10) {
  return db.select().from(stripeEvents).where(isNull(stripeEvents.processedAt)).orderBy(desc(stripeEvents.receivedAt)).limit(limit);
}
