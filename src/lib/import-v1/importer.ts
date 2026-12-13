// Moving a V1 league (one SQLite database and its uploads folder) onto the platform as one league.
//
// Everything is written in one transaction: if anything fails, nothing is kept. A dry run does the
// whole import and then rolls it back, so it checks every row against the database's rules and
// reports exactly what a real run would write. V1 ids become new V2 ids (kept in maps while the
// import runs); people are merged by email into their platform account. The audit triggers stay
// quiet (no actor is set): V1's own change history is copied into the audit log instead.
import path from 'node:path';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { db, pool, type Tx } from '@/db';
import * as S from '@/db/schema';
import type { CameraIngest, LeagueSettings } from '@/db/schema/types';
import { addDays, zonedToUtc } from '@/lib/dates';
import { ROSTER_STATUSES } from '@/lib/hockey/format';
import { createDefaultPenalties } from '@/lib/hockey/penalties';
import { parseSubscription } from '@/lib/accounts/push';
import { slugProblem } from '@/lib/leagues';
import { cleanUrl, playerSearchName, slugify } from '@/lib/text';
import {
  alertPrefs, auditOp, bool, clockTime, color, convertPasswordHash, day, domainOf, email, int, leagueFromSettings, localTime,
  msTime, playoffFormat, purchaseStatus, social, TABLE_NAMES, text, utcTime, vapidFromV1,
} from './convert';
import { ImportReport } from './report';
import { V1Source, type V1Row } from './source';
import { Uploads } from './uploads';

export interface ImportOptions {
  /** V1's league.db */
  dbPath: string;
  /** V1's uploads folder (default: an "uploads" folder next to the database, when there is one) */
  uploadsDir?: string | null;
  /** the live V1 site, to copy uploads the folder doesn't have and V1's game graphics */
  v1Url?: string | null;
  /** copy images V1 linked from other websites */
  fetchRemote?: boolean;
  /** the league's address on the platform: /<slug> */
  slug: string;
  /** the league's name (default: V1's league name) */
  name?: string | null;
  /** do everything, then roll back: nothing is kept */
  dryRun?: boolean;
  /** replace the league at this slug (its rows are deleted first, in the same transaction) */
  replace?: boolean;
  /** this person becomes an admin of the league (an account is made if they don't have one) */
  ownerEmail?: string | null;
  /** import the league hidden (only its staff see it) and out of the directory */
  hidden?: boolean;
}

export interface ImportResult {
  leagueId: number;
  slug: string;
  dryRun: boolean;
  replaced: boolean;
  report: ImportReport;
  /** rows in V1's tables */
  source: Record<string, number>;
}

/** A problem with the request itself (slug taken, bad file): nothing was written. */
export class ImportError extends Error {}
class DryRunRollback extends Error {
  constructor() {
    super('dry run');
  }
}

type Ins<T extends PgTable> = T['$inferInsert'];
type IdMap = Map<number, number>;

/** V1 tables that are left behind on purpose, with the reason the report gives. */
const NOT_IMPORTED: Record<string, string> = {
  sessions: 'sign-in sessions (everyone signs in again on V2)',
  user_tokens: 'password-reset and email links (they point at the V1 site)',
  console_requests: 'the scoring console\'s duplicate-request guard',
  email_log: 'the email log',
  alerts_sent: 'the record of alerts already sent',
  secrets: 'V1\'s keys (V2 has its own; V1\'s push keys come over with the alert subscriptions when they can)',
};

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const GRACE_MS = 86_400_000;

export async function importV1(opts: ImportOptions, report = new ImportReport()): Promise<ImportResult> {
  const slug = String(opts.slug || '').trim().toLowerCase();
  const problem = slugProblem(slug);
  if (problem) throw new ImportError(`--slug ${slug || '(empty)'}: ${problem}`);
  if (opts.ownerEmail && !email(opts.ownerEmail)) throw new ImportError(`--owner-email ${opts.ownerEmail} is not an email address.`);
  const src = await V1Source.open(opts.dbPath).catch(err => {
    throw new ImportError((err as Error).message);
  });
  try {
    const source = src.counts();
    let result: ImportResult | null = null;
    try {
      await db.transaction(async tx => {
        const run = new Run(tx, src, { ...opts, slug }, report);
        result = await run.all();
        result.source = source;
        if (opts.dryRun) throw new DryRunRollback();
      });
    } catch (err) {
      if (!(err instanceof DryRunRollback)) throw err;
    }
    if (!result) throw new Error('The import did not finish.');
    const done = result as ImportResult;
    if (!opts.dryRun) {
      // every running instance drops what it cached about the platform's leagues and this one
      const scopes = ['platform', `league:${done.leagueId}`, `results:${done.leagueId}`];
      await pool.query('select pg_notify($1, $2)', ['hw_cache', JSON.stringify({ scopes })]).catch(() => {});
    }
    return done;
  } finally {
    src.close();
  }
}

class Run {
  private tx: Tx;
  private src: V1Source;
  private o: ImportOptions & { slug: string };
  private r: ImportReport;
  private tz = 'America/Toronto';
  private leagueId = 0;
  private replaced = false;
  private uploads!: Uploads;
  private now = new Date();
  private settings: Record<string, string | null> = {};
  private passPrices = { month: null as number | null, season: null as number | null, currency: 'cad', sold: false };
  private keptPackageLinks: number[] = [];

  // V1 id → V2 id
  private users: IdMap = new Map();
  private seasons: IdMap = new Map();
  private divisions: IdMap = new Map();
  private teams: IdMap = new Map();
  private players: IdMap = new Map();
  private staff: IdMap = new Map();
  private classes: IdMap = new Map();
  private officials: IdMap = new Map();
  private series: IdMap = new Map();
  private cameras: IdMap = new Map();
  private games: IdMap = new Map();
  private events: IdMap = new Map();
  private news: IdMap = new Map();
  private lists: IdMap = new Map();
  private entries: IdMap = new Map();
  private drafts: IdMap = new Map();
  private prospects: IdMap = new Map();
  private picks: IdMap = new Map();
  private trades: IdMap = new Map();
  private waivers: IdMap = new Map();
  private claims: IdMap = new Map();
  private suspensions: IdMap = new Map();
  private incidents: IdMap = new Map();
  private awardTypes: IdMap = new Map();
  private awards: IdMap = new Map();
  private roster: IdMap = new Map();
  private homeDates: IdMap = new Map();
  private sponsors: IdMap = new Map();
  private moves: IdMap = new Map();
  private videos: IdMap = new Map();

  // what later steps need to know
  private v1Teams = new Map<number, V1Row>();
  private v1Users = new Map<number, V1Row>();
  private userEmail = new Map<number, string>();
  private venueByName = new Map<string, number>();
  private teamVenue = new Map<number, number>(); // V2 team id → V2 venue id
  private gameSeason = new Map<number, number>(); // V1 game id → V1 season id
  private rosterNumber = new Map<string, string | null>(); // "season:team:player" (V1 ids) → number
  private currentSeasonV1: number | null = null;
  private seasonEnd = new Map<number, string | null>(); // V1 season id → end date

  constructor(tx: Tx, src: V1Source, o: ImportOptions & { slug: string }, r: ImportReport) {
    this.tx = tx;
    this.src = src;
    this.o = o;
    this.r = r;
  }

  // -------------------------------------------------------------------------------------------
  // helpers
  // -------------------------------------------------------------------------------------------

  /** Reserve n new ids from a table's identity sequence. */
  private async alloc(table: string, n: number): Promise<number[]> {
    if (n <= 0) return [];
    const res = await this.tx.execute(sql`select nextval(pg_get_serial_sequence(${`public.${table}`}, 'id'))::int as id from generate_series(1, ${n})`);
    return (res.rows as { id: number }[]).map(x => Number(x.id));
  }

  /** Insert rows in chunks (PostgreSQL takes at most 65,535 values per statement). */
  private async put<T extends PgTable>(table: T, rows: Ins<T>[], ignoreConflicts = false): Promise<number> {
    if (!rows.length) return 0;
    const cols = Math.max(1, ...rows.slice(0, 50).map(r => Object.keys(r as object).length));
    const size = Math.max(1, Math.floor(20_000 / cols));
    let n = 0;
    for (let i = 0; i < rows.length; i += size) {
      const chunk = rows.slice(i, i + size);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const q = (this.tx.insert(table) as any).values(chunk);
      const res = await (ignoreConflicts ? q.onConflictDoNothing() : q);
      n += ignoreConflicts ? Number((res as { rowCount?: number }).rowCount ?? 0) : chunk.length;
    }
    return n;
  }

  /** A V1 id through its map; null when V1 had none. Reported when V1 pointed at a row that isn't there. */
  private ref(map: IdMap, v1: unknown, what: string, where: string): number | null {
    const id = int(v1 as number);
    if (id == null) return null;
    const v2 = map.get(id);
    if (v2 == null) {
      this.r.warn(`dangling-${what}`, `References to a ${what} that isn't in the V1 database were cleared`, `${where} → ${what} ${id}`);
      return null;
    }
    return v2;
  }

  /** A required V1 reference: null means the row can't be imported (reported). */
  private need(map: IdMap, v1: unknown, what: string, where: string): number | null {
    const id = int(v1 as number);
    const v2 = id == null ? undefined : map.get(id);
    if (v2 == null) {
      this.r.warn(`orphan-${where.split(' ')[0]}`, `${where.split(' ')[0]} rows pointing at a missing ${what} were left out`, `${where} → ${what} ${id ?? 'none'}`);
      return null;
    }
    return v2;
  }

  private user(v1: unknown): number | null {
    const id = int(v1 as number);
    return id == null ? null : this.users.get(id) ?? null;
  }

  private rows(table: string): V1Row[] {
    return this.src.rows(table);
  }

  private async step(table: string, read: number, fn: () => Promise<number | { written: number; note?: string }>) {
    return this.r.step(table, read, fn);
  }

  // -------------------------------------------------------------------------------------------
  // the import, table by table
  // -------------------------------------------------------------------------------------------

  async all(): Promise<ImportResult> {
    this.r.log(`${this.o.dryRun ? 'Dry run: ' : ''}importing ${path.basename(this.o.dbPath)} as /${this.o.slug}`);
    await this.prepareSlug();
    await this.league();
    await this.importUsers();
    await this.venues();
    await this.importCameras();
    await this.importDivisions();
    await this.importSeasons();
    await this.importTeams();
    await this.seasonTeams();
    await this.importPlayers();
    await this.importRoster();
    await this.importStaff();
    await this.penalties();
    await this.importOfficials();
    await this.playoffs();
    await this.importGames();
    await this.importEvents();
    await this.gameDetails();
    await this.gameCrews();
    await this.importVideos();
    await this.importNews();
    await this.importSponsors();
    await this.importHomeDates();
    await this.rosterMoves();
    await this.playerLists();
    await this.importDrafts();
    await this.importTrades();
    await this.importWaivers();
    await this.discipline();
    await this.importAwards();
    await this.members();
    await this.follows();
    await this.pushSubscriptions();
    await this.passes();
    await this.domains();
    await this.history();
    await this.restorePackageLinks();
    this.leftBehind();
    return { leagueId: this.leagueId, slug: this.o.slug, dryRun: !!this.o.dryRun, replaced: this.replaced, report: this.r, source: {} };
  }

  /** The slug is free, or --replace clears the league that has it. */
  private async prepareSlug() {
    const [old] = await this.tx.select({ id: S.leagues.id, name: S.leagues.name }).from(S.leagues).where(eq(S.leagues.slug, this.o.slug)).for('update');
    if (!old) return;
    if (!this.o.replace) {
      throw new ImportError(`A league already has the address /${this.o.slug} (${old.name}). Choose another --slug, or pass --replace to delete that league and import again.`);
    }
    // purchases made on V2 would lose their league: refuse rather than orphan real sales
    const [{ n: sold }] = (await this.tx.execute(sql`
      select count(*)::int as n from purchases
      where (league_id = ${old.id} or package_id in (select id from packages where owner_league_id = ${old.id}))
        and coalesce(note, '') not like 'V1 pass %'`)).rows as { n: number }[];
    if (sold > 0) {
      throw new ImportError(`/${this.o.slug} has ${sold} purchase(s) made on V2. --replace would separate them from the league, so it stops here. Import under another --slug instead.`);
    }
    const links = await this.tx.select({ packageId: S.packageLeagues.packageId }).from(S.packageLeagues)
      .innerJoin(S.packages, eq(S.packages.id, S.packageLeagues.packageId))
      .where(and(eq(S.packageLeagues.leagueId, old.id), sql`${S.packages.ownerLeagueId} is distinct from ${old.id}`));
    this.keptPackageLinks = links.map(l => l.packageId);
    const t0 = performance.now();
    await this.tx.execute(sql`delete from payments where purchase_id in (select id from purchases where league_id = ${old.id} and note like 'V1 pass %')`);
    await this.tx.execute(sql`delete from purchases where league_id = ${old.id} and note like 'V1 pass %'`);
    await this.tx.execute(sql`delete from audit_log where league_id = ${old.id}`);
    // Games, draft picks, trades and playoff series point at teams without a cascade, and PostgreSQL
    // checks those links while the league's own cascade is still running: they go first.
    for (const t of ['games', 'drafts', 'trades', 'playoff_series']) {
      await this.tx.execute(sql`delete from ${sql.identifier(t)} where league_id = ${old.id}`);
    }
    await this.tx.delete(S.leagues).where(eq(S.leagues.id, old.id));
    this.leagueId = old.id; // the league keeps its id (and so its file folder and links by id)
    this.replaced = true;
    this.r.log(`  replaced /${this.o.slug}: its old rows were deleted (${Math.round(performance.now() - t0)} ms)`);
  }

  private async league() {
    this.settings = this.src.settings();
    const L = leagueFromSettings(this.settings, this.o.name);
    L.warnings.forEach((w, i) => this.r.warn(`settings-${i}`, w));
    this.tz = L.timezone;
    this.passPrices = L.passes;
    if (!this.leagueId) [this.leagueId] = await this.alloc('leagues', 1);
    this.uploads = new Uploads({
      dir: this.o.uploadsDir ?? null, v1Url: this.o.v1Url ?? null, fetchRemote: !!this.o.fetchRemote, dryRun: !!this.o.dryRun,
      leagueId: this.leagueId, report: this.r,
    });
    const settings: LeagueSettings = {
      ...L.settings,
      importedFromV1: { at: this.now.toISOString(), file: path.basename(this.o.dbPath) },
    };
    await this.step('leagues', 1, async () => {
      const logoKey = await this.uploads.image(this.settings.logo_url, 'logos', 'league logo');
      await this.put(S.leagues, [{
        id: this.leagueId, slug: this.o.slug, name: L.name, shortName: L.shortName, abbreviation: L.abbreviation,
        timezone: L.timezone, status: this.o.hidden ? 'hidden' : 'active', listed: !this.o.hidden, logoKey,
        primaryColor: L.primaryColor, secondaryColor: L.secondaryColor, tagline: L.tagline, about: L.about,
        websiteUrl: cleanUrl(this.settings.site_url), contactEmail: L.contactEmail,
        contactPhone: L.contactPhone, mailingAddress: L.mailingAddress, social: L.social, settings,
      }]);
      return { written: 1, note: `${L.name} (${L.timezone})` };
    });
  }

  /** V1 accounts: merged by email into the platform's accounts. */
  private async importUsers() {
    const rows = this.rows('users');
    for (const u of rows) this.v1Users.set(Number(u.id), u);
    await this.step('users', rows.length, async () => {
      const byEmail = new Map<string, V1Row[]>();
      for (const u of rows) {
        const e = email(u.email);
        if (!e) {
          this.r.warn('user-bad-email', 'Accounts without a valid email address were left out', `user ${u.id}: ${u.email ?? '(none)'}`);
          continue;
        }
        const list = byEmail.get(e) ?? [];
        list.push(u);
        byEmail.set(e, list);
      }
      const emails = [...byEmail.keys()];
      const existing = emails.length
        ? await this.tx.select().from(S.users).where(inArray(sql`lower(${S.users.email})`, emails))
        : [];
      const found = new Map(existing.map(u => [u.email.toLowerCase(), u]));
      const fresh: Ins<typeof S.users>[] = [];
      const freshEmails = emails.filter(e => !found.has(e));
      const ids = await this.alloc('users', freshEmails.length);
      let merged = 0;
      let i = 0;
      for (const [e, list] of byEmail) {
        // one V1 account per email (a duplicate keeps the first, its roles are kept too)
        const u = list[0];
        if (list.length > 1) this.r.warn('user-duplicate', 'V1 accounts sharing one email address were merged into one account', e);
        const hash = convertPasswordHash(u.password_hash);
        const created = utcTime(u.created_at) ?? this.now;
        const totpOn = bool(u.totp_on) && !!text(u.totp_secret);
        const prefs = alertPrefs(u.alerts);
        const lastLogin = msTime(u.last_login_at);
        const have = found.get(e);
        let v2: number;
        if (have) {
          v2 = have.id;
          merged++;
          const set: Partial<Ins<typeof S.users>> = {};
          if (!have.name && text(u.name)) set.name = text(u.name);
          if (!have.passwordHash && hash) set.passwordHash = hash;
          if (!have.emailVerifiedAt && bool(u.email_verified)) set.emailVerifiedAt = created;
          if (!have.alertPrefs && prefs) set.alertPrefs = prefs;
          if (!have.totpSecret && totpOn) {
            set.totpSecret = text(u.totp_secret);
            set.totpEnabledAt = msTime(u.totp_at) ?? created;
            set.totpLastStep = int(u.totp_step);
          }
          if (lastLogin && (!have.lastLoginAt || have.lastLoginAt < lastLogin)) set.lastLoginAt = lastLogin;
          if (Object.keys(set).length) await this.tx.update(S.users).set(set).where(eq(S.users.id, have.id));
          if (!have.passwordHash && !hash) this.r.warn('user-reset', 'Accounts that need to set a password (their V1 password could not be carried over): they use "Forgot your password?"', e);
        } else {
          v2 = ids[i++];
          if (!hash) this.r.warn('user-reset', 'Accounts that need to set a password (their V1 password could not be carried over): they use "Forgot your password?"', e);
          fresh.push({
            id: v2, email: e, name: text(u.name), passwordHash: hash, emailVerifiedAt: bool(u.email_verified) ? created : null,
            alertPrefs: prefs, createdAt: created, updatedAt: created, lastLoginAt: lastLogin,
            totpSecret: totpOn ? text(u.totp_secret) : null, totpEnabledAt: totpOn ? (msTime(u.totp_at) ?? created) : null,
            totpLastStep: totpOn ? int(u.totp_step) : null,
          });
        }
        if (totpOn && text(u.totp_backup)) this.r.warn('user-backup-codes', 'Two-step backup codes were not carried over: people with two-step sign-in make new ones in their account', e);
        for (const x of list) {
          this.users.set(Number(x.id), v2);
          this.userEmail.set(Number(x.id), e);
        }
      }
      await this.put(S.users, fresh);
      return { written: fresh.length + merged, note: merged ? `${merged} merged with existing accounts` : undefined };
    });
  }

  /** V1 kept each team's arena as text; V2 has venues. */
  private async venues() {
    const teams = this.rows('teams');
    for (const t of teams) this.v1Teams.set(Number(t.id), t);
    const rows: Ins<typeof S.venues>[] = [];
    const want = teams.filter(t => text(t.arena));
    const ids = await this.alloc('venues', want.length);
    for (const t of want) {
      const name = text(t.arena)!;
      if (this.venueByName.has(norm(name))) continue;
      const id = ids[rows.length];
      this.venueByName.set(norm(name), id);
      rows.push({ id, leagueId: this.leagueId, name, address: text(t.arena_address), city: text(t.city) });
    }
    await this.step('venues', want.length, () => this.put(S.venues, rows));
  }

  private async importCameras() {
    const rows = this.rows('cameras');
    await this.step('cameras', rows.length, async () => {
      const ids = await this.alloc('cameras', rows.length);
      const taken = new Set(
        (await this.tx.select({ provider: S.cameras.provider, inputId: S.cameras.inputId }).from(S.cameras)
          .where(sql`${S.cameras.inputId} is not null`)).map(c => `${c.provider}|${c.inputId}`),
      );
      const out: Ins<typeof S.cameras>[] = [];
      rows.forEach((c, i) => {
        const id = ids[i];
        this.cameras.set(Number(c.id), id);
        const team = [...this.v1Teams.values()].find(t => int(t.camera_id) === Number(c.id));
        const venueId = (team && text(team.arena) ? this.venueByName.get(norm(text(team.arena)!)) : undefined)
          ?? this.venueByName.get(norm(String(c.name ?? ''))) ?? null;
        const provider = text(c.provider) ?? 'none';
        let inputId = text(c.input_id);
        if (inputId && taken.has(`${provider}|${inputId}`)) {
          if (provider === 'demo') inputId = `${this.o.slug}-${inputId}`;
          else {
            this.r.warn('camera-input-taken', 'Cameras whose video input another league already uses were imported without it (connect them again)', `${c.name}: ${inputId}`);
            inputId = null;
          }
        }
        if (inputId) taken.add(`${provider}|${inputId}`);
        out.push({
          id, leagueId: this.leagueId, venueId, name: text(c.name) ?? `Camera ${c.id}`, provider, inputId,
          oldInputs: text(c.old_inputs) ? String(c.old_inputs).split(/[\s,]+/).filter(Boolean) : null,
          ingest: ingestOf(c.ingest), state: text(c.state) === 'on' ? 'on' : 'off', stateAt: msTime(c.state_at), checkedAt: msTime(c.checked_at),
          error: text(c.error), createdAt: msTime(c.created_at) ?? this.now,
        });
      });
      return this.put(S.cameras, out);
    });
  }

  private async importDivisions() {
    const rows = this.rows('divisions');
    await this.step('divisions', rows.length, async () => {
      const ids = await this.alloc('divisions', rows.length);
      return this.put(S.divisions, rows.map((d, i) => {
        this.divisions.set(Number(d.id), ids[i]);
        return { id: ids[i], leagueId: this.leagueId, name: text(d.name) ?? `Division ${d.id}`, conference: text(d.conference), sortOrder: int(d.sort_order) ?? 0 };
      }));
    });
  }

  private async importSeasons() {
    const rows = this.rows('seasons');
    // V1's current season: the newest one marked current, else the newest
    const flagged = rows.filter(s => bool(s.is_current)).map(s => Number(s.id));
    this.currentSeasonV1 = flagged.length ? Math.max(...flagged) : rows.length ? Math.max(...rows.map(s => Number(s.id))) : null;
    if (flagged.length > 1) this.r.warn('season-current', 'V1 had more than one current season: the newest stays current', flagged.join(', '));
    const formats = new Map<number, unknown>();
    for (const p of this.rows('playoffs')) if (p.season_id != null) formats.set(Number(p.season_id), p.format);
    await this.step('seasons', rows.length, async () => {
      const ids = await this.alloc('seasons', rows.length);
      return this.put(S.seasons, rows.map((s, i) => {
        const v1 = Number(s.id);
        this.seasons.set(v1, ids[i]);
        this.seasonEnd.set(v1, day(s.end_date));
        let raw = formats.get(v1);
        if (raw == null && v1 === this.currentSeasonV1 && text(this.settings.playoff_format)) raw = this.settings.playoff_format;
        const fmt = raw != null ? playoffFormat(raw as string) : null;
        if (raw != null && !fmt) this.r.warn('playoff-format', 'Playoff formats that could not be read were left out (set them again in the office)', `season ${s.name}`);
        return {
          id: ids[i], leagueId: this.leagueId, name: text(s.name) ?? `Season ${v1}`, startDate: day(s.start_date), endDate: day(s.end_date),
          isCurrent: v1 === this.currentSeasonV1, gamesPerTeam: int(s.games_per_team), playoffFormat: fmt,
          createdAt: utcTime(s.created_at) ?? this.now,
        };
      }));
    });
  }

  private async importTeams() {
    const rows = [...this.v1Teams.values()];
    await this.step('teams', rows.length, async () => {
      const ids = await this.alloc('teams', rows.length);
      const slugs = new Set<string>();
      const out: Ins<typeof S.teams>[] = [];
      for (const [i, t] of rows.entries()) {
        const id = ids[i];
        this.teams.set(Number(t.id), id);
        let slug = slugify(text(t.slug) ?? `${t.city} ${t.name}`, 60);
        for (let n = 2; slugs.has(slug); n++) slug = `${slugify(text(t.slug) ?? `${t.city} ${t.name}`, 56)}-${n}`;
        slugs.add(slug);
        if (slug !== text(t.slug)) this.r.warn('team-slug', 'Team addresses that V2 could not use as they were got a new one', `${t.slug} → ${slug}`);
        const venueId = text(t.arena) ? this.venueByName.get(norm(text(t.arena)!)) ?? null : null;
        if (venueId) this.teamVenue.set(id, venueId);
        out.push({
          id, leagueId: this.leagueId, slug, city: text(t.city) ?? '', name: text(t.name) ?? `Team ${t.id}`,
          abbr: (text(t.abbr) ?? slug.slice(0, 3)).toUpperCase().slice(0, 6),
          primaryColor: color(t.primary_color, '#0b2346'), secondaryColor: color(t.secondary_color, '#f2c14e'),
          logoKey: await this.uploads.image(t.logo_url as string, 'logos', `team ${t.slug}`), homeVenueId: venueId,
          website: cleanUrl(text(t.website)), email: text(t.email), phone: text(t.phone), social: social(t),
          ticketsUrl: cleanUrl(text(t.tickets_url)), ticketsInfo: text(t.tickets_info), about: text(t.about), founded: text(t.founded),
          streamUrl: cleanUrl(text(t.stream_url)), active: bool(t.active, true), createdAt: utcTime(t.created_at) ?? this.now,
        });
      }
      return this.put(S.teams, out);
    });
  }

  /** V1 put each team in one division for good; V2 aligns teams per season. */
  private async seasonTeams() {
    const inSeason = new Map<number, Set<number>>();
    const add = (s: unknown, t: unknown) => {
      const sid = int(s as number), tid = int(t as number);
      if (sid == null || tid == null) return;
      if (!inSeason.has(sid)) inSeason.set(sid, new Set());
      inSeason.get(sid)!.add(tid);
    };
    for (const g of this.rows('games')) {
      add(g.season_id, g.home_team_id);
      add(g.season_id, g.away_team_id);
      this.gameSeason.set(Number(g.id), Number(g.season_id));
    }
    for (const r of this.rows('roster')) add(r.season_id, r.team_id);
    if (this.currentSeasonV1 != null) for (const t of this.v1Teams.values()) if (bool(t.active, true)) add(this.currentSeasonV1, t.id);
    const out: Ins<typeof S.seasonTeams>[] = [];
    for (const [sid, teams] of inSeason) {
      const seasonId = this.seasons.get(sid);
      if (seasonId == null) continue;
      for (const tid of teams) {
        const teamId = this.teams.get(tid);
        if (teamId == null) continue;
        const t = this.v1Teams.get(tid);
        out.push({ seasonId, teamId, leagueId: this.leagueId, divisionId: t ? this.ref(this.divisions, t.division_id, 'division', `team ${t.slug}`) : null });
      }
    }
    await this.step('season_teams', out.length, () => this.put(S.seasonTeams, out));
  }

  private async importPlayers() {
    const rows = this.rows('players');
    const POS = new Set(['C', 'LW', 'RW', 'F', 'D', 'G']);
    await this.step('players', rows.length, async () => {
      const ids = await this.alloc('players', rows.length);
      const out: Ins<typeof S.players>[] = [];
      for (const [i, p] of rows.entries()) {
        this.players.set(Number(p.id), ids[i]);
        const first = text(p.first_name) ?? '';
        const last = text(p.last_name) ?? '';
        let position = (text(p.position) ?? 'F').toUpperCase();
        if (!POS.has(position)) {
          this.r.warn('player-position', 'Player positions V2 doesn\'t know were set to F', `${first} ${last}: ${p.position}`);
          position = 'F';
        }
        const shoots = (text(p.shoots) ?? '').toUpperCase().charAt(0);
        if (text(p.birthdate) && !day(p.birthdate)) this.r.warn('player-birthdate', 'Birthdates that are not dates were left out', `${first} ${last}: ${p.birthdate}`);
        out.push({
          id: ids[i], leagueId: this.leagueId, firstName: first, lastName: last, searchName: playerSearchName(first, last), position,
          shoots: shoots === 'L' || shoots === 'R' ? shoots : null, birthdate: day(p.birthdate), hometown: text(p.hometown),
          height: text(p.height), weight: int(p.weight), photoKey: await this.uploads.image(p.photo_url as string, 'players', `${first} ${last}`),
          bio: text(p.bio), createdAt: utcTime(p.created_at) ?? this.now,
        });
      }
      return this.put(S.players, out);
    });
  }

  private async importRoster() {
    const rows = this.rows('roster');
    const statuses = new Set<string>(ROSTER_STATUSES);
    await this.step('roster_entries', rows.length, async () => {
      const ids = await this.alloc('roster_entries', rows.length);
      const out: Ins<typeof S.rosterEntries>[] = [];
      const onRoster = new Set<number>();
      rows.forEach((r, i) => {
        this.rosterNumber.set(`${r.season_id}:${r.team_id}:${r.player_id}`, text(r.number));
        const seasonId = this.need(this.seasons, r.season_id, 'season', `roster ${r.id}`);
        const teamId = this.need(this.teams, r.team_id, 'team', `roster ${r.id}`);
        const playerId = this.need(this.players, r.player_id, 'player', `roster ${r.id}`);
        if (seasonId == null || teamId == null || playerId == null) return;
        let status = (text(r.status) ?? 'active').toLowerCase();
        if (!statuses.has(status)) {
          this.r.warn('roster-status', 'Roster statuses V2 doesn\'t know were set to active', `${r.status}`);
          status = 'active';
        }
        const letter = (text(r.letter) ?? '').toUpperCase();
        this.roster.set(Number(r.id), ids[i]);
        onRoster.add(Number(r.player_id));
        out.push({ id: ids[i], leagueId: this.leagueId, seasonId, teamId, playerId, number: text(r.number), status, letter: letter === 'C' || letter === 'A' ? letter : null });
      });
      const without = [...this.players.keys()].filter(p => !onRoster.has(p)).length;
      if (without) this.r.warn('player-no-roster', `${without} players are on no team's roster (they are kept, and show in the player search)`);
      return this.put(S.rosterEntries, out, true);
    });
  }

  private async importStaff() {
    const rows = this.rows('staff');
    await this.step('staff', rows.length, async () => {
      const ids = await this.alloc('staff', rows.length);
      const out: Ins<typeof S.staff>[] = [];
      rows.forEach((s, i) => {
        const teamId = this.need(this.teams, s.team_id, 'team', `staff ${s.id}`);
        if (teamId == null) return;
        this.staff.set(Number(s.id), ids[i]);
        out.push({ id: ids[i], leagueId: this.leagueId, teamId, name: text(s.name) ?? '', role: text(s.role) ?? 'Staff', email: text(s.email), sortOrder: int(s.sort_order) ?? 0 });
      });
      return this.put(S.staff, out);
    });
  }

  private async penalties() {
    const classes = this.rows('penalty_classes');
    const types = this.rows('penalty_types');
    if (!classes.length && !types.length) {
      await this.step('penalty_classes', 0, async () => {
        await createDefaultPenalties(this.tx, this.leagueId);
        return { written: 6, note: 'V1 had none: the usual ones' };
      });
      return;
    }
    await this.step('penalty_classes', classes.length, async () => {
      const ids = await this.alloc('penalty_classes', classes.length);
      return this.put(S.penaltyClasses, classes.map((c, i) => {
        this.classes.set(Number(c.id), ids[i]);
        return {
          id: ids[i], leagueId: this.leagueId, name: text(c.name) ?? `${c.minutes} minutes`, minutes: int(c.minutes) ?? 2,
          powerPlay: bool(c.power_play, true), review: bool(c.review), active: bool(c.active, true),
        };
      }));
    });
    await this.step('penalty_types', types.length, async () => {
      const seen = new Set<string>();
      const out: Ins<typeof S.penaltyTypes>[] = [];
      for (const t of types) {
        const name = text(t.name);
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        out.push({ leagueId: this.leagueId, name, classId: this.ref(this.classes, t.class_id, 'penalty class', `penalty type ${name}`), review: bool(t.review), active: bool(t.active, true) });
      }
      return this.put(S.penaltyTypes, out);
    });
  }

  private async importOfficials() {
    const rows = this.rows('officials');
    await this.step('officials', rows.length, async () => {
      const ids = await this.alloc('officials', rows.length);
      return this.put(S.officials, rows.map((o, i) => {
        this.officials.set(Number(o.id), ids[i]);
        return {
          id: ids[i], leagueId: this.leagueId, firstName: text(o.first_name) ?? '', lastName: text(o.last_name) ?? '',
          role: text(o.role) === 'linesman' ? 'linesman' : 'referee', number: text(o.number), email: text(o.email), phone: text(o.phone),
          level: text(o.level), notes: text(o.notes), active: bool(o.active, true), createdAt: msTime(o.created_at) ?? this.now,
        };
      }));
    });
  }

  private async playoffs() {
    const series = this.rows('playoff_series');
    await this.step('playoff_series', series.length, async () => {
      const ids = await this.alloc('playoff_series', series.length);
      const out: Ins<typeof S.playoffSeries>[] = [];
      series.forEach((s, i) => {
        const seasonId = this.need(this.seasons, s.season_id, 'season', `playoff_series ${s.id}`);
        if (seasonId == null) return;
        this.series.set(Number(s.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, seasonId, round: int(s.round) ?? 1, slot: int(s.slot) ?? i, roundName: text(s.round_name) ?? `Round ${s.round}`,
          groupName: text(s.group_name), bestOf: int(s.best_of) ?? 7,
          highTeamId: this.ref(this.teams, s.high_team_id, 'team', `series ${s.id}`), lowTeamId: this.ref(this.teams, s.low_team_id, 'team', `series ${s.id}`),
          createdAt: utcTime(s.created_at) ?? this.now,
        });
      });
      return this.put(S.playoffSeries, out, true);
    });
    const teams = this.rows('playoff_teams');
    await this.step('playoff_teams', teams.length, async () => {
      const out: Ins<typeof S.playoffTeams>[] = [];
      for (const t of teams) {
        const seasonId = this.need(this.seasons, t.season_id, 'season', 'playoff_teams');
        const teamId = this.need(this.teams, t.team_id, 'team', 'playoff_teams');
        if (seasonId == null || teamId == null) continue;
        out.push({ seasonId, teamId, leagueId: this.leagueId, seed: int(t.seed) ?? 0, groupName: text(t.group_name), rank: int(t.rank) ?? 0, how: text(t.how) });
      }
      return this.put(S.playoffTeams, out, true);
    });
  }

  private async importGames() {
    const rows = this.rows('games');
    const crews = new Set(this.rows('game_officials').map(o => Number(o.game_id)));
    const STATUS = new Set(['scheduled', 'live', 'final', 'postponed', 'cancelled']);
    const TYPES = new Set(['regular', 'playoff', 'exhibition']);
    await this.step('games', rows.length, async () => {
      const ids = await this.alloc('games', rows.length);
      const out: Ins<typeof S.games>[] = [];
      rows.forEach((g, i) => {
        const where = `games ${g.id}`;
        const seasonId = this.need(this.seasons, g.season_id, 'season', where);
        const homeTeamId = this.need(this.teams, g.home_team_id, 'team', where);
        const awayTeamId = this.need(this.teams, g.away_team_id, 'team', where);
        const date = day(g.date);
        if (!date) this.r.warn('game-date', 'Games without a valid date were left out', `game ${g.id}: ${g.date}`);
        if (seasonId == null || homeTeamId == null || awayTeamId == null || !date) return;
        const time = clockTime(g.time);
        if (text(g.time) && !time) this.r.warn('game-time', 'Game times that are not times were cleared (to be announced)', `game ${g.id}: ${g.time}`);
        let status = text(g.status) ?? 'scheduled';
        if (!STATUS.has(status)) {
          this.r.warn('game-status', 'Game statuses V2 doesn\'t know were set to scheduled', `game ${g.id}: ${status}`);
          status = 'scheduled';
        }
        let gameType = text(g.game_type) ?? 'regular';
        if (!TYPES.has(gameType)) {
          this.r.warn('game-type', 'Game types V2 doesn\'t know were set to regular', `game ${g.id}: ${gameType}`);
          gameType = 'regular';
        }
        const venue = text(g.venue);
        const venueId = venue ? this.venueByName.get(norm(venue)) ?? null : this.teamVenue.get(homeTeamId) ?? null;
        const notes = [text(g.notes)];
        // the officials V1's scorekeeper typed: kept when the league assigned no crew (else the crew is in game_officials)
        const officials = crews.has(Number(g.id)) ? null : text(g.officials);
        const seriesId = this.ref(this.series, g.series_id, 'playoff series', where);
        if (text(g.series_label) && seriesId == null) notes.push(text(g.series_label));
        const finalType = text(g.final_type)?.toUpperCase() ?? null;
        const clockRem = g.clock_remaining == null || g.clock_remaining === '' ? null : Number(g.clock_remaining);
        const updated = utcTime(g.updated_at) ?? this.now;
        this.games.set(Number(g.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, seasonId, gameType, gameNumber: text(g.game_number), date, time,
          startsAt: zonedToUtc(date, time, this.tz), homeTeamId, awayTeamId, venueId, venueName: venue && venueId == null ? venue : null,
          status, period: int(g.period) ?? 0, intermission: bool(g.intermission), clockMode: text(g.clock_mode) === 'arena' ? 'arena' : 'run',
          clockRemainingMs: clockRem != null && Number.isFinite(clockRem) ? Math.round(clockRem * 1000) : null,
          clockRunning: bool(g.clock_running), clockStartedAt: msTime(g.clock_set_at),
          homeScore: int(g.home_score) ?? 0, awayScore: int(g.away_score) ?? 0,
          finalType: finalType === 'REG' || finalType === 'OT' || finalType === 'SO' ? finalType : null,
          soWinnerTeamId: this.ref(this.teams, g.so_winner_team_id, 'team', where), attendance: int(g.attendance),
          notes: notes.filter(Boolean).join('\n') || null,
          officials,
          star1Id: this.ref(this.players, g.star1_id, 'player', where), star2Id: this.ref(this.players, g.star2_id, 'player', where),
          star3Id: this.ref(this.players, g.star3_id, 'player', where), seriesId, autoCancelled: bool(g.auto_cancelled),
          streamUrl: cleanUrl(text(g.stream_url)), cameraId: this.ref(this.cameras, g.camera_id, 'camera', where), freeVideo: bool(g.free_video),
          officialAt: msTime(g.official_at), officialBy: this.user(g.official_by), version: status === 'final' || status === 'live' ? 1 : 0,
          createdAt: updated, updatedAt: updated,
        });
      });
      return this.put(S.games, out);
    });
  }

  private async importEvents() {
    const rows = this.rows('game_events');
    const TYPES = new Set(['goal', 'penalty', 'goalie']);
    await this.step('game_events', rows.length, async () => {
      const ids = await this.alloc('game_events', rows.length);
      const out: Ins<typeof S.gameEvents>[] = [];
      rows.forEach((e, i) => {
        const where = `game_events ${e.id}`;
        const gameId = this.need(this.games, e.game_id, 'game', where);
        const teamId = this.need(this.teams, e.team_id, 'team', where);
        if (gameId == null || teamId == null) return;
        const type = text(e.type) ?? '';
        if (!TYPES.has(type)) {
          this.r.warn('event-type', 'Game events of a kind V2 doesn\'t know were left out', `event ${e.id}: ${type}`);
          return;
        }
        const created = utcTime(e.created_at) ?? this.now;
        this.events.set(Number(e.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, gameId, type, teamId, period: int(e.period) ?? 1, elapsed: Math.max(0, int(e.elapsed) ?? 0),
          playerId: this.ref(this.players, e.player_id, 'player', where), assist1Id: this.ref(this.players, e.assist1_id, 'player', where),
          assist2Id: this.ref(this.players, e.assist2_id, 'player', where), strength: text(e.strength)?.toUpperCase() ?? null,
          penaltyClassId: this.ref(this.classes, e.penalty_class_id, 'penalty class', where), infraction: text(e.infraction), pim: int(e.pim),
          servedById: this.ref(this.players, e.served_by_id, 'player', where), note: text(e.note), createdAt: created, updatedAt: created,
        });
      });
      return this.put(S.gameEvents, out);
    });
  }

  /** Goals' on-ice players, shots by period, lineups and per-game player numbers. */
  private async gameDetails() {
    const onice = this.rows('goal_onice');
    await this.step('goal_on_ice', onice.length, () => this.put(S.goalOnIce, onice.flatMap(o => {
      const eventId = this.need(this.events, o.event_id, 'event', 'goal_on_ice');
      const teamId = this.need(this.teams, o.team_id, 'team', 'goal_on_ice');
      const playerId = this.need(this.players, o.player_id, 'player', 'goal_on_ice');
      return eventId == null || teamId == null || playerId == null ? [] : [{ eventId, teamId, playerId }];
    }), true));

    const shots = this.rows('game_shots');
    await this.step('game_shots', shots.length, () => this.put(S.gameShots, shots.flatMap(s => {
      const gameId = this.need(this.games, s.game_id, 'game', 'game_shots');
      const teamId = this.need(this.teams, s.team_id, 'team', 'game_shots');
      return gameId == null || teamId == null ? [] : [{ gameId, teamId, period: int(s.period) ?? 1, shots: Math.max(0, int(s.shots) ?? 0) }];
    }), true));

    // V1 recorded the starting goalie as each team's first goalie event
    const starters = new Set<string>();
    const firstGoalie = new Map<string, { at: number; player: number }>();
    for (const e of this.rows('game_events')) {
      if (e.type !== 'goalie' || e.player_id == null) continue;
      const k = `${e.game_id}:${e.team_id}`;
      const at = (int(e.period) ?? 0) * 100_000 + (int(e.elapsed) ?? 0) + Number(e.id) / 1e9;
      const cur = firstGoalie.get(k);
      if (!cur || at < cur.at) firstGoalie.set(k, { at, player: Number(e.player_id) });
    }
    for (const [k, v] of firstGoalie) starters.add(`${k.split(':')[0]}:${v.player}`);

    const lineups = this.rows('game_lineups');
    await this.step('game_lineups', lineups.length, () => this.put(S.gameLineups, lineups.flatMap(l => {
      const gameId = this.need(this.games, l.game_id, 'game', 'game_lineups');
      const teamId = this.need(this.teams, l.team_id, 'team', 'game_lineups');
      const playerId = this.need(this.players, l.player_id, 'player', 'game_lineups');
      if (gameId == null || teamId == null || playerId == null) return [];
      const season = this.gameSeason.get(Number(l.game_id));
      return [{
        gameId, teamId, playerId, number: this.rosterNumber.get(`${season}:${l.team_id}:${l.player_id}`) ?? null,
        starter: starters.has(`${l.game_id}:${l.player_id}`),
      }];
    }), true));

    const stats = this.rows('game_player_stats');
    await this.step('game_player_stats', stats.length, () => this.put(S.gamePlayerStats, stats.flatMap(s => {
      const gameId = this.need(this.games, s.game_id, 'game', 'game_player_stats');
      const playerId = this.need(this.players, s.player_id, 'player', 'game_player_stats');
      const teamId = this.need(this.teams, s.team_id, 'team', 'game_player_stats');
      return gameId == null || teamId == null || playerId == null ? [] : [{ gameId, playerId, teamId, shots: int(s.shots), toiSeconds: int(s.toi) }];
    }), true));
  }

  /** Who worked each game, and the signed game sheet. */
  private async gameCrews() {
    const crew = this.rows('game_officials');
    await this.step('game_officials', crew.length, () => this.put(S.gameOfficials, crew.flatMap(c => {
      const gameId = this.need(this.games, c.game_id, 'game', 'game_officials');
      const officialId = this.need(this.officials, c.official_id, 'official', 'game_officials');
      return gameId == null || officialId == null ? [] : [{ gameId, officialId, role: text(c.role) ?? 'referee', slot: int(c.slot) ?? 0 }];
    }), true));
    const signs = this.rows('game_signoffs');
    await this.step('game_signoffs', signs.length, () => this.put(S.gameSignoffs, signs.flatMap(s => {
      const gameId = this.need(this.games, s.game_id, 'game', 'game_signoffs');
      if (gameId == null) return [];
      return [{
        gameId, side: text(s.side) ?? 'home', name: text(s.name) ?? '', title: text(s.title),
        officialId: this.ref(this.officials, s.official_id, 'official', `signoff ${s.game_id}`), staffId: this.ref(this.staff, s.staff_id, 'staff member', `signoff ${s.game_id}`),
        signature: text(s.signature), signedAt: msTime(s.signed_at) ?? this.now, userId: this.user(s.user_id),
      }];
    }), true));
  }

  private async importVideos() {
    const rows = this.rows('videos');
    await this.step('videos', rows.length, async () => {
      const ids = await this.alloc('videos', rows.length);
      const keys = rows.map(v => `${v.provider}|${v.video_id}`);
      const taken = new Set(
        keys.length
          ? (await this.tx.select({ provider: S.videos.provider, videoId: S.videos.videoId }).from(S.videos)
            .where(inArray(sql`${S.videos.provider} || '|' || ${S.videos.videoId}`, keys))).map(v => `${v.provider}|${v.videoId}`)
          : [],
      );
      const out: Ins<typeof S.videos>[] = [];
      rows.forEach((v, i) => {
        const provider = text(v.provider) ?? 'none';
        let videoId = text(v.video_id) ?? `v1-${v.id}`;
        if (taken.has(`${provider}|${videoId}`)) {
          if (provider !== 'demo') {
            this.r.warn('video-taken', 'Videos another league already has were left out', `${provider} ${videoId}`);
            return;
          }
          videoId = `${this.o.slug}-${videoId}`;
        }
        taken.add(`${provider}|${videoId}`);
        this.videos.set(Number(v.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, provider, videoId, cameraId: this.ref(this.cameras, v.camera_id, 'camera', `video ${v.id}`),
          gameId: this.ref(this.games, v.game_id, 'game', `video ${v.id}`), matched: text(v.matched), status: text(v.status) ?? 'ready',
          durationSec: int(v.duration), startedAt: msTime(v.started_at), readyAt: msTime(v.ready_at), hidden: bool(v.hidden), error: text(v.error),
          createdAt: msTime(v.created_at) ?? this.now,
        });
      });
      return this.put(S.videos, out);
    });
  }

  private async importNews() {
    const rows = this.rows('news');
    const recaps = this.rows('recaps');
    const recapOf = new Map<number, V1Row>();
    for (const r of recaps) if (r.news_id != null) recapOf.set(Number(r.news_id), r);
    await this.step('news', rows.length, async () => {
      const ids = await this.alloc('news', rows.length);
      const slugs = new Set<string>();
      const out: Ins<typeof S.news>[] = [];
      for (const [i, n] of rows.entries()) {
        const title = text(n.title) ?? 'Untitled';
        let slug = slugify(text(n.slug) ?? title, 100);
        for (let k = 2; slugs.has(slug); k++) slug = `${slugify(text(n.slug) ?? title, 94)}-${k}`;
        slugs.add(slug);
        const recap = recapOf.get(Number(n.id));
        const published = bool(n.published, true);
        const at = localTime(n.published_at, this.tz);
        this.news.set(Number(n.id), ids[i]);
        const what = `story "${title.slice(0, 40)}"`;
        out.push({
          id: ids[i], leagueId: this.leagueId, teamId: this.ref(this.teams, n.team_id, 'team', `news ${n.id}`),
          gameId: recap ? this.ref(this.games, recap.game_id, 'game', `recap ${n.id}`) : null, slug, title, summary: text(n.summary),
          body: await this.uploads.rewriteBody(n.body as string | null, what), imageKey: await this.uploads.image(n.image_url as string, 'news', what),
          author: text(n.author), kind: recap ? 'recap' : 'story', featured: bool(n.featured), status: published ? 'published' : 'draft',
          publishedAt: at ?? (published ? utcTime(n.created_at) : null), createdAt: utcTime(n.created_at) ?? this.now, updatedAt: utcTime(n.created_at) ?? this.now,
        });
      }
      return this.put(S.news, out);
    });
    await this.step('recaps', recaps.length, () => this.put(S.recaps, recaps.flatMap(r => {
      const gameId = this.need(this.games, r.game_id, 'game', 'recaps');
      if (gameId == null) return [];
      let facts: unknown = r.facts ?? '';
      try {
        facts = JSON.parse(String(r.facts));
      } catch {
        /* V1 kept a fingerprint of the facts: stored as it was */
      }
      return [{
        gameId, leagueId: this.leagueId, newsId: this.ref(this.news, r.news_id, 'story', `recap ${r.game_id}`), hash: text(r.hash) ?? '',
        facts, writer: text(r.writer) === 'claude' ? 'claude' : 'template', note: text(r.note),
        madeAt: msTime(r.made_at) ?? this.now, updatedAt: msTime(r.updated_at) ?? msTime(r.made_at) ?? this.now,
      }];
    }), true));
  }

  private async importSponsors() {
    const rows = this.rows('sponsors');
    await this.step('sponsors', rows.length, async () => {
      const ids = await this.alloc('sponsors', rows.length);
      const out: Ins<typeof S.sponsors>[] = [];
      for (const [i, s] of rows.entries()) {
        this.sponsors.set(Number(s.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, teamId: this.ref(this.teams, s.team_id, 'team', `sponsor ${s.id}`), name: text(s.name) ?? 'Sponsor',
          url: cleanUrl(text(s.url)), logoKey: await this.uploads.image(s.logo_url as string, 'sponsors', `sponsor ${s.name}`),
          tier: text(s.tier), sortOrder: int(s.sort_order) ?? 0,
        });
      }
      return this.put(S.sponsors, out);
    });
  }

  private async importHomeDates() {
    const rows = this.rows('home_dates');
    await this.step('home_dates', rows.length, async () => {
      const ids = await this.alloc('home_dates', rows.length);
      const out: Ins<typeof S.homeDates>[] = [];
      rows.forEach((h, i) => {
        const seasonId = this.need(this.seasons, h.season_id, 'season', 'home_dates');
        const teamId = this.need(this.teams, h.team_id, 'team', 'home_dates');
        const date = day(h.date);
        if (seasonId == null || teamId == null || !date) return;
        this.homeDates.set(Number(h.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, seasonId, teamId, date, time: clockTime(h.time), venueName: text(h.venue),
          opponentId: this.ref(this.teams, h.opponent_id, 'team', `home date ${h.id}`), notes: text(h.notes), createdAt: utcTime(h.created_at) ?? this.now,
        });
      });
      return this.put(S.homeDates, out, true);
    });
  }

  private async rosterMoves() {
    const rows = this.rows('roster_moves');
    await this.step('roster_moves', rows.length, async () => {
      const ids = await this.alloc('roster_moves', rows.length);
      const out: Ins<typeof S.rosterMoves>[] = [];
      rows.forEach((m, i) => {
        const where = `roster_moves ${m.id}`;
        const seasonId = this.need(this.seasons, m.season_id, 'season', where);
        const teamId = this.need(this.teams, m.team_id, 'team', where);
        const playerId = this.need(this.players, m.player_id, 'player', where);
        const date = day(m.date);
        if (seasonId == null || teamId == null || playerId == null || !date) return;
        this.moves.set(Number(m.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, seasonId, teamId, playerId, kind: text(m.kind) ?? 'add',
          otherTeamId: this.ref(this.teams, m.other_team_id, 'team', where), date, createdAt: msTime(m.created_at) ?? this.now, createdBy: this.user(m.created_by),
        });
      });
      return this.put(S.rosterMoves, out);
    });
  }

  private async playerLists() {
    const lists = this.rows('player_lists');
    await this.step('player_lists', lists.length, async () => {
      const ids = await this.alloc('player_lists', lists.length);
      const slugs = new Set<string>();
      return this.put(S.playerLists, lists.map((l, i) => {
        this.lists.set(Number(l.id), ids[i]);
        let slug = slugify(text(l.slug) ?? text(l.name), 80);
        for (let k = 2; slugs.has(slug); k++) slug = `${slugify(text(l.slug) ?? text(l.name), 74)}-${k}`;
        slugs.add(slug);
        const kind = text(l.kind);
        return {
          id: ids[i], leagueId: this.leagueId, name: text(l.name) ?? 'List', slug, description: text(l.description),
          kind: kind === 'protected' || kind === 'affiliate' ? kind : 'custom', maxSize: int(l.max_size), exclusive: bool(l.exclusive, true),
          public: bool(l.public), teamEditable: bool(l.team_editable, true), locked: bool(l.locked), sortOrder: int(l.sort_order) ?? 0,
          createdAt: utcTime(l.created_at) ?? this.now,
        };
      }));
    });
    const entries = this.rows('list_entries');
    await this.step('list_entries', entries.length, async () => {
      const ids = await this.alloc('list_entries', entries.length);
      const out: Ins<typeof S.listEntries>[] = [];
      entries.forEach((e, i) => {
        const listId = this.need(this.lists, e.list_id, 'list', `list_entries ${e.id}`);
        const teamId = this.need(this.teams, e.team_id, 'team', `list_entries ${e.id}`);
        if (listId == null || teamId == null) return;
        this.entries.set(Number(e.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, listId, teamId, playerId: this.ref(this.players, e.player_id, 'player', `list entry ${e.id}`),
          firstName: text(e.first_name), lastName: text(e.last_name), position: text(e.position), birthdate: day(e.birthdate),
          hometown: text(e.hometown), currentTeam: text(e.current_team), notes: text(e.notes), addedBy: this.user(e.added_by),
          addedAt: utcTime(e.added_at) ?? this.now,
        });
      });
      return this.put(S.listEntries, out);
    });
  }

  private async importDrafts() {
    const drafts = this.rows('drafts');
    await this.step('drafts', drafts.length, async () => {
      const ids = await this.alloc('drafts', drafts.length);
      const slugs = new Set<string>();
      return this.put(S.drafts, drafts.map((d, i) => {
        this.drafts.set(Number(d.id), ids[i]);
        let slug = slugify(text(d.slug) ?? text(d.name), 80);
        for (let k = 2; slugs.has(slug); k++) slug = `${slugify(text(d.slug) ?? text(d.name), 74)}-${k}`;
        slugs.add(slug);
        const status = text(d.status);
        return {
          id: ids[i], leagueId: this.leagueId, name: text(d.name) ?? 'Draft', slug, seasonId: this.ref(this.seasons, d.season_id, 'season', `draft ${d.id}`),
          draftAt: localTime(d.draft_date, this.tz), rounds: int(d.rounds) ?? 5, orderType: text(d.order_type) === 'snake' ? 'snake' : 'straight',
          pickSeconds: int(d.pick_seconds), status: status === 'live' || status === 'paused' || status === 'complete' ? status : 'setup',
          listId: this.ref(this.lists, d.list_id, 'list', `draft ${d.id}`), public: bool(d.public, true), description: text(d.description),
          clockStartedAt: msTime(d.clock_started_at), pausedRemaining: int(d.paused_remaining), createdAt: utcTime(d.created_at) ?? this.now,
        };
      }));
    });
    const order = this.rows('draft_order');
    await this.step('draft_order', order.length, () => this.put(S.draftOrder, order.flatMap(o => {
      const draftId = this.need(this.drafts, o.draft_id, 'draft', 'draft_order');
      const teamId = this.need(this.teams, o.team_id, 'team', 'draft_order');
      return draftId == null || teamId == null ? [] : [{ draftId, teamId, position: int(o.position) ?? 0 }];
    }), true));
    const prospects = this.rows('draft_prospects');
    await this.step('draft_prospects', prospects.length, async () => {
      const ids = await this.alloc('draft_prospects', prospects.length);
      const out: Ins<typeof S.draftProspects>[] = [];
      prospects.forEach((p, i) => {
        const draftId = this.need(this.drafts, p.draft_id, 'draft', `draft_prospects ${p.id}`);
        if (draftId == null) return;
        this.prospects.set(Number(p.id), ids[i]);
        out.push({
          id: ids[i], draftId, playerId: this.ref(this.players, p.player_id, 'player', `prospect ${p.id}`), firstName: text(p.first_name) ?? '',
          lastName: text(p.last_name) ?? '', position: text(p.position), shoots: text(p.shoots), birthdate: day(p.birthdate), hometown: text(p.hometown),
          currentTeam: text(p.current_team), height: text(p.height), weight: int(p.weight), rank: int(p.rank), notes: text(p.notes),
        });
      });
      return this.put(S.draftProspects, out);
    });
    const picks = this.rows('draft_picks');
    await this.step('draft_picks', picks.length, async () => {
      const ids = await this.alloc('draft_picks', picks.length);
      const out: Ins<typeof S.draftPicks>[] = [];
      picks.forEach((p, i) => {
        const where = `draft_picks ${p.id}`;
        const draftId = this.need(this.drafts, p.draft_id, 'draft', where);
        const teamId = this.need(this.teams, p.team_id, 'team', where);
        const originalTeamId = this.need(this.teams, p.original_team_id ?? p.team_id, 'team', where);
        if (draftId == null || teamId == null || originalTeamId == null) return;
        this.picks.set(Number(p.id), ids[i]);
        out.push({
          id: ids[i], draftId, round: int(p.round) ?? 1, pick: int(p.pick) ?? 1, overall: int(p.overall) ?? i + 1, teamId, originalTeamId,
          prospectId: this.ref(this.prospects, p.prospect_id, 'prospect', where), playerId: this.ref(this.players, p.player_id, 'player', where),
          entryId: this.ref(this.entries, p.entry_id, 'list entry', where), playerName: text(p.player_name), position: text(p.position),
          birthdate: day(p.birthdate), hometown: text(p.hometown), currentTeam: text(p.current_team), skipped: bool(p.skipped),
          madeBy: this.user(p.made_by), madeAt: utcTime(p.made_at),
        });
      });
      return this.put(S.draftPicks, out, true);
    });
  }

  private async importTrades() {
    const trades = this.rows('trades');
    await this.step('trades', trades.length, async () => {
      const ids = await this.alloc('trades', trades.length);
      return this.put(S.trades, trades.map((t, i) => {
        this.trades.set(Number(t.id), ids[i]);
        return {
          id: ids[i], leagueId: this.leagueId, status: text(t.status) ?? 'pending', seasonId: this.ref(this.seasons, t.season_id, 'season', `trade ${t.id}`),
          proposedByTeamId: this.ref(this.teams, t.proposed_by_team_id, 'team', `trade ${t.id}`), createdBy: this.user(t.created_by),
          notes: text(t.notes), leagueNote: text(t.league_note), decidedBy: this.user(t.decided_by), decidedAt: utcTime(t.decided_at),
          createdAt: utcTime(t.created_at) ?? this.now,
        };
      }));
    });
    const sides = this.rows('trade_teams');
    await this.step('trade_teams', sides.length, () => this.put(S.tradeTeams, sides.flatMap(s => {
      const tradeId = this.need(this.trades, s.trade_id, 'trade', 'trade_teams');
      const teamId = this.need(this.teams, s.team_id, 'team', 'trade_teams');
      return tradeId == null || teamId == null ? [] : [{ tradeId, teamId, status: text(s.status) ?? 'pending', decidedBy: this.user(s.decided_by), decidedAt: utcTime(s.decided_at) }];
    }), true));
    const items = this.rows('trade_items');
    await this.step('trade_items', items.length, async () => {
      const ids = await this.alloc('trade_items', items.length);
      const out: Ins<typeof S.tradeItems>[] = [];
      items.forEach((it, i) => {
        const where = `trade_items ${it.id}`;
        const tradeId = this.need(this.trades, it.trade_id, 'trade', where);
        const fromTeamId = this.need(this.teams, it.from_team_id, 'team', where);
        const toTeamId = this.need(this.teams, it.to_team_id, 'team', where);
        if (tradeId == null || fromTeamId == null || toTeamId == null) return;
        out.push({
          id: ids[i], tradeId, fromTeamId, toTeamId, kind: text(it.kind) ?? 'other', playerId: this.ref(this.players, it.player_id, 'player', where),
          pickId: this.ref(this.picks, it.pick_id, 'draft pick', where), entryId: this.ref(this.entries, it.entry_id, 'list entry', where),
          description: text(it.description) ?? '',
        });
      });
      return this.put(S.tradeItems, out);
    });
  }

  private async importWaivers() {
    const waivers = this.rows('waivers');
    const claims = this.rows('waiver_claims');
    const claimIds = await this.alloc('waiver_claims', claims.length);
    claims.forEach((c, i) => this.claims.set(Number(c.id), claimIds[i]));
    await this.step('waivers', waivers.length, async () => {
      const ids = await this.alloc('waivers', waivers.length);
      const out: Ins<typeof S.waivers>[] = [];
      waivers.forEach((w, i) => {
        const where = `waivers ${w.id}`;
        const teamId = this.need(this.teams, w.team_id, 'team', where);
        const placedAt = msTime(w.placed_at);
        const clearsAt = msTime(w.clears_at);
        if (teamId == null || !placedAt || !clearsAt) return;
        this.waivers.set(Number(w.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, entryId: this.ref(this.entries, w.entry_id, 'list entry', where), listId: this.ref(this.lists, w.list_id, 'list', where),
          teamId, seasonId: this.ref(this.seasons, w.season_id, 'season', where), playerId: this.ref(this.players, w.player_id, 'player', where),
          firstName: text(w.first_name) ?? '', lastName: text(w.last_name) ?? '', position: text(w.position), birthdate: day(w.birthdate),
          hometown: text(w.hometown), reason: text(w.reason), placedAt, placedBy: this.user(w.placed_by), clearsAt, status: text(w.status) ?? 'on',
          claimId: w.claim_id == null ? null : this.claims.get(Number(w.claim_id)) ?? null, endedAt: msTime(w.ended_at), endedBy: this.user(w.ended_by), note: text(w.note),
        });
      });
      return this.put(S.waivers, out);
    });
    await this.step('waiver_claims', claims.length, () => this.put(S.waiverClaims, claims.flatMap(c => {
      const waiverId = this.need(this.waivers, c.waiver_id, 'waiver', `waiver_claims ${c.id}`);
      const teamId = this.need(this.teams, c.team_id, 'team', `waiver_claims ${c.id}`);
      if (waiverId == null || teamId == null) return [];
      return [{
        id: this.claims.get(Number(c.id))!, waiverId, teamId, status: text(c.status) ?? 'pending', note: text(c.note), createdAt: msTime(c.created_at) ?? this.now,
        createdBy: this.user(c.created_by), decidedAt: msTime(c.decided_at), decidedBy: this.user(c.decided_by), leagueNote: text(c.league_note),
      }];
    }), true));
  }

  /** Suspensions, the penalty review list and incident reports. */
  private async discipline() {
    const sus = this.rows('suspensions');
    await this.step('suspensions', sus.length, async () => {
      const ids = await this.alloc('suspensions', sus.length);
      const out: Ins<typeof S.suspensions>[] = [];
      sus.forEach((s, i) => {
        const where = `suspensions ${s.id}`;
        const teamId = this.need(this.teams, s.team_id, 'team', where);
        const startDate = day(s.start_date);
        if (teamId == null || !startDate) return;
        this.suspensions.set(Number(s.id), ids[i]);
        const status = text(s.status);
        out.push({
          id: ids[i], leagueId: this.leagueId, seasonId: this.ref(this.seasons, s.season_id, 'season', where),
          personType: text(s.person_type) === 'staff' ? 'staff' : text(s.person_type) === 'other' ? 'other' : 'player',
          playerId: this.ref(this.players, s.player_id, 'player', where), staffId: this.ref(this.staff, s.staff_id, 'staff member', where),
          personName: text(s.person_name) ?? '', personRole: text(s.person_role), teamId, gameId: this.ref(this.games, s.game_id, 'game', where),
          eventId: this.ref(this.events, s.event_id, 'event', where), infraction: text(s.infraction) ?? '', kind: text(s.kind) ?? 'games',
          games: int(s.games), startDate, endDate: day(s.end_date), servedAdjust: int(s.served_adjust) ?? 0,
          status: status === 'lifted' || status === 'rescinded' ? status : 'active', endedAt: msTime(s.ended_at), endNote: text(s.end_note),
          public: bool(s.public, true), notes: text(s.notes), createdBy: this.user(s.created_by), createdAt: utcTime(s.created_at) ?? this.now,
        });
      });
      return this.put(S.suspensions, out);
    });
    const smoves = this.rows('suspension_moves');
    await this.step('suspension_moves', smoves.length, () => this.put(S.suspensionMoves, smoves.flatMap(m => {
      const suspensionId = this.need(this.suspensions, m.suspension_id, 'suspension', 'suspension_moves');
      const teamId = this.need(this.teams, m.team_id, 'team', 'suspension_moves');
      const fromDate = day(m.from_date);
      return suspensionId == null || teamId == null || !fromDate ? [] : [{ suspensionId, teamId, fromDate }];
    }), true));
    const reviews = this.rows('penalty_reviews');
    await this.step('penalty_reviews', reviews.length, () => this.put(S.penaltyReviews, reviews.flatMap(r => {
      const eventId = this.need(this.events, r.event_id, 'event', 'penalty_reviews');
      return eventId == null ? [] : [{ eventId, decidedBy: this.user(r.decided_by), decidedAt: utcTime(r.decided_at) ?? this.now, note: text(r.note) }];
    }), true));
    const reports = this.rows('incident_reports');
    await this.step('incident_reports', reports.length, async () => {
      const ids = await this.alloc('incident_reports', reports.length);
      const out: Ins<typeof S.incidentReports>[] = [];
      reports.forEach((x, i) => {
        const where = `incident_reports ${x.id}`;
        const gameId = this.need(this.games, x.game_id, 'game', where);
        if (gameId == null) return;
        this.incidents.set(Number(x.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, gameId, eventId: this.ref(this.events, x.event_id, 'event', where), teamId: this.ref(this.teams, x.team_id, 'team', where),
          playerId: this.ref(this.players, x.player_id, 'player', where), staffId: this.ref(this.staff, x.staff_id, 'staff member', where),
          personName: text(x.person_name), kind: text(x.kind) ?? 'Other', body: text(x.body) ?? '', reporter: text(x.reporter) ?? '',
          officialId: this.ref(this.officials, x.official_id, 'official', where), status: text(x.status) === 'closed' ? 'closed' : 'open',
          decision: text(x.decision), suspensionId: this.ref(this.suspensions, x.suspension_id, 'suspension', where), decisionNote: text(x.decision_note),
          decidedBy: this.user(x.decided_by), decidedAt: msTime(x.decided_at), createdBy: this.user(x.created_by), createdAt: msTime(x.created_at) ?? this.now,
        });
      });
      return this.put(S.incidentReports, out);
    });
  }

  private async importAwards() {
    const types = this.rows('award_types');
    await this.step('award_types', types.length, async () => {
      const ids = await this.alloc('award_types', types.length);
      return this.put(S.awardTypes, types.map((t, i) => {
        this.awardTypes.set(Number(t.id), ids[i]);
        const winner = text(t.winner);
        return {
          id: ids[i], leagueId: this.leagueId, name: text(t.name) ?? 'Award', description: text(t.description), auto: text(t.auto),
          winner: winner === 'team' || winner === 'person' ? winner : 'player', sortOrder: int(t.sort_order) ?? 0, active: bool(t.active, true),
          createdAt: msTime(t.created_at) ?? this.now,
        };
      }));
    });
    const awards = this.rows('awards');
    await this.step('awards', awards.length, async () => {
      const ids = await this.alloc('awards', awards.length);
      const out: Ins<typeof S.awards>[] = [];
      awards.forEach((a, i) => {
        const where = `awards ${a.id}`;
        const seasonId = this.need(this.seasons, a.season_id, 'season', where);
        const awardTypeId = this.need(this.awardTypes, a.award_type_id, 'award', where);
        if (seasonId == null || awardTypeId == null) return;
        this.awards.set(Number(a.id), ids[i]);
        out.push({
          id: ids[i], leagueId: this.leagueId, seasonId, awardTypeId, playerId: this.ref(this.players, a.player_id, 'player', where),
          teamId: this.ref(this.teams, a.team_id, 'team', where), personName: text(a.person_name), note: text(a.note),
          createdBy: this.user(a.created_by), createdAt: msTime(a.created_at) ?? this.now,
        });
      });
      return this.put(S.awards, out);
    });
  }

  /** V1's staff roles become league memberships; --owner-email is made an admin. */
  private async members() {
    const out: Ins<typeof S.leagueMembers>[] = [];
    const seen = new Set<string>();
    const add = (userId: number, role: string, teamId: number | null) => {
      const k = `${userId}:${role}:${teamId ?? ''}`;
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ leagueId: this.leagueId, userId, role, teamId });
    };
    let read = 0;
    for (const [v1, u] of this.v1Users) {
      const userId = this.users.get(v1);
      const role = text(u.role);
      if (userId == null || !role || role === 'fan') continue;
      read++;
      if (role === 'admin' || role === 'scorekeeper') add(userId, role, null);
      else if (role === 'team') {
        const teamId = this.ref(this.teams, u.team_id, 'team', `team manager ${this.userEmail.get(v1)}`);
        if (teamId == null) this.r.warn('member-no-team', 'Team managers without a team were imported without a role', this.userEmail.get(v1));
        else add(userId, 'team', teamId);
      } else this.r.warn('member-role', 'Accounts with a V1 role V2 doesn\'t know were imported without a role', `${this.userEmail.get(v1)}: ${role}`);
    }
    const owner = this.o.ownerEmail ? email(this.o.ownerEmail) : null;
    if (this.o.ownerEmail && !owner) throw new ImportError(`--owner-email ${this.o.ownerEmail} is not an email address.`);
    if (owner) {
      read++;
      let [u] = await this.tx.select({ id: S.users.id, hash: S.users.passwordHash }).from(S.users).where(eq(sql`lower(${S.users.email})`, owner)).limit(1);
      if (!u) {
        [u] = await this.tx.insert(S.users).values({ email: owner }).returning({ id: S.users.id, hash: S.users.passwordHash });
        this.r.warn('owner-new', `An account was made for ${owner} (--owner-email): they set a password with "Forgot your password?"`);
      } else if (!u.hash) this.r.warn('user-reset', 'Accounts that need to set a password (their V1 password could not be carried over): they use "Forgot your password?"', owner);
      add(u.id, 'admin', null);
    }
    await this.step('league_members', read, () => this.put(S.leagueMembers, out, true));
  }

  private async follows() {
    const rows = this.rows('user_follows');
    await this.step('team_follows', rows.length, () => this.put(S.teamFollows, rows.flatMap(f => {
      const userId = this.user(f.user_id);
      const teamId = this.teams.get(Number(f.team_id));
      return userId == null || teamId == null ? [] : [{ userId, teamId, leagueId: this.leagueId }];
    }), true));
  }

  /**
   * Phones and computers with V1's alerts on. They only work with the keys they were made with, so
   * they come over with V1's push keys: when the platform has no keys yet, has the same ones, or
   * has no devices on its own keys. Otherwise fans turn alerts on again.
   */
  private async pushSubscriptions() {
    const rows = this.rows('push_subs');
    if (!rows.length) return;
    const keys = vapidFromV1(this.rows('secrets').find(r => r.key === 'push.vapid')?.value ?? null);
    const skip = (why: string) => this.r.warn('skip-push_subs', `Not carried over: browser alert subscriptions (${why}: fans turn alerts on again)`, `${rows.length} push_subs`);
    if (!keys) return skip('V1\'s push keys aren\'t in the file');
    const [have] = await this.tx.select({ value: S.secrets.value }).from(S.secrets).where(eq(S.secrets.key, 'push.vapid')).for('update');
    let current: { publicKey?: string; privateKey?: string } | null = null;
    try {
      current = have ? JSON.parse(have.value) : null;
    } catch {
      current = null;
    }
    const same = current?.publicKey === keys.publicKey && current?.privateKey === keys.privateKey;
    if (!same && current?.publicKey) {
      const [{ n }] = await this.tx.select({ n: sql<number>`count(*)::int` }).from(S.pushSubscriptions);
      if (n > 0) return skip('the platform already sends alerts with its own push keys');
    }
    await this.step('push_subscriptions', rows.length, async () => {
      if (!same) {
        const value = JSON.stringify(keys);
        await this.tx.insert(S.secrets).values({ key: 'push.vapid', value }).onConflictDoUpdate({ target: S.secrets.key, set: { value, updatedAt: this.now } });
        this.r.log('  the platform now sends alerts with V1\'s push keys');
      }
      return this.put(S.pushSubscriptions, rows.flatMap(p => {
        const userId = this.user(p.user_id);
        const sub = parseSubscription({ endpoint: text(p.endpoint), keys: { p256dh: text(p.p256dh), auth: text(p.auth) } });
        if (userId == null || !sub) return [];
        return [{
          userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, device: text(p.device)?.slice(0, 80) ?? null,
          createdAt: msTime(p.created_at) ?? this.now, lastOkAt: msTime(p.last_ok_at), fails: int(p.fails) ?? 0, lastError: text(p.last_error)?.slice(0, 300) ?? null,
        }];
      }), true);
    });
  }

  /**
   * V1's video passes. Game passes stay game passes; month and season passes become purchases of
   * the league's own package (made here, with V1's prices); passes the office gave are comps.
   */
  private async passes() {
    const rows = this.rows('passes');
    const P = this.passPrices;
    const wantPackage = rows.some(p => p.kind === 'month' || p.kind === 'season') || (P.sold && (P.month != null || P.season != null));
    let packageId: number | null = null;
    let monthPrice: number | null = null;
    let seasonPrice: number | null = null;
    const curEnd = this.currentSeasonV1 != null ? this.seasonEnd.get(this.currentSeasonV1) ?? null : null;
    if (wantPackage) {
      await this.step('packages', 1, async () => {
        let slug = `${this.o.slug}-pass`.slice(0, 60);
        for (let n = 2; (await this.tx.select({ id: S.packages.id }).from(S.packages).where(eq(S.packages.slug, slug)).limit(1)).length; n++) slug = `${this.o.slug}-pass-${n}`;
        const [league] = await this.tx.select({ name: S.leagues.name, shortName: S.leagues.shortName }).from(S.leagues).where(eq(S.leagues.id, this.leagueId));
        const short = league.shortName || league.name;
        const [pkg] = await this.tx.insert(S.packages).values({
          slug, name: `${short} Video Pass`, tagline: `Every ${short} game, live and on demand.`,
          description: `Watch every ${league.name} game live, and every replay. Carried over from the league's own site.`,
          status: P.sold ? 'active' : 'archived', visibility: 'public', scope: 'selected', ownerLeagueId: this.leagueId, features: ['live', 'replays'],
        }).returning({ id: S.packages.id });
        packageId = pkg.id;
        await this.tx.insert(S.packageLeagues).values({ packageId, leagueId: this.leagueId });
        if (P.month != null) {
          [{ id: monthPrice }] = await this.tx.insert(S.packagePrices).values({
            packageId, label: 'Monthly', kind: 'recurring', interval: 'month', amount: P.month, currency: P.currency, sortOrder: 0,
          }).returning({ id: S.packagePrices.id });
        }
        if (P.season != null) {
          [{ id: seasonPrice }] = await this.tx.insert(S.packagePrices).values({
            packageId, label: 'Season pass', kind: 'one_time', amount: P.season, currency: P.currency, sortOrder: 1,
            accessUntil: curEnd ? addDays(curEnd, 1) : null, accessDays: curEnd ? null : 365,
          }).returning({ id: S.packagePrices.id });
          if (!curEnd) this.r.warn('season-pass-days', 'The current season has no end date: the season pass is sold for 365 days (change it in the office)');
        }
        return { written: 1, note: `${slug} (${P.sold ? 'on sale' : 'archived: kept for pass holders'})` };
      });
    }
    if (!rows.length) return;
    await this.step('purchases', rows.length, async () => {
      const checkouts = rows.map(p => text(p.checkout_id)).filter((x): x is string => !!x);
      const refs = rows.map(p => text(p.payment_id)).filter((x): x is string => !!x);
      const takenCheckout = new Set(checkouts.length
        ? (await this.tx.select({ v: S.purchases.stripeCheckoutId }).from(S.purchases).where(inArray(S.purchases.stripeCheckoutId, checkouts))).map(x => x.v!)
        : []);
      const takenRef = new Set(refs.length
        ? (await this.tx.select({ v: S.payments.stripeRef }).from(S.payments).where(inArray(S.payments.stripeRef, refs))).map(x => x.v!)
        : []);
      const ids = await this.alloc('purchases', rows.length);
      const purchases: Ins<typeof S.purchases>[] = [];
      const payments: Ins<typeof S.payments>[] = [];
      let renewing = 0;
      rows.forEach((p, i) => {
        const kind = text(p.kind);
        const source = text(p.source);
        const status = purchaseStatus(text(p.status));
        const userId = this.user(p.user_id);
        const mail = p.user_id != null ? this.userEmail.get(Number(p.user_id)) ?? '' : '';
        if (!mail) this.r.warn('pass-no-account', 'Passes whose V1 account is gone were kept without an account', `pass ${p.id}`);
        const starts = msTime(p.starts_at) ?? msTime(p.created_at) ?? this.now;
        const ends = msTime(p.ends_at);
        const amount = Math.max(0, int(p.amount) ?? 0);
        const currency = (text(p.currency) ?? P.currency).toLowerCase();
        const comp = source === 'office';
        const u = p.user_id != null ? this.v1Users.get(Number(p.user_id)) : undefined;
        const cus = /^(test|live):(.+)$/.exec(String(u?.stripe_customer ?? ''));
        const checkout = text(p.checkout_id);
        const base = {
          id: ids[i], userId, email: mail, status, source: comp ? 'comp' : source === 'demo' ? 'demo' : 'stripe', leagueId: this.leagueId,
          label: text(p.label) ?? (kind === 'game' ? 'Game pass' : kind === 'season' ? 'Season pass' : 'Month pass'), amount, currency, startsAt: starts,
          stripeCheckoutId: checkout && !takenCheckout.has(checkout) ? checkout : null, stripePaymentIntentId: text(p.payment_id),
          stripeSubscriptionId: text(p.subscription_id), stripeCustomerId: cus?.[2] ?? null, stripeMode: cus?.[1] ?? null,
          note: `V1 pass ${p.id}${text(p.note) ? `: ${text(p.note)}` : ''}`, createdBy: this.user(p.created_by),
          createdAt: msTime(p.created_at) ?? starts, updatedAt: msTime(p.updated_at) ?? starts,
        };
        if (checkout && takenCheckout.has(checkout)) this.r.warn('pass-checkout-taken', 'Passes whose Stripe checkout another purchase already has were kept without the checkout id', `pass ${p.id}`);
        let row: Ins<typeof S.purchases>;
        if (kind === 'game') {
          const gameId = this.ref(this.games, p.game_id, 'game', `pass ${p.id}`);
          row = { ...base, kind: 'game_pass', gameId, accessUntil: ends };
        } else if (kind === 'season') {
          const end = ends ?? (() => {
            const e = p.season_id != null ? this.seasonEnd.get(Number(p.season_id)) : null;
            return e ? zonedToUtc(addDays(e, 1), null, this.tz) : null;
          })();
          row = { ...base, kind: comp ? 'comp' : 'one_time', packageId, priceId: comp ? null : seasonPrice, accessUntil: end };
        } else if (kind === 'month') {
          const subscription = !comp && !!text(p.subscription_id);
          if (subscription) {
            const renews = bool(p.renews);
            if (renews && (status === 'active' || status === 'past_due')) renewing++;
            row = {
              ...base, kind: 'subscription', packageId, priceId: monthPrice, currentPeriodEnd: ends, cancelAtPeriodEnd: !renews,
              status: status === 'active' && !renews ? 'canceled' : status,
            };
          } else {
            row = { ...base, kind: comp ? 'comp' : 'one_time', packageId, priceId: comp ? null : monthPrice, accessUntil: ends ? new Date(ends.getTime() + GRACE_MS) : null };
          }
        } else {
          this.r.warn('pass-kind', 'Passes of a kind V2 doesn\'t know were left out', `pass ${p.id}: ${kind}`);
          return;
        }
        purchases.push(row);
        // money that came in (gifts, demo passes and refunded passes moved none)
        if (base.source === 'stripe' && amount > 0 && !['pending', 'failed', 'refunded'].includes(status)) {
          const ref = text(p.payment_id);
          payments.push({
            purchaseId: ids[i], userId, packageId: row.packageId ?? null, leagueId: this.leagueId, kind: 'charge', amount, currency,
            stripeRef: ref && !takenRef.has(ref) ? ref : null, description: `${row.label} (V1 pass ${p.id})`, occurredAt: base.createdAt,
          });
        }
      });
      if (renewing) {
        this.r.warn('pass-renewing', `${renewing} month passes renew through Stripe subscriptions. They keep working on V2 only if V2 uses the same Stripe account (its STRIPE_SECRET_KEY, with a webhook to V2): otherwise cancel them in Stripe.`);
      }
      const n = await this.put(S.purchases, purchases);
      await this.put(S.payments, payments);
      return { written: n, note: payments.length ? `${payments.length} payments` : undefined };
    });
  }

  /** The league's own domain, its team subdomains and teams' own domains. */
  private async domains() {
    const L = leagueFromSettings(this.settings, this.o.name);
    const want: { domain: string; teamId: number | null; isPrimary: boolean }[] = [];
    L.domains.league.forEach((d, i) => want.push({ domain: d, teamId: null, isPrimary: i === 0 }));
    for (const [v1, t] of this.v1Teams) {
      const teamId = this.teams.get(v1)!;
      const own = domainOf(t.custom_domain);
      if (text(t.custom_domain) && !own) this.r.warn('domain-bad', 'Team domains that are not domain names were left out', `${t.slug}: ${t.custom_domain}`);
      if (own) want.push({ domain: own, teamId, isPrimary: false });
      if (L.domains.baseDomain) {
        const labels = [text(t.slug), text(t.abbr)?.toLowerCase(), text(t.name)?.toLowerCase().replace(/ /g, '')]
          .filter((x): x is string => !!x && /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(x));
        for (const label of new Set(labels)) want.push({ domain: `${label}.${L.domains.baseDomain}`, teamId, isPrimary: false });
      }
    }
    await this.step('league_domains', want.length, async () => {
      const seen = new Set<string>();
      const list = want.filter(w => !seen.has(w.domain) && seen.add(w.domain));
      if (!list.length) return 0;
      const taken = new Map((await this.tx.select({ domain: S.leagueDomains.domain, leagueId: S.leagueDomains.leagueId }).from(S.leagueDomains)
        .where(and(inArray(S.leagueDomains.domain, list.map(w => w.domain)), ne(S.leagueDomains.leagueId, this.leagueId)))).map(d => [d.domain, d.leagueId]));
      const rows = list.filter(w => {
        if (!taken.has(w.domain)) return true;
        this.r.warn('domain-taken', 'Domains another league already uses were left out', w.domain);
        return false;
      }).map(w => ({ ...w, leagueId: this.leagueId }));
      return this.put(S.leagueDomains, rows, true);
    });
  }

  /** V1's change history ("changes") into the audit log, with V2's ids where they can be found. */
  private async history() {
    const rows = this.rows('changes');
    const idMaps: Record<string, IdMap> = {
      games: this.games, game_events: this.events, teams: this.teams, players: this.players, roster: this.roster, seasons: this.seasons,
      divisions: this.divisions, staff: this.staff, suspensions: this.suspensions, news: this.news, officials: this.officials,
      penalty_classes: this.classes, playoff_series: this.series, cameras: this.cameras, videos: this.videos, users: this.users,
      player_lists: this.lists, list_entries: this.entries, drafts: this.drafts, draft_picks: this.picks, draft_prospects: this.prospects,
      trades: this.trades, waivers: this.waivers, waiver_claims: this.claims, incident_reports: this.incidents, award_types: this.awardTypes,
      awards: this.awards, home_dates: this.homeDates, sponsors: this.sponsors, roster_moves: this.moves,
    };
    // keys inside the saved rows that hold ids, and the map each goes through
    const keyMaps: Record<string, IdMap> = {
      team_id: this.teams, home_team_id: this.teams, away_team_id: this.teams, so_winner_team_id: this.teams, other_team_id: this.teams,
      opponent_id: this.teams, high_team_id: this.teams, low_team_id: this.teams, from_team_id: this.teams, to_team_id: this.teams,
      original_team_id: this.teams, proposed_by_team_id: this.teams, player_id: this.players, assist1_id: this.players, assist2_id: this.players,
      served_by_id: this.players, star1_id: this.players, star2_id: this.players, star3_id: this.players, game_id: this.games,
      season_id: this.seasons, division_id: this.divisions, event_id: this.events, series_id: this.series, camera_id: this.cameras,
      penalty_class_id: this.classes, class_id: this.classes, staff_id: this.staff, official_id: this.officials, list_id: this.lists,
      entry_id: this.entries, draft_id: this.drafts, pick_id: this.picks, prospect_id: this.prospects, suspension_id: this.suspensions,
      award_type_id: this.awardTypes, news_id: this.news, trade_id: this.trades, waiver_id: this.waivers, claim_id: this.claims,
    };
    const remap = (raw: unknown): unknown => {
      const s = text(raw as string);
      if (!s) return null;
      let j: unknown;
      try {
        j = JSON.parse(s);
      } catch {
        return { text: s };
      }
      if (!j || typeof j !== 'object' || Array.isArray(j)) return j;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(j as Record<string, unknown>)) {
        const m = keyMaps[k];
        out[k] = m && typeof v === 'number' ? m.get(v) ?? v : v;
      }
      return out;
    };
    await this.step('audit_log', rows.length, () => this.put(S.auditLog, rows.map(c => {
      const tbl = text(c.tbl) ?? 'unknown';
      const map = idMaps[tbl];
      const rowId = c.row_id == null ? null : map?.get(Number(c.row_id)) != null ? String(map.get(Number(c.row_id))) : `v1:${c.row_id}`;
      return {
        at: msTime(c.at) ?? this.now, txId: c.grp == null ? null : -Number(c.grp), userId: this.user(c.user_id), actorName: text(c.who),
        actorRole: text(c.role), via: `V1${text(c.via) ? ` ${text(c.via)}` : ''}`.slice(0, 300), leagueId: this.leagueId,
        tableName: TABLE_NAMES[tbl] ?? tbl, rowId, op: auditOp(text(c.op)),
        gameId: c.game_id == null ? null : this.games.get(Number(c.game_id)) ?? null,
        playerId: c.player_id == null ? null : this.players.get(Number(c.player_id)) ?? null,
        teamId: c.team_id == null ? null : this.teams.get(Number(c.team_id)) ?? null,
        seasonId: c.season_id == null ? null : this.seasons.get(Number(c.season_id)) ?? null,
        oldData: remap(c.old), newData: remap(c.new),
      };
    })));
  }

  /** --replace keeps the league in the packages that covered it. */
  private async restorePackageLinks() {
    if (!this.keptPackageLinks.length) return;
    await this.put(S.packageLeagues, this.keptPackageLinks.map(packageId => ({ packageId, leagueId: this.leagueId })), true);
    this.r.log(`  kept the league in ${this.keptPackageLinks.length} package(s) that covered it`);
  }

  private leftBehind() {
    for (const [table, why] of Object.entries(NOT_IMPORTED)) {
      const n = this.src.count(table);
      if (n) this.r.warn(`skip-${table}`, `Not carried over: ${why}`, `${n} ${table}`);
    }
  }
}

/** V1's camera ingest ({ rtmps: { url, key }, srt: { url }, webrtc }) in V2's shape. */
function ingestOf(raw: unknown): CameraIngest | null {
  const s = text(raw as string);
  if (!s) return null;
  try {
    const j = JSON.parse(s) as { rtmps?: { url?: string; key?: string } | null; srt?: { url?: string } | null; webrtc?: string | null };
    const out: CameraIngest = {};
    if (j.rtmps?.url) out.rtmpsUrl = j.rtmps.url;
    if (j.rtmps?.key) out.streamKey = j.rtmps.key;
    if (j.srt?.url) out.srtUrl = j.srt.url;
    if (j.webrtc) out.webRtcUrl = j.webrtc;
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}
