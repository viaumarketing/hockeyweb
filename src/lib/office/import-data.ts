// What the import actions send back to their preview (ImportPreview.tsx): plain rows to show.
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { venues } from '@/db/schema';

export interface ScheduleImportData {
  rows: {
    line: number;
    ok: boolean;
    date: string | null;
    time: string | null;
    home: string;
    away: string;
    venue: string;
    type: string;
    number: string | null;
    problems: string[];
    warnings: string[];
  }[];
  ok: number;
}

export interface HomeDatesImportData {
  rows: {
    line: number;
    team: string;
    date: string | null;
    time: string | null;
    venue: string | null;
    opponent: string | null;
    notes: string | null;
    problems: string[];
  }[];
  ok: number;
}

/** The league's venue names by id. */
export async function venueNames(leagueId: number): Promise<Map<number, string>> {
  const rows = await db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, leagueId));
  return new Map(rows.map(v => [v.id, v.name]));
}
