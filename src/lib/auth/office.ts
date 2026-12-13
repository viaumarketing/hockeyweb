// The leagues a person can open in the league office (for menus and switchers).
import { asc, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { leagues } from '@/db/schema';
import { isPlatformAdmin, type Viewer } from './permissions';

export async function officeLeaguesFor(viewer: Viewer | null): Promise<{ id: number; slug: string; name: string }[]> {
  if (!viewer) return [];
  const cols = { id: leagues.id, slug: leagues.slug, name: leagues.name };
  if (isPlatformAdmin(viewer)) return db.select(cols).from(leagues).orderBy(asc(leagues.sortOrder), asc(leagues.name)).limit(50);
  const ids = [...new Set(viewer.memberships.map(m => m.leagueId))];
  if (!ids.length) return [];
  return db.select(cols).from(leagues).where(inArray(leagues.id, ids)).orderBy(asc(leagues.name));
}
