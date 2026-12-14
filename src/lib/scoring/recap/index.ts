// Game recaps. When a game goes final, the site writes a news story about it from the game sheet
// (write.ts, or Claude: claude.ts) and posts it as the league asks (settings.recaps.mode: a draft
// for the office to publish, published at once, or off). While the story is as the site wrote it,
// the site keeps it right when the game sheet is corrected; once someone edits it, it is theirs and
// the site leaves it alone. A recap the office deleted is not written again, and a game that
// already has a recap story of the office's own gets none. A game that is postponed or cancelled
// after all loses the site's story; one reopened to fix the sheet keeps it until it is final again.
import { createHash } from 'node:crypto';
import { and, eq, ne } from 'drizzle-orm';
import { db } from '@/db';
import { inTx } from '@/db/actor';
import { games, leagues, news, recaps } from '@/db/schema';
import { invalidate, scopes } from '@/lib/cache';
import { resolveSettings } from '@/lib/hockey/settings';
import type { League } from '@/lib/leagues';
import { slugify } from '@/lib/text';
import { claudeReady, claudeRecap } from './claude';
import { recapFacts } from './facts';
import { type RecapFacts, writeRecap as writeTemplate } from './write';
import { leagueHas } from '@/lib/billing/standing';
import { recapPublished } from '@/lib/social/hooks';

export type { RecapFacts } from './write';
export { writeTemplate };

const sha = (s: string) => createHash('sha1').update(s).digest('hex');
const norm = (v: unknown) => String(v ?? '').replace(/\r\n?/g, '\n').trim();

/** What the site wrote: a story that no longer matches has been edited (line ends aside). */
export function storyHash(n: { title: string | null; summary: string | null; body: string | null; imageKey: string | null }): string {
  return sha(JSON.stringify([norm(n.title), norm(n.summary), norm(n.body), norm(n.imageKey)]));
}

// the same value gives the same hash after a trip through jsonb (which reorders keys)
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).filter(k => (v as Record<string, unknown>)[k] !== undefined).sort()
      .map(k => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}
export const factsHash = (f: unknown) => sha(stable(f));

export type RecapOutcome =
  | 'written' | 'updated' // saved
  | 'same' // nothing changed
  | 'edited' // the story is someone's own now
  | 'deleted' // the office deleted it
  | 'exists' // the game has a recap story the site did not write
  | 'off' // the league writes no recaps
  | 'changed' // the game changed while Claude was writing: the next run writes it
  | 'withdrawn' // the game was not played after all
  | 'none'; // not final, or no recap to keep up

// read here rather than with getLeagueById: the worker runs this outside a Next request
async function leagueById(id: number): Promise<League | null> {
  const [row] = await db.select().from(leagues).where(eq(leagues.id, id)).limit(1);
  return row ? { ...row, rules: resolveSettings(row.settings) } : null;
}

type RecapRow = typeof recaps.$inferSelect;
type NewsRow = typeof news.$inferSelect;
interface Prepared {
  league: League;
  f: RecapFacts;
  fh: string;
  r: RecapRow | null;
  n: NewsRow | null;
  madeAt: Date;
}

async function prepare(gameId: number, o: { create?: boolean; force?: boolean }): Promise<Prepared | RecapOutcome> {
  const [g] = await db.select({ id: games.id, status: games.status, leagueId: games.leagueId }).from(games).where(eq(games.id, gameId)).limit(1);
  if (!g) return 'none';
  const [r] = await db.select().from(recaps).where(eq(recaps.gameId, gameId)).limit(1);
  if (g.status !== 'final') {
    if (r && g.status !== 'live') return (await withdrawRecap(gameId)) ? 'withdrawn' : 'edited';
    return 'none';
  }
  const league = await leagueById(g.leagueId);
  if (!league) return 'none';
  if (!o.force) {
    if (!r) {
      if (!o.create) return 'none';
      if (league.rules.recaps.mode === 'off') return 'off';
      const [own] = await db.select({ id: news.id }).from(news)
        .where(and(eq(news.leagueId, league.id), eq(news.gameId, gameId), eq(news.kind, 'recap'))).limit(1);
      if (own) return 'exists';
    } else if (!r.newsId) return 'deleted';
  }
  const [n] = r?.newsId ? await db.select().from(news).where(eq(news.id, r.newsId)).limit(1) : [];
  const madeAt = n && r ? r.madeAt : new Date();
  const f = await recapFacts(league, gameId, madeAt.getTime());
  if (!f) return 'none';
  const fh = factsHash(f);
  if (!o.force && n && r) {
    if (storyHash(n) !== r.hash) return 'edited';
    if (factsHash(r.facts) === fh) return 'same';
  }
  return { league, f, fh, r: r ?? null, n: n ?? null, madeAt };
}

async function save(gameId: number, p: Prepared, text: { title: string; summary: string; body: string }, writer: 'template' | 'claude', note: string | null): Promise<RecapOutcome> {
  const fields = { title: norm(text.title).slice(0, 200), summary: norm(text.summary).slice(0, 400) || null, body: norm(text.body) };
  const publish = p.league.rules.recaps.mode === 'publish';
  const outcome = await inTx(async tx => {
    // one writer at a time for a game
    await tx.select({ id: games.id }).from(games).where(eq(games.id, gameId)).for('update');
    let newsId: number;
    let imageKey: string | null = null;
    const [current] = p.n ? await tx.select().from(news).where(eq(news.id, p.n.id)).limit(1) : [];
    if (current) {
      await tx.update(news).set(fields).where(eq(news.id, current.id));
      newsId = current.id;
      imageKey = current.imageKey;
    } else {
      const base = slugify(fields.title) || `game-${gameId}`;
      let slug = base;
      for (const candidate of [base, `${base}-${p.f.date}`, `${base}-${gameId}`, `game-${gameId}-recap`]) {
        slug = candidate;
        const [taken] = await tx.select({ id: news.id }).from(news).where(and(eq(news.leagueId, p.league.id), eq(news.slug, candidate))).limit(1);
        if (!taken) break;
      }
      const [row] = await tx.insert(news).values({
        ...fields, leagueId: p.league.id, gameId, slug, kind: 'recap', author: `${p.league.shortName || p.league.name} staff`,
        featured: false, status: publish ? 'published' : 'draft', publishedAt: publish ? new Date() : null,
      }).returning({ id: news.id });
      newsId = row.id;
    }
    const values = {
      gameId, leagueId: p.league.id, newsId, hash: storyHash({ ...fields, imageKey }), facts: p.f, writer, note,
      madeAt: p.madeAt, updatedAt: new Date(),
    };
    await tx.insert(recaps).values(values).onConflictDoUpdate({
      target: recaps.gameId,
      set: { newsId, hash: values.hash, facts: values.facts, writer, note, madeAt: values.madeAt, updatedAt: values.updatedAt },
    });
    return current ? 'updated' as const : 'written' as const;
  });
  // the league's pages that list news
  invalidate(scopes.league(p.league.id), scopes.game(gameId));
  // published at once: the league's social media accounts that post recaps post it (src/lib/social)
  if (outcome === 'written' && publish) await recapPublished(gameId);
  return outcome;
}

/**
 * Write or refresh a game's recap. create: write one if the game has none (the game just went
 * final); force: write it again from the sheet, edited or not (the office asks for it).
 */
export async function writeRecap(gameId: number, o: { create?: boolean; force?: boolean } = {}): Promise<RecapOutcome> {
  const p = await prepare(gameId, o);
  if (typeof p === 'string') return p;
  const site = writeTemplate(p.f);
  if (p.league.rules.recaps.writer !== 'claude') return save(gameId, p, site, 'template', null);
  if (!(await leagueHas(p.league.id, 'ai_recaps'))) return save(gameId, p, site, 'template', "Recaps by Claude aren't part of the league's plan.");
  if (!claudeReady()) return save(gameId, p, site, 'template', 'Claude needs an Anthropic API key: the ANTHROPIC_API_KEY variable on the server.');
  let text: { title: string; summary: string; body: string } = site;
  let writer: 'template' | 'claude' = 'template';
  let note: string | null = null;
  try {
    text = await claudeRecap(p.f, site);
    writer = 'claude';
  } catch (err) {
    note = `Claude could not write it: ${(err as Error).message}`.slice(0, 300);
  }
  // the game or the story may have changed while Claude was writing
  const again = await prepare(gameId, o);
  if (typeof again === 'string') return again;
  if (again.fh !== p.fh) return 'changed';
  return save(gameId, again, text, writer, note);
}

/** The site's story goes (the game was not played after all), unless someone has edited it. */
export async function withdrawRecap(gameId: number): Promise<boolean> {
  const [r] = await db.select().from(recaps).where(eq(recaps.gameId, gameId)).limit(1);
  if (!r) return false;
  const [n] = r.newsId ? await db.select().from(news).where(eq(news.id, r.newsId)).limit(1) : [];
  if (n && storyHash(n) !== r.hash) return false;
  await inTx(async tx => {
    if (n) await tx.delete(news).where(and(eq(news.id, n.id), ne(news.kind, 'story')));
    await tx.delete(recaps).where(eq(recaps.gameId, gameId));
  });
  invalidate(scopes.league(r.leagueId), scopes.game(gameId));
  return true;
}

/** The recap on a game's office page: the story, and whether someone has edited it. */
export async function recapInfo(gameId: number) {
  const [r] = await db.select().from(recaps).where(eq(recaps.gameId, gameId)).limit(1);
  if (!r) return null;
  const [n] = r.newsId ? await db.select().from(news).where(eq(news.id, r.newsId)).limit(1) : [];
  return { ...r, story: n ?? null, edited: !!n && storyHash(n) !== r.hash };
}
