// Spiideo cameras. A Spiideo camera films the games at its rink by itself; its broadcasts are made
// in the Spiideo Play web app, which can send a broadcast on to another platform over RTMP (a server
// address and a stream key) or SRT (Spiideo calls, the destination listens). Spiideo has no public
// API, so nothing here talks to it: the destination is the camera's own live input (cameras.ingest),
// and what arrives there during a game at the camera's rink becomes that game's live video and
// replay, as with any camera (state.ts). What the office needs to set it up lives here: the SRT
// address taken apart, the output's name, when a broadcast goes live, and the season's broadcasts as
// a spreadsheet (to copy into "Add multiple broadcasts" in Spiideo Play, or to schedule them one by
// one). Pure, tested on its own (tests/unit/spiideo.test.ts); the queries are in spiideo-office.ts.
import type { CameraIngest } from '@/db/schema/types';
import { addDays, isIsoDay, localParts } from '@/lib/dates';
import { toCsv } from '@/lib/office/csv';
import { MIN, puckDrop } from './match';

/** How long before the start a game's broadcast goes live: fans see the warm-up. */
export const GO_LIVE_MINUTES = 10;

// ---------------------------------------------------------------------------------------------
// SRT: Spiideo is the caller, the camera's live input the listener
// ---------------------------------------------------------------------------------------------

export interface SrtSettings {
  /** srt://host:port, without its settings */
  address: string;
  host: string;
  port: number | null;
  streamId: string | null;
  passphrase: string | null;
  /** any other setting the address carries (latency, mode...) */
  options: Record<string, string>;
}

const SRT_URL = /^srt:\/\/(\[[0-9a-f:.]+\]|[^\s/?#:@[\]]+)(?::(\d{1,5}))?\/?(?:\?(.*))?$/i;

/**
 * An SRT address taken apart, as an SRT output asks for it: the camera's srtUrl holds the server,
 * its port, the stream ID and the passphrase in one ("srt://live.example.com:778?streamid=…&passphrase=…").
 * Null when it isn't an SRT address.
 */
export function parseSrtUrl(url: string | null | undefined): SrtSettings | null {
  const m = SRT_URL.exec(String(url ?? '').trim());
  if (!m) return null;
  const port = m[2] ? Number(m[2]) : null;
  if (port !== null && (port < 1 || port > 65_535)) return null;
  const out: SrtSettings = { address: `srt://${m[1]}${port ? `:${port}` : ''}`, host: m[1], port, streamId: null, passphrase: null, options: {} };
  // written by URLSearchParams (cloudflare.ts ingestFrom), so read the same way; '#' is part of a value here
  for (const [k, v] of new URLSearchParams(m[3] ?? '')) {
    const key = k.toLowerCase();
    if (key === 'streamid') out.streamId ??= v || null;
    else if (key === 'passphrase') out.passphrase ??= v || null;
    else if (k) out.options[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The output and the broadcasts
// ---------------------------------------------------------------------------------------------

/** The output's name in Spiideo Play: "Sportnex – North Arena" (the camera's name when it has no rink). */
export function outputName(platform: string, venue: string | null | undefined, camera: string): string {
  const who = platform.trim() || 'Sportnex';
  const where = (venue || camera || '').trim();
  return where ? `${who} – ${where}` : who;
}

/** When a game's broadcast goes live: `minutes` before the start (ms). A game without a time is taken to start at 7 PM. */
export function goLiveAt(g: { date: string; time: string | null; startsAt?: Date | null }, tz: string, minutes = GO_LIVE_MINUTES): number {
  return puckDrop({ startsAt: g.startsAt ?? null, date: g.date, time: g.time }, tz) - minutes * MIN;
}

/** The local day and clock time a game's broadcast goes live ('2026-12-19', '18:50'). */
export function goLiveLocal(g: { date: string; time: string | null; startsAt?: Date | null }, tz: string, minutes = GO_LIVE_MINUTES): { date: string; time: string } {
  return localParts(goLiveAt(g, tz, minutes), tz);
}

/** A game's page on the league site. */
export const gameLink = (site: string, id: number): string => `${site.replace(/\/+$/, '')}/games/${id}`;

// ---------------------------------------------------------------------------------------------
// The season schedule, as a spreadsheet
// ---------------------------------------------------------------------------------------------

export interface ScheduleGame {
  id: number;
  date: string;
  /** the local start ('19:30' or '19:30:00'); null while it isn't set */
  time: string | null;
  status: string;
  autoCancelled?: boolean;
  gameNumber: string | null;
  /** the teams' full names */
  home: string;
  away: string;
  venue: string;
}

export interface ScheduleSetup {
  /** the league's time zone */
  timezone: string;
  /** the output's name in Spiideo Play */
  output: string;
  /** the league site's address: a game's page is <site>/games/<id> */
  site: string;
  /** where Spiideo sends the broadcast (empty columns until the camera is connected) */
  ingest: CameraIngest | null;
  goLiveMinutes?: number;
}

export const SCHEDULE_COLUMNS = [
  'Broadcast title', 'Date', 'Start time', 'Time zone', 'Go live (minutes before)', 'Home team', 'Away team', 'Venue',
  'Game number', 'Game page', 'Output name', 'RTMP server', 'Stream key', 'SRT address',
] as const;

/** The games that get a broadcast: still to be played (cancelled, postponed and unneeded ones left out), in order. */
export function broadcastGames<T extends ScheduleGame>(list: T[]): T[] {
  return list
    .filter(g => g.status === 'scheduled' && !g.autoCancelled)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? '99').localeCompare(b.time ?? '99') || a.id - b.id);
}

/** One line per broadcast, in the order of SCHEDULE_COLUMNS. */
export function scheduleRows(list: ScheduleGame[], s: ScheduleSetup): string[][] {
  const minutes = String(s.goLiveMinutes ?? GO_LIVE_MINUTES);
  return broadcastGames(list).map(g => [
    `${g.away} at ${g.home}`, g.date, g.time ? g.time.slice(0, 5) : '', s.timezone, minutes, g.home, g.away, g.venue,
    g.gameNumber ?? '', gameLink(s.site, g.id), s.output, s.ingest?.rtmpsUrl ?? '', s.ingest?.streamKey ?? '', s.ingest?.srtUrl ?? '',
  ]);
}

/** The file: comma-separated, with a byte-order mark so Excel reads it as UTF-8 (accents, the dash in the output's name). */
export function scheduleCsv(list: ScheduleGame[], s: ScheduleSetup): string {
  return `﻿${toCsv([...SCHEDULE_COLUMNS], scheduleRows(list, s))}`;
}

/** A real calendar day ('2027-02-30' is not one), as typed in the form or the address. */
const isDay = (v: unknown): v is string => isIsoDay(v) && addDays(v as string, 0) === v;

/** The longest range one file covers: a season and a half. */
export const MAX_RANGE_DAYS = 548;

/**
 * The days the file covers: from today, or a later day chosen (games already played can't get a
 * broadcast), to the day chosen, else to the end of the season (`seasonEnd`), else six months on.
 */
export function scheduleRange(q: { from?: string | null; to?: string | null }, today: string, seasonEnd: string | null): { from: string; to: string } {
  const from = isDay(q.from) && q.from > today ? q.from : today;
  let to = isDay(q.to) ? q.to : seasonEnd && isDay(seasonEnd) && seasonEnd >= from ? seasonEnd : addDays(from, 182);
  if (to < from) to = from;
  const last = addDays(from, MAX_RANGE_DAYS);
  return { from, to: to > last ? last : to };
}
