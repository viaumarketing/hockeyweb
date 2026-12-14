// What a league adds to its own site: pages, menu links and photo albums. A teamId: a team site's.
import { boolean, date, index, integer, pgTable, primaryKey, text, unique, uniqueIndex } from 'drizzle-orm/pg-core';
import { createdAt, id, ts, updatedAt } from './_helpers';
import { leagues } from './leagues';
import { games, players, teams } from './hockey';
import { users } from './platform';

const leagueRef = () => integer().notNull().references(() => leagues.id, { onDelete: 'cascade' });

/**
 * A page the league writes (tickets, contact, code of conduct...), at /<league>/p/<slug> (a team
 * site's: /p/<slug> on the team site). body: Markdown, like news stories. titleFr and bodyFr: the
 * French page, for a league with both languages. menu: listed in the site's menu.
 */
export const sitePages = pgTable('site_pages', {
  id: id(),
  leagueId: leagueRef(),
  teamId: integer().references(() => teams.id, { onDelete: 'cascade' }),
  slug: text().notNull(),
  title: text().notNull(),
  body: text().notNull().default(''),
  titleFr: text(),
  bodyFr: text(),
  menu: boolean().notNull().default(true),
  sortOrder: integer().notNull().default(0),
  status: text().notNull().default('draft'), // draft | published
  updatedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [unique('site_pages_slug_uq').on(t.leagueId, t.teamId, t.slug).nullsNotDistinct()]);

/** A link in the site's menu to anywhere (the ticket seller, the store). */
export const siteLinks = pgTable('site_links', {
  id: id(),
  leagueId: leagueRef(),
  teamId: integer().references(() => teams.id, { onDelete: 'cascade' }),
  label: text().notNull(),
  labelFr: text(),
  url: text().notNull(),
  sortOrder: integer().notNull().default(0),
  createdAt: createdAt(),
}, t => [index('site_links_league_idx').on(t.leagueId)]);

/** A photo album, for a game or any day; shown once published. coverPhotoId: one of its photos. */
export const photoAlbums = pgTable('photo_albums', {
  id: id(),
  leagueId: leagueRef(),
  teamId: integer().references(() => teams.id, { onDelete: 'set null' }),
  gameId: integer().references(() => games.id, { onDelete: 'set null' }),
  slug: text().notNull(),
  title: text().notNull(),
  description: text(),
  takenOn: date(),
  photographer: text(),
  coverPhotoId: integer(),
  status: text().notNull().default('draft'), // draft | published
  publishedAt: ts(),
  createdBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  uniqueIndex('photo_albums_slug_uq').on(t.leagueId, t.slug),
  index('photo_albums_game_idx').on(t.gameId),
  index('photo_albums_league_idx').on(t.leagueId, t.takenOn),
]);

/**
 * A photo in an album. key: the picture, at most 2400 px on its long side; thumbKey: a copy about
 * 640 px wide for grids (empty: show key). Both in the file store.
 */
export const photos = pgTable('photos', {
  id: id(),
  leagueId: leagueRef(),
  albumId: integer().notNull().references(() => photoAlbums.id, { onDelete: 'cascade' }),
  key: text().notNull(),
  thumbKey: text(),
  width: integer(),
  height: integer(),
  size: integer().notNull().default(0),
  contentType: text().notNull().default('image/jpeg'),
  caption: text(),
  sortOrder: integer().notNull().default(0),
  uploadedBy: integer().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
}, t => [index('photos_album_idx').on(t.albumId, t.sortOrder)]);

/** The players in a photo: their player pages show it. */
export const photoTags = pgTable('photo_tags', {
  photoId: integer().notNull().references(() => photos.id, { onDelete: 'cascade' }),
  playerId: integer().notNull().references(() => players.id, { onDelete: 'cascade' }),
}, t => [primaryKey({ columns: [t.photoId, t.playerId] }), index('photo_tags_player_idx').on(t.playerId)]);
