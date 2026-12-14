// Game video: a camera at each rink streams games live (Cloudflare Stream); each broadcast is
// kept as a replay. video_views records watch time, which drives the revenue-share report for
// packages that cover several leagues.
import {
  boolean, index, integer, jsonb, pgTable, text, uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createdAt, id, ts } from './_helpers';
import type { CameraIngest } from './types';
import { leagues } from './leagues';
import { games, venues } from './hockey';
import { users } from './platform';
import { purchases } from './commerce';

export const cameras = pgTable('cameras', {
  id: id(),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  venueId: integer().references(() => venues.id, { onDelete: 'set null' }),
  name: text().notNull(),
  /** cloudflare | demo (plays a sample) | none (not connected yet) */
  provider: text().notNull().default('none'),
  /**
   * What sends the picture: spiideo (a Spiideo camera pushing its broadcast over RTMP or SRT) |
   * encoder (OBS, vMix or a hardware encoder) | phone | other; empty: not said. The office shows
   * setup steps for it.
   */
  source: text(),
  inputId: text(),
  oldInputs: text().array(),
  ingest: jsonb().$type<CameraIngest>(),
  state: text().notNull().default('off'), // on | off
  stateAt: ts(),
  checkedAt: ts(),
  error: text(),
  createdAt: createdAt(),
}, t => [index('cameras_league_idx').on(t.leagueId), uniqueIndex('cameras_input_key').on(t.provider, t.inputId)]);

export const videos = pgTable('videos', {
  id: id(),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  provider: text().notNull(),
  videoId: text().notNull(),
  cameraId: integer().references(() => cameras.id, { onDelete: 'set null' }),
  gameId: integer().references(() => games.id, { onDelete: 'set null' }),
  /** auto: matched by camera and time | office: set by hand */
  matched: text(),
  status: text().notNull(), // recording | processing | ready | error
  durationSec: integer(),
  startedAt: ts(),
  readyAt: ts(),
  hidden: boolean().notNull().default(false),
  error: text(),
  createdAt: createdAt(),
}, t => [
  uniqueIndex('videos_provider_key').on(t.provider, t.videoId),
  index('videos_game_idx').on(t.gameId),
  index('videos_camera_idx').on(t.cameraId, t.startedAt),
]);

/** One viewing: the player pings while it plays, adding to `seconds`. */
export const videoViews = pgTable('video_views', {
  id: text().primaryKey(),
  userId: integer().references(() => users.id, { onDelete: 'set null' }),
  leagueId: integer().notNull().references(() => leagues.id, { onDelete: 'cascade' }),
  gameId: integer().references(() => games.id, { onDelete: 'set null' }),
  purchaseId: integer().references(() => purchases.id, { onDelete: 'set null' }),
  kind: text().notNull(), // live | replay
  seconds: integer().notNull().default(0),
  startedAt: createdAt(),
  lastPingAt: ts().notNull().defaultNow(),
}, t => [
  index('video_views_league_idx').on(t.leagueId, t.startedAt),
  index('video_views_purchase_idx').on(t.purchaseId),
  index('video_views_user_idx').on(t.userId),
]);
