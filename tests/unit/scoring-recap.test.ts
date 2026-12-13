// The site's own recap writer: headline, summary and story from the facts of a game.
import { describe, expect, it } from 'vitest';
import { periodName, type RecapFacts, type RecapGoal, type RecapPlayer, writeRecap } from '@/lib/scoring/recap/write';

const P = (id: number, first: string, last: string): RecapPlayer => ({ id, name: `${first} ${last}`, last });
const smith = P(1, 'Alex', 'Smith');
const jones = P(2, 'Sam', 'Jones');
const brown = P(3, 'Riley', 'Brown');
const lee = P(4, 'Jordan', 'Lee');
const hGoalie = P(30, 'Casey', 'Nguyen');
const aGoalie = P(35, 'Drew', 'Martin');

type G = Partial<RecapGoal> & Pick<RecapGoal, 'side' | 'period' | 'elapsed'>;
function facts(list: G[], more: Partial<RecapFacts> = {}): RecapFacts {
  const score = { home: 0, away: 0 };
  const goals = list.map(x => {
    score[x.side]++;
    return {
      time: `${Math.floor(x.elapsed / 60)}:${String(x.elapsed % 60).padStart(2, '0')}`, strength: 'EV', en: false,
      scorer: null, a1: null, a2: null, n: null, n1: null, n2: null, gwg: false, ...x, after: { ...score },
    } satisfies RecapGoal;
  });
  return {
    id: 7, type: 'regular', final: 'REG', date: '2026-12-12', time: '19:30', recent: true, venue: 'Harbour Arena', attendance: 1234,
    home: { id: 10, city: 'Hometown', name: 'Hawks', abbr: 'HOM' }, away: { id: 20, city: 'Awayville', name: 'Lightning', abbr: 'AWY' },
    score: more.score ?? score, shots: { home: 31, away: 24 }, pp: { home: 3, away: 2 }, periodLen: 1200, regulation: 3,
    goals, goalies: [
      { side: 'home', player: hGoalie, sa: 24, ga: score.away, sv: 24 - score.away, decision: score.home > score.away ? 'W' : 'L', so: score.away === 0 },
      { side: 'away', player: aGoalie, sa: 31, ga: score.home, sv: 31 - score.home, decision: score.home > score.away ? 'L' : 'W', so: false },
    ],
    stars: [], shootout: null, records: null, points: { otl: 1, sol: 1, shootout: true }, series: null,
    next: { home: null, away: null }, league: 'TL', ...more,
  };
}

describe('recap writer', () => {
  it('names periods for any regulation', () => {
    expect(periodName(2)).toBe('second period');
    expect(periodName(4)).toBe('overtime');
    expect(periodName(5)).toBe('second overtime');
    expect(periodName(3, 2)).toBe('overtime');
  });

  it('writes a hat trick win: headline, summary, full names first, the tail', () => {
    const f = facts([
      { side: 'home', period: 1, elapsed: 312, scorer: smith, a1: jones, n: 4, n1: 9 },
      { side: 'away', period: 1, elapsed: 900, scorer: lee },
      { side: 'home', period: 2, elapsed: 100, scorer: smith, strength: 'PP', gwg: false },
      { side: 'home', period: 3, elapsed: 1150, scorer: smith, en: true },
    ], {
      stars: [{ rank: 1, player: smith, side: 'home', g: 3, a: 0 }, { rank: 2, player: hGoalie, side: 'home', g: 0, a: 0 }],
      records: { home: { w: 8, l: 3, otl: 1, sol: 0, t: 0 }, away: { w: 4, l: 7, otl: 2, sol: 1, t: 0 } },
      next: { home: { date: '2026-12-19', time: '19:00', home: false, opp: { id: 20, city: 'Awayville', name: 'Lightning', abbr: 'AWY' } }, away: null },
    });
    f.goals[2].gwg = true;
    const r = writeRecap(f);
    expect(r.title).toBe("Smith's hat trick leads Hawks past Lightning");
    expect(r.summary).toBe('Final: Awayville 1, Hometown 3. Smith has a hat trick.');
    expect(r.story.startsWith('Alex Smith had a hat trick as the Hometown Hawks')).toBe(true);
    expect(r.story).toContain('Saturday night');
    expect(r.story).toContain('Smith opened the scoring 5:12 into the first period');
    expect(r.story).toContain('The win moved the Hawks to 8-3-1-0. The Lightning fell to 4-7-2-1.');
    expect(r.story).toContain('On the power play, the Hawks went 1-for-3 and the Lightning went 0-for-2.');
    expect(r.tail).toContain('**Three stars**\n\n1. Alex Smith, Hometown (three goals)\n2. Casey Nguyen, Hometown (23 saves)');
    expect(r.tail).toContain('**Up next:** Hawks: Sat, Dec 19, 7:00 PM, at Awayville');
    expect(r.tail).toContain('- HOM: Alex Smith (4), from Sam Jones (9), 5:12');
    expect(r.tail).toContain('- HOM: Alex Smith, unassisted, 19:10 (EN)');
    expect(r.tail).toContain('Venue: Harbour Arena · Attendance: 1,234');
    expect(r.body).toBe(`${r.story}\n\n${r.tail}`);
    // no markdown links: the site links the story to its game itself (news.gameId)
    expect(r.body).not.toMatch(/\]\(/);
  });

  it('writes an overtime winner and the tying goal that forced it', () => {
    const r = writeRecap(facts([
      { side: 'home', period: 1, elapsed: 600, scorer: jones },
      { side: 'away', period: 3, elapsed: 1170, scorer: lee },
      { side: 'away', period: 4, elapsed: 133, scorer: brown },
    ], { final: 'OT' }));
    expect(r.title).toBe("Brown's overtime goal lifts Lightning past Hawks");
    expect(r.summary).toBe('Final/OT: Awayville 2, Hometown 1. Brown wins it 2:13 into overtime, Martin makes 30 saves.');
    expect(r.story).toContain('Riley Brown scored 2:13 into overtime to give the Awayville Lightning a 2-1 win over the Hometown Hawks');
    expect(r.story).toContain('Jordan Lee tied it 1-1 with 30 seconds left in the third period to force overtime.');
    expect(r.tail).toContain('**Overtime**');
  });

  it('writes a shootout, with the shooter who decided it', () => {
    const r = writeRecap(facts([
      { side: 'home', period: 2, elapsed: 400, scorer: jones },
      { side: 'away', period: 3, elapsed: 700, scorer: lee },
    ], { final: 'SO', score: { home: 2, away: 1 }, shootout: { home: 2, away: 1, decider: smith } }));
    expect(r.title).toBe('Hawks win shootout over Lightning, 2-1');
    expect(r.summary).toContain('Smith scores the shootout winner');
    expect(r.story).toContain('Alex Smith scored the deciding goal as the Hawks won the shootout 2-1.');
    expect(r.tail).toContain('**Shootout**\n\nHometown won the shootout 2-1: Alex Smith scored the winner.');
  });

  it('writes a shutout, a tie and a two-period league', () => {
    const shut = writeRecap(facts([{ side: 'home', period: 2, elapsed: 50, scorer: jones, gwg: true }]));
    expect(shut.title).toBe('Nguyen blanks Lightning as Hawks win 1-0');
    expect(shut.story).toContain('Casey Nguyen made 24 saves for the shutout');
    expect(shut.story).toContain('After a scoreless first period, Sam Jones opened the scoring');

    const tie = writeRecap(facts([{ side: 'home', period: 1, elapsed: 50 }, { side: 'away', period: 2, elapsed: 50 }]));
    expect(tie.title).toBe('Lightning and Hawks tie 1-1');
    expect(tie.story.startsWith('The Awayville Lightning and the Hometown Hawks played to a 1-1 tie Saturday night.')).toBe(true);

    const two = writeRecap(facts([{ side: 'away', period: 3, elapsed: 70, scorer: lee }], { final: 'OT', regulation: 2 }));
    expect(two.title).toBe("Lee's overtime goal lifts Lightning past Hawks");
    expect(two.tail).toContain('**First period**');
    expect(two.tail).not.toContain('**Third period**');
  });

  it('dates an old game and names twins in full', () => {
    const twin = P(9, 'Max', 'Smith');
    const r = writeRecap(facts([
      { side: 'home', period: 1, elapsed: 60, scorer: smith },
      { side: 'away', period: 1, elapsed: 70, scorer: twin },
      { side: 'home', period: 2, elapsed: 80, scorer: smith, gwg: true },
    ], { recent: false }));
    expect(r.story).toContain('on Dec. 12');
    expect(r.title).toBe('Alex Smith scores twice as Hawks beat Lightning 2-1');
    expect(r.story).toContain('Alex Smith opened the scoring');
    expect(r.story.replace(/(Alex|Max) Smith/g, '')).not.toContain('Smith');
  });
});
