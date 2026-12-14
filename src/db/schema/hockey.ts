// A league's hockey data: seasons, divisions, teams, players, rosters, games and what happens
// in them, news and sponsors. Every table carries league_id so a query can never mix leagues.
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn, boolean, date, index, integer, jsonb, pgTable, primaryKey, smallint, text, time, unique, uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ts, updatedAt } from './_helpers';
import type { LineupPlayer, PlayoffFormat, SocialLinks } from './types';
import { leagues } from './leagues';
import { users } from './platform';
import { cameras } from './video';

const leagueRef = () => integer().notNull().references(() => leagues.id, { onDelete: 'cascade' });

export const seasons = pgTable('seasons', {
  id: id(),
  leagueId: leagueRef(),
  name: text().notNull(),
  startDate: date(),
  endDate: date(),
  isCurrent: boolean().notNull().default(false),
  /** regular-season games each team plays, when the schedule isn't all entered yet */
  gamesPerTeam: integer(),
  /** the playoff format this season started its playoffs with */
  playoffFormat: jsonb().$type<PlayoffFormat>(),
  createdAt: createdAt(),
}, t => [
  index('seasons_league_idx').on(t.leagueId),
  uniqueIndex('seasons_one_current').on(t.leagueId).where(sql`is_current`),
]);

export const divisions = pgTable('divisions', {
  id: id(),
  leagueId: leagueRef(),
  name: text().notNull(),
  conference: text(),
  sortOrder: integer().notNull().default(0),
  createdAt: createdAt(),
}, t => [index('divisions_league_idx').on(t.leagueId)]);

export const venues = pgTable('venues', {
  id: id(),
  leagueId: leagueRef(),
  name: text().notNull(),
  address: text(),
  city: text(),
  createdAt: createdAt(),
}, t => [index('venues_league_idx').on(t.leagueId)]);

export const teams = pgTable('teams', {
  id: id(),
  leagueId: leagueRef(),
  slug: text().notNull(),
  city: text().notNull(),
  name: text().notNull(),
  abbr: text().notNull(),
  primaryColor: text().notNull().default('#0b2346'),
  secondaryColor: text().notNull().default('#f2c14e'),
  logoKey: text(),
  homeVenueId: integer().references(() => venues.id, { onDelete: 'set null' }),
  website: text(),
  email: text(),
  phone: text(),
  social: jsonb().$type<SocialLinks>().notNull().default({}),
  ticketsUrl: text(),
  ticketsInfo: text(),
  about: text(),
  founded: text(),
  /** where the team's games are streamed when the platform doesn't stream them */
  streamUrl: text(),
  active: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [unique('teams_league_slug').on(t.leagueId, t.slug), index('teams_league_idx').on(t.leagueId)]);

/** Which teams play in a season, and in which division. Past seasons keep their alignment. */
export const seasonTeams = pgTable('season_teams', {
  seasonId: integer().notNull().references(() => seasons.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  leagueId: leagueRef(),
  divisionId: integer().references(() => divisions.id, { onDelete: 'set null' }),
}, t => [primaryKey({ columns: [t.seasonId, t.teamId] }), index('season_teams_team_idx').on(t.teamId)]);

export const staff = pgTable('staff', {
  id: id(),
  leagueId: leagueRef(),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  role: text().notNull(),
  email: text(),
  phone: text(),
  /** a head shot, shown on the team's page and team site */
  photoKey: text(),
  bio: text(),
  sortOrder: integer().notNull().default(0),
  createdAt: createdAt(),
}, t => [index('staff_team_idx').on(t.teamId)]);

export const players = pgTable('players', {
  id: id(),
  leagueId: leagueRef(),
  firstName: text().notNull(),
  lastName: text().notNull(),
  /** "first last", lowercase without accents, for search ("gagne" finds Gagné) */
  searchName: text().notNull().default(''),
  position: text().notNull().default('F'), // C LW RW F D G
  shoots: text(),
  birthdate: date(),
  hometown: text(),
  nationality: text(),
  height: text(),
  weight: integer(),
  photoKey: text(),
  bio: text(),
  /** an import player (from outside the league's home countries), for the league's import limit */
  isImport: boolean().notNull().default(false),
  externalIds: jsonb().$type<Record<string, string>>(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  index('players_league_idx').on(t.leagueId, t.lastName),
  index('players_search_trgm').using('gin', sql`${t.searchName} gin_trgm_ops`),
]);

/**
 * A player on a team's roster for a season.
 * status: active | ap (affiliate call-up) | injured | suspended | inactive | released | traded
 */
export const rosterEntries = pgTable('roster_entries', {
  id: id(),
  leagueId: leagueRef(),
  seasonId: integer().notNull().references(() => seasons.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  playerId: integer().notNull().references(() => players.id, { onDelete: 'cascade' }),
  number: text(),
  status: text().notNull().default('active'),
  /** C (captain) or A (alternate) */
  letter: text(),
  createdAt: createdAt(),
}, t => [
  unique('roster_unique').on(t.seasonId, t.teamId, t.playerId),
  index('roster_team_idx').on(t.seasonId, t.teamId),
  index('roster_player_idx').on(t.playerId),
]);

/**
 * The seasons a player counts as a rookie in this league (usually their first). Per season, not
 * per roster: a rookie traded or called up is still a rookie.
 */
export const rookieSeasons = pgTable('rookie_seasons', {
  leagueId: leagueRef(),
  seasonId: integer().notNull().references(() => seasons.id, { onDelete: 'cascade' }),
  playerId: integer().notNull().references(() => players.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
}, t => [primaryKey({ columns: [t.seasonId, t.playerId] }), index('rookie_seasons_player_idx').on(t.playerId)]);

/** Roster moves for the transactions page: added | ap | released | moved */
export const rosterMoves = pgTable('roster_moves', {
  id: id(),
  leagueId: leagueRef(),
  seasonId: integer().notNull().references(() => seasons.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  playerId: integer().notNull().references(() => players.id, { onDelete: 'cascade' }),
  kind: text().notNull(),
  otherTeamId: integer().references(() => teams.id, { onDelete: 'set null' }),
  date: date().notNull(),
  createdAt: createdAt(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
}, t => [index('roster_moves_season_idx').on(t.seasonId, t.date), index('roster_moves_player_idx').on(t.playerId)]);

/**
 * A game. date and time are the league's local date and puck drop (time empty: to be
 * announced); startsAt is the same moment in UTC, so games from leagues in different time
 * zones sort together on the platform's scoreboard.
 * status: scheduled | live | final | postponed | cancelled
 */
export const games = pgTable('games', {
  id: id(),
  leagueId: leagueRef(),
  seasonId: integer().notNull().references(() => seasons.id, { onDelete: 'cascade' }),
  gameType: text().notNull().default('regular'), // regular | playoff | exhibition
  gameNumber: text(),
  date: date().notNull(),
  time: time(),
  startsAt: ts(),
  homeTeamId: integer().notNull().references(() => teams.id),
  awayTeamId: integer().notNull().references(() => teams.id),
  venueId: integer().references(() => venues.id, { onDelete: 'set null' }),
  venueName: text(),
  status: text().notNull().default('scheduled'),
  period: smallint().notNull().default(0),
  intermission: boolean().notNull().default(false),
  /** run: the scorekeeper runs the clock | arena: times are typed from the arena clock */
  clockMode: text().notNull().default('run'),
  clockRemainingMs: integer(),
  clockRunning: boolean().notNull().default(false),
  /** when the clock was last started: remaining = clockRemainingMs - (now - clockStartedAt) */
  clockStartedAt: ts(),
  homeScore: smallint().notNull().default(0),
  awayScore: smallint().notNull().default(0),
  finalType: text(), // REG | OT | SO
  soWinnerTeamId: integer().references(() => teams.id),
  attendance: integer(),
  notes: text(),
  /**
   * The officials as the scorekeeper wrote them: a change on the night to the crew the league
   * assigned (game_officials), or the names when no crew is assigned.
   */
  officials: text(),
  star1Id: integer().references(() => players.id, { onDelete: 'set null' }),
  star2Id: integer().references(() => players.id, { onDelete: 'set null' }),
  star3Id: integer().references(() => players.id, { onDelete: 'set null' }),
  seriesId: integer().references((): AnyPgColumn => playoffSeries.id, { onDelete: 'set null' }),
  /** a playoff game the series didn't need */
  autoCancelled: boolean().notNull().default(false),
  streamUrl: text(),
  cameraId: integer().references(() => cameras.id, { onDelete: 'set null' }),
  /** free to watch (with an account) even when the league's video needs a package */
  freeVideo: boolean().notNull().default(false),
  /** the referee signed the game sheet (or the office confirmed the result) */
  officialAt: ts(),
  officialBy: integer().references(() => users.id, { onDelete: 'set null' }),
  /** bumped on every change: live pages and caches compare it */
  version: integer().notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  index('games_season_date_idx').on(t.seasonId, t.date),
  index('games_league_date_idx').on(t.leagueId, t.date),
  index('games_starts_idx').on(t.startsAt),
  index('games_status_idx').on(t.status).where(sql`status = 'live'`),
  index('games_home_idx').on(t.homeTeamId),
  index('games_away_idx').on(t.awayTeamId),
  index('games_series_idx').on(t.seriesId),
]);

/**
 * Goals, penalties and goalie changes. elapsed: seconds into the period.
 * A goalie change with no player is the net left empty.
 */
export const gameEvents = pgTable('game_events', {
  id: id(),
  leagueId: leagueRef(),
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  type: text().notNull(), // goal | penalty | goalie
  teamId: integer().notNull().references(() => teams.id),
  period: smallint().notNull(),
  elapsed: integer().notNull().default(0),
  playerId: integer().references(() => players.id, { onDelete: 'set null' }),
  assist1Id: integer().references(() => players.id, { onDelete: 'set null' }),
  assist2Id: integer().references(() => players.id, { onDelete: 'set null' }),
  strength: text(), // EV | PP | SH | EN | PS
  penaltyClassId: integer().references(() => penaltyClasses.id, { onDelete: 'set null' }),
  infraction: text(),
  pim: integer(),
  /** a bench or goalie penalty is served in the box by a skater */
  servedById: integer().references(() => players.id, { onDelete: 'set null' }),
  /**
   * The penalty this one came with (a fighting major's game misconduct, from the league's
   * connected penalties): deleted with it, and moved with it when it changes player or time.
   */
  linkedToId: integer().references((): AnyPgColumn => gameEvents.id, { onDelete: 'cascade' }),
  note: text(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  index('events_game_idx').on(t.gameId),
  index('events_player_idx').on(t.playerId),
  index('events_linked_idx').on(t.linkedToId).where(sql`${t.linkedToId} is not null`),
]);

/** Skaters on the ice for a goal (plus/minus). */
export const goalOnIce = pgTable('goal_on_ice', {
  eventId: integer().notNull().references(() => gameEvents.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id),
  playerId: integer().notNull().references(() => players.id, { onDelete: 'cascade' }),
}, t => [primaryKey({ columns: [t.eventId, t.playerId] })]);

export const gameShots = pgTable('game_shots', {
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id),
  period: smallint().notNull(),
  shots: integer().notNull().default(0),
}, t => [primaryKey({ columns: [t.gameId, t.teamId, t.period] })]);

/** Who dressed, with the number worn in this game. */
export const gameLineups = pgTable('game_lineups', {
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id),
  playerId: integer().notNull().references(() => players.id, { onDelete: 'cascade' }),
  number: text(),
  /** the starting goalie */
  starter: boolean().notNull().default(false),
}, t => [primaryKey({ columns: [t.gameId, t.playerId] }), index('lineups_player_idx').on(t.playerId)]);

/**
 * The lineup a team manager sent before a game (settings.lineups.teams): the players who dress, with
 * the number each wears, the starting goalie and the captain's letters. The scorekeeper's console
 * offers it; appliedAt: when it was put on the game sheet. Sent again before the game: replaced.
 */
export const lineupSubmissions = pgTable('lineup_submissions', {
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  leagueId: leagueRef(),
  players: jsonb().$type<LineupPlayer[]>().notNull().default([]),
  note: text(),
  submittedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  submittedAt: ts().notNull().defaultNow(),
  appliedAt: ts(),
  appliedBy: integer().references(() => users.id, { onDelete: 'set null' }),
}, t => [primaryKey({ columns: [t.gameId, t.teamId] })]);

/**
 * Where shots came from, for a league that tracks them (settings.shotMap). Drawn on the half of the
 * ice the shooting team attacks: x from 0 at the centre red line to 1000 at the end boards (the goal
 * line is at about 890), y from 0 to 1000 across the ice, left to right as the shooter faces the
 * net. kind: shot (on goal) | goal | miss | block. A goal's spot points at its event.
 */
export const shotLocations = pgTable('shot_locations', {
  id: id(),
  leagueId: leagueRef(),
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id),
  playerId: integer().references(() => players.id, { onDelete: 'set null' }),
  eventId: integer().references(() => gameEvents.id, { onDelete: 'cascade' }),
  period: smallint().notNull(),
  elapsed: integer(),
  x: smallint().notNull(),
  y: smallint().notNull(),
  kind: text().notNull().default('shot'),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [
  index('shot_locations_game_idx').on(t.gameId),
  index('shot_locations_player_idx').on(t.playerId),
  uniqueIndex('shot_locations_event_uq').on(t.eventId).where(sql`${t.eventId} is not null`),
]);

/**
 * Per-game numbers entered by the scorekeeper: shots on goal, time on ice (seconds), and the stats a
 * league turns on to track (hits, blocked shots, faceoffs, takeaways, giveaways). Null: not entered.
 */
export const gamePlayerStats = pgTable('game_player_stats', {
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  playerId: integer().notNull().references(() => players.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id),
  shots: integer(),
  toiSeconds: integer(),
  hits: integer(),
  blocks: integer(),
  faceoffsWon: integer(),
  faceoffsLost: integer(),
  takeaways: integer(),
  giveaways: integer(),
}, t => [primaryKey({ columns: [t.gameId, t.playerId] })]);

/** Commands the scorekeeper console already sent, by the id the device gave each: saved exactly once. */
export const consoleRequests = pgTable('console_requests', {
  gameId: integer().notNull().references(() => games.id, { onDelete: 'cascade' }),
  requestId: text().notNull(),
  eventId: integer(),
  createdAt: createdAt(),
}, t => [primaryKey({ columns: [t.gameId, t.requestId] })]);

/** Penalty lengths: Minor 2, Major 5, Misconduct 10... */
export const penaltyClasses = pgTable('penalty_classes', {
  id: id(),
  leagueId: leagueRef(),
  name: text().notNull(),
  minutes: integer().notNull(),
  powerPlay: boolean().notNull().default(true),
  review: boolean().notNull().default(false),
  active: boolean().notNull().default(true),
}, t => [index('penalty_classes_league_idx').on(t.leagueId)]);

/** Infractions (tripping, hooking...) with their usual length. */
export const penaltyTypes = pgTable('penalty_types', {
  id: id(),
  leagueId: leagueRef(),
  name: text().notNull(),
  classId: integer().references(() => penaltyClasses.id, { onDelete: 'set null' }),
  review: boolean().notNull().default(false),
  active: boolean().notNull().default(true),
}, t => [uniqueIndex('penalty_types_name_key').on(t.leagueId, sql`lower(${t.name})`)]);

/**
 * Penalties that come together: an infraction (any, when typeId is empty) called at a length (any,
 * when classId is empty) also gives another penalty, such as a game misconduct with a fighting
 * major. The scorekeeper console adds it with the penalty, ticked, and the scorekeeper can untick it.
 */
export const penaltyLinks = pgTable('penalty_links', {
  id: id(),
  leagueId: leagueRef(),
  typeId: integer().references(() => penaltyTypes.id, { onDelete: 'cascade' }),
  classId: integer().references(() => penaltyClasses.id, { onDelete: 'cascade' }),
  /** the length of the penalty that comes with it */
  addClassId: integer().notNull().references(() => penaltyClasses.id, { onDelete: 'cascade' }),
  /** its infraction: empty for the same infraction as the penalty called */
  addTypeId: integer().references(() => penaltyTypes.id, { onDelete: 'cascade' }),
  createdAt: createdAt(),
}, t => [index('penalty_links_league_idx').on(t.leagueId)]);

/**
 * News stories. publishedAt in the future: scheduled. kind: story | recap.
 * teamId: a team's own story (shown on the team's page too).
 */
export const news = pgTable('news', {
  id: id(),
  leagueId: leagueRef(),
  teamId: integer().references(() => teams.id, { onDelete: 'cascade' }),
  gameId: integer().references(() => games.id, { onDelete: 'set null' }),
  slug: text().notNull(),
  title: text().notNull(),
  summary: text(),
  body: text(),
  imageKey: text(),
  author: text(),
  kind: text().notNull().default('story'),
  featured: boolean().notNull().default(false),
  status: text().notNull().default('draft'), // draft | published
  publishedAt: ts(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [unique('news_league_slug').on(t.leagueId, t.slug), index('news_pub_idx').on(t.leagueId, t.status, t.publishedAt)]);

export const sponsors = pgTable('sponsors', {
  id: id(),
  leagueId: leagueRef(),
  teamId: integer().references(() => teams.id, { onDelete: 'cascade' }),
  name: text().notNull(),
  url: text(),
  logoKey: text(),
  tier: text(),
  sortOrder: integer().notNull().default(0),
  active: boolean().notNull().default(true),
  createdAt: createdAt(),
}, t => [index('sponsors_league_idx').on(t.leagueId)]);

/** The teams that made the playoffs: seed inside their bracket, overall rank. */
export const playoffTeams = pgTable('playoff_teams', {
  seasonId: integer().notNull().references(() => seasons.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  leagueId: leagueRef(),
  seed: integer().notNull(),
  groupName: text(),
  rank: integer().notNull(),
  how: text(),
}, t => [primaryKey({ columns: [t.seasonId, t.teamId] })]);

/** One row per series. lowTeamId empty: the high seed has a bye. */
export const playoffSeries = pgTable('playoff_series', {
  id: id(),
  leagueId: leagueRef(),
  seasonId: integer().notNull().references(() => seasons.id, { onDelete: 'cascade' }),
  round: integer().notNull(),
  slot: integer().notNull(),
  roundName: text().notNull(),
  groupName: text(),
  bestOf: integer().notNull().default(7),
  highTeamId: integer().references(() => teams.id),
  lowTeamId: integer().references(() => teams.id),
  createdAt: createdAt(),
}, t => [unique('playoff_series_slot').on(t.seasonId, t.round, t.slot)]);

/** A team's home dates (ice booked) for the schedule generator. */
export const homeDates = pgTable('home_dates', {
  id: id(),
  leagueId: leagueRef(),
  seasonId: integer().notNull().references(() => seasons.id, { onDelete: 'cascade' }),
  teamId: integer().notNull().references(() => teams.id, { onDelete: 'cascade' }),
  date: date().notNull(),
  time: time(),
  venueName: text(),
  opponentId: integer().references(() => teams.id, { onDelete: 'set null' }),
  notes: text(),
  createdAt: createdAt(),
}, t => [unique('home_dates_unique').on(t.seasonId, t.teamId, t.date), index('home_dates_season_idx').on(t.seasonId, t.date)]);
