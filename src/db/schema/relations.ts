// Relations for Drizzle's relational queries (db.query.x.findMany({ with: ... })).
import { relations } from 'drizzle-orm';
import { leagueDomains, leagueMembers, leagues } from './leagues';
import { sessions, teamFollows, leagueFollows, users } from './platform';
import {
  divisions, gameEvents, gameLineups, games, news, players, rosterEntries, seasonTeams, seasons,
  sponsors, staff, teams, venues,
} from './hockey';
import { packageLeagues, packagePrices, packages, purchases } from './commerce';
import { cameras, videos } from './video';

export const leaguesRelations = relations(leagues, ({ many }) => ({
  seasons: many(seasons),
  teams: many(teams),
  divisions: many(divisions),
  domains: many(leagueDomains),
  members: many(leagueMembers),
  packageLeagues: many(packageLeagues),
}));

export const leagueDomainsRelations = relations(leagueDomains, ({ one }) => ({
  league: one(leagues, { fields: [leagueDomains.leagueId], references: [leagues.id] }),
  team: one(teams, { fields: [leagueDomains.teamId], references: [teams.id] }),
}));

export const leagueMembersRelations = relations(leagueMembers, ({ one }) => ({
  league: one(leagues, { fields: [leagueMembers.leagueId], references: [leagues.id] }),
  user: one(users, { fields: [leagueMembers.userId], references: [users.id] }),
  team: one(teams, { fields: [leagueMembers.teamId], references: [teams.id] }),
}));

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
  memberships: many(leagueMembers),
  purchases: many(purchases),
  teamFollows: many(teamFollows),
  leagueFollows: many(leagueFollows),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const seasonsRelations = relations(seasons, ({ one, many }) => ({
  league: one(leagues, { fields: [seasons.leagueId], references: [leagues.id] }),
  seasonTeams: many(seasonTeams),
  games: many(games),
}));

export const divisionsRelations = relations(divisions, ({ one }) => ({
  league: one(leagues, { fields: [divisions.leagueId], references: [leagues.id] }),
}));

export const teamsRelations = relations(teams, ({ one, many }) => ({
  league: one(leagues, { fields: [teams.leagueId], references: [leagues.id] }),
  homeVenue: one(venues, { fields: [teams.homeVenueId], references: [venues.id] }),
  staff: many(staff),
  roster: many(rosterEntries),
  seasonTeams: many(seasonTeams),
}));

export const seasonTeamsRelations = relations(seasonTeams, ({ one }) => ({
  season: one(seasons, { fields: [seasonTeams.seasonId], references: [seasons.id] }),
  team: one(teams, { fields: [seasonTeams.teamId], references: [teams.id] }),
  division: one(divisions, { fields: [seasonTeams.divisionId], references: [divisions.id] }),
}));

export const staffRelations = relations(staff, ({ one }) => ({
  team: one(teams, { fields: [staff.teamId], references: [teams.id] }),
}));

export const playersRelations = relations(players, ({ one, many }) => ({
  league: one(leagues, { fields: [players.leagueId], references: [leagues.id] }),
  roster: many(rosterEntries),
}));

export const rosterEntriesRelations = relations(rosterEntries, ({ one }) => ({
  season: one(seasons, { fields: [rosterEntries.seasonId], references: [seasons.id] }),
  team: one(teams, { fields: [rosterEntries.teamId], references: [teams.id] }),
  player: one(players, { fields: [rosterEntries.playerId], references: [players.id] }),
}));

export const gamesRelations = relations(games, ({ one, many }) => ({
  league: one(leagues, { fields: [games.leagueId], references: [leagues.id] }),
  season: one(seasons, { fields: [games.seasonId], references: [seasons.id] }),
  homeTeam: one(teams, { fields: [games.homeTeamId], references: [teams.id], relationName: 'home' }),
  awayTeam: one(teams, { fields: [games.awayTeamId], references: [teams.id], relationName: 'away' }),
  venue: one(venues, { fields: [games.venueId], references: [venues.id] }),
  camera: one(cameras, { fields: [games.cameraId], references: [cameras.id] }),
  events: many(gameEvents),
  lineups: many(gameLineups),
  videos: many(videos),
}));

export const gameEventsRelations = relations(gameEvents, ({ one }) => ({
  game: one(games, { fields: [gameEvents.gameId], references: [games.id] }),
}));

export const gameLineupsRelations = relations(gameLineups, ({ one }) => ({
  game: one(games, { fields: [gameLineups.gameId], references: [games.id] }),
  player: one(players, { fields: [gameLineups.playerId], references: [players.id] }),
}));

export const newsRelations = relations(news, ({ one }) => ({
  league: one(leagues, { fields: [news.leagueId], references: [leagues.id] }),
  team: one(teams, { fields: [news.teamId], references: [teams.id] }),
}));

export const sponsorsRelations = relations(sponsors, ({ one }) => ({
  league: one(leagues, { fields: [sponsors.leagueId], references: [leagues.id] }),
  team: one(teams, { fields: [sponsors.teamId], references: [teams.id] }),
}));

export const venuesRelations = relations(venues, ({ one }) => ({
  league: one(leagues, { fields: [venues.leagueId], references: [leagues.id] }),
}));

export const packagesRelations = relations(packages, ({ one, many }) => ({
  ownerLeague: one(leagues, { fields: [packages.ownerLeagueId], references: [leagues.id] }),
  leagues: many(packageLeagues),
  prices: many(packagePrices),
  purchases: many(purchases),
}));

export const packageLeaguesRelations = relations(packageLeagues, ({ one }) => ({
  package: one(packages, { fields: [packageLeagues.packageId], references: [packages.id] }),
  league: one(leagues, { fields: [packageLeagues.leagueId], references: [leagues.id] }),
}));

export const packagePricesRelations = relations(packagePrices, ({ one }) => ({
  package: one(packages, { fields: [packagePrices.packageId], references: [packages.id] }),
}));

export const purchasesRelations = relations(purchases, ({ one }) => ({
  user: one(users, { fields: [purchases.userId], references: [users.id] }),
  package: one(packages, { fields: [purchases.packageId], references: [packages.id] }),
  price: one(packagePrices, { fields: [purchases.priceId], references: [packagePrices.id] }),
  league: one(leagues, { fields: [purchases.leagueId], references: [leagues.id] }),
  game: one(games, { fields: [purchases.gameId], references: [games.id] }),
}));

export const camerasRelations = relations(cameras, ({ one, many }) => ({
  league: one(leagues, { fields: [cameras.leagueId], references: [leagues.id] }),
  venue: one(venues, { fields: [cameras.venueId], references: [venues.id] }),
  videos: many(videos),
}));

export const videosRelations = relations(videos, ({ one }) => ({
  camera: one(cameras, { fields: [videos.cameraId], references: [cameras.id] }),
  game: one(games, { fields: [videos.gameId], references: [games.id] }),
}));

export const teamFollowsRelations = relations(teamFollows, ({ one }) => ({
  user: one(users, { fields: [teamFollows.userId], references: [users.id] }),
  team: one(teams, { fields: [teamFollows.teamId], references: [teams.id] }),
}));
