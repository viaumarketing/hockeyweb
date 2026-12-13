// A whole V1 league, imported and compared with V1's own numbers: rows per table, goals per team,
// the standings and every skater's goals and assists.
//
// It needs a real V1 database, so it runs only when V1_SAMPLE_DB names one:
//   V1_SAMPLE_DB=/path/to/league.db npx vitest run tests/integration/import-v1-sample.test.ts
// The file is copied first (with its -wal and -shm files): the original is never opened.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../helpers/db';

const SAMPLE = process.env.V1_SAMPLE_DB || '';
const ok = !!SAMPLE && fs.existsSync(SAMPLE) && (await dbAvailable());

describe.skipIf(!ok)('importing a whole V1 league', async () => {
  const { pool } = await import('@/db');
  const { importV1 } = await import('@/lib/import-v1/importer');
  const { getLeagueBySlug, listSeasons } = await import('@/lib/leagues');
  const { standingsFor, skaterStatsFor } = await import('@/lib/hockey/queries');
  const { DatabaseSync: Sqlite } = await import('node:sqlite');

  let dir = '';
  let v1: DatabaseSync;
  let leagueId = 0;
  const all = <T>(q: string, ...p: (string | number)[]) => v1.prepare(q).all(...p) as T[];
  const v2 = async <T>(q: string, p: unknown[] = []) => (await pool.query(q, p)).rows as T[];
  const n = (q: string) => Number((v1.prepare(q).get() as { n: number }).n);

  beforeAll(async () => {
    await truncateAll();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-v1-sample-'));
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(SAMPLE + ext)) fs.copyFileSync(SAMPLE + ext, path.join(dir, `league.db${ext}`));
    }
    const uploads = path.join(path.dirname(SAMPLE), 'uploads');
    const r = await importV1({ dbPath: path.join(dir, 'league.db'), uploadsDir: fs.existsSync(uploads) ? uploads : null, slug: 'sample' });
    leagueId = r.leagueId;
    v1 = new Sqlite(path.join(dir, 'league.db'), { readOnly: true });
  }, 300_000);

  afterAll(() => {
    v1?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('writes every row V1 had', async () => {
    const tables: [v1: string, v2: string][] = [
      ['seasons', 'seasons'], ['divisions', 'divisions'], ['teams', 'teams'], ['players', 'players'], ['roster', 'roster_entries'],
      ['games', 'games'], ['game_events', 'game_events'], ['game_lineups', 'game_lineups'], ['game_player_stats', 'game_player_stats'],
      ['game_shots', 'game_shots'], ['news', 'news'], ['sponsors', 'sponsors'], ['officials', 'officials'],
    ];
    const has = new Set(all<{ name: string }>("select name from sqlite_master where type = 'table'").map(t => t.name));
    for (const [a, b] of tables) {
      if (!has.has(a)) continue;
      const [{ count }] = await v2<{ count: number }>(
        b === 'game_lineups' || b === 'game_player_stats' || b === 'game_shots'
          ? `select count(*)::int count from ${b} x join games g on g.id = x.game_id where g.league_id = $1`
          : `select count(*)::int count from ${b} where league_id = $1`, [leagueId]);
      expect([b, count]).toEqual([b, n(`select count(*) n from ${a}`)]);
    }
    const [{ count: onIce }] = await v2<{ count: number }>(`select count(*)::int count from goal_on_ice o join game_events e on e.id = o.event_id where e.league_id = $1`, [leagueId]);
    expect(onIce).toBe(n('select count(*) n from goal_onice'));
  });

  it('gives every team the same goals, events and scores', async () => {
    const v1Goals = Object.fromEntries(all<{ slug: string; n: number }>(
      `select t.slug, count(*) n from game_events e join teams t on t.id = e.team_id where e.type = 'goal' group by t.slug`).map(r => [r.slug, r.n]));
    const v2Goals = Object.fromEntries((await v2<{ slug: string; n: number }>(
      `select t.slug, count(*)::int n from game_events e join teams t on t.id = e.team_id where e.league_id = $1 and e.type = 'goal' group by t.slug`, [leagueId])).map(r => [r.slug, r.n]));
    expect(v2Goals).toEqual(v1Goals);
    expect(Object.keys(v2Goals).length).toBeGreaterThan(1);

    const byType = (rows: { type: string; n: number }[]) => Object.fromEntries(rows.map(r => [r.type, Number(r.n)]));
    expect(byType(await v2(`select type, count(*)::int n from game_events where league_id = $1 group by type`, [leagueId])))
      .toEqual(byType(all(`select type, count(*) n from game_events group by type`)));

    // the final score of every game, by its date and teams
    const key = (r: { date: string; h: string; a: string; hs: number | null; as: number | null; status: string }) => `${r.date} ${r.h}-${r.a} ${r.hs ?? '-'}:${r.as ?? '-'} ${r.status}`;
    const v1Games = all<{ date: string; h: string; a: string; hs: number; as: number; status: string }>(
      `select g.date, h.slug h, a.slug a, g.home_score hs, g.away_score "as", g.status from games g join teams h on h.id = g.home_team_id join teams a on a.id = g.away_team_id`).map(key).sort();
    const v2Games = (await v2<{ date: string; h: string; a: string; hs: number; as: number; status: string }>(
      `select g.date::text date, h.slug h, a.slug a, g.home_score hs, g.away_score "as", g.status from games g join teams h on h.id = g.home_team_id join teams a on a.id = g.away_team_id where g.league_id = $1`, [leagueId])).map(key).sort();
    expect(v2Games).toEqual(v1Games);
  });

  it('computes the standings V1 had, season by season', async () => {
    const league = (await getLeagueBySlug('sample'))!;
    const P = league.rules.points;
    for (const s of await listSeasons(leagueId)) {
      const [v1s] = all<{ id: number }>('select id from seasons where name = ?', s.name);
      const rec = new Map<string, { gp: number; w: number; l: number; otl: number; t: number; pts: number; gf: number; ga: number }>();
      const get = (slug: string) => {
        if (!rec.has(slug)) rec.set(slug, { gp: 0, w: 0, l: 0, otl: 0, t: 0, pts: 0, gf: 0, ga: 0 });
        return rec.get(slug)!;
      };
      const games = all<{ h: string; a: string; hs: number; as: number; ft: string | null }>(`
        select h.slug h, a.slug a, g.home_score hs, g.away_score "as", g.final_type ft from games g
        join teams h on h.id = g.home_team_id join teams a on a.id = g.away_team_id
        where g.season_id = ? and g.status = 'final' and g.game_type = 'regular'`, v1s.id);
      for (const g of games) {
        const H = get(g.h), A = get(g.a);
        H.gp++; A.gp++;
        H.gf += g.hs; H.ga += g.as; A.gf += g.as; A.ga += g.hs;
        if (g.hs === g.as) {
          H.t++; A.t++; H.pts += P.tie; A.pts += P.tie;
          continue;
        }
        const [W, L] = g.hs > g.as ? [H, A] : [A, H];
        const extra = String(g.ft || '').toUpperCase();
        W.w++; W.pts += P.win;
        if (extra === 'OT') { L.otl++; L.pts += P.otl; } else if (extra === 'SO') { L.otl++; L.pts += P.sol; } else L.l++;
      }
      const st = await standingsFor(league, s.id);
      const v2rec = Object.fromEntries(st.rows.filter(r => r.gp > 0).map(r => [r.team.slug, { gp: r.gp, w: r.w, l: r.l, otl: r.otl + r.sol, t: r.t, pts: r.pts, gf: r.gf, ga: r.ga }]));
      expect([s.name, v2rec]).toEqual([s.name, Object.fromEntries(rec)]);
    }
  });

  it("credits every skater with V1's goals and assists", async () => {
    const league = (await getLeagueBySlug('sample'))!;
    for (const s of await listSeasons(leagueId)) {
      const [v1s] = all<{ id: number }>('select id from seasons where name = ?', s.name);
      // goals and assists from final regular-season games (a shootout's goals are not scoring)
      const counted = `from game_events e join games x on x.id = e.game_id where e.type = 'goal' and x.season_id = ${v1s.id}
        and x.status = 'final' and x.game_type = 'regular' and not (upper(coalesce(x.final_type, '')) = 'SO' and e.period > 4)`;
      const v1rows = all<{ name: string; g: number; a: number }>(`
        select p.first_name || ' ' || p.last_name name, sum(g) g, sum(a) a from (
          select e.player_id pid, 1 g, 0 a ${counted}
          union all select e.assist1_id, 0, 1 ${counted} and e.assist1_id is not null
          union all select e.assist2_id, 0, 1 ${counted} and e.assist2_id is not null
        ) t join players p on p.id = t.pid group by t.pid`);
      const v1list = v1rows.map(r => `${r.name} ${r.g}-${r.a}`).sort();
      const agg = new Map<number, { name: string; g: number; a: number }>();
      for (const r of await skaterStatsFor(league, s.id)) {
        const a = agg.get(r.playerId) ?? { name: `${r.player.firstName} ${r.player.lastName}`, g: 0, a: 0 };
        a.g += r.g;
        a.a += r.a;
        agg.set(r.playerId, a);
      }
      const v2list = [...agg.values()].filter(r => r.g || r.a).map(r => `${r.name} ${r.g}-${r.a}`).sort();
      expect([s.name, v2list]).toEqual([s.name, v1list]);
    }
  });
});
