// Shot charts: where a spot sits on the drawing, the area of the ice it's in, the counts and the
// summary a screen reader reads, and the period filter.
import { describe, expect, it } from 'vitest';
import {
  areaOf, areaRows, buildMap, feetOf, mapSpot, pctText, shotSummary, tally, toDrawing, type MapSpot,
} from '@/lib/site/shot-map';

// a spot from feet: d from the end boards, w from the middle (negative: the shooter's left)
const at = (d: number, w: number) => ({ x: Math.round(1000 - d * 10), y: Math.round(500 + w / 0.085) });
const area = (d: number, w: number) => { const p = at(d, w); return areaOf(p.x, p.y); };

describe('the drawing', () => {
  it('puts the end boards at the top and the red line at the bottom, the shooter’s left on the left', () => {
    expect(toDrawing(1000, 500)).toEqual({ cx: 42.5, cy: 0 });
    expect(toDrawing(0, 0)).toEqual({ cx: 0, cy: 100 });
    expect(toDrawing(0, 1000)).toEqual({ cx: 85, cy: 100 });
    expect(toDrawing(890, 500)).toEqual({ cx: 42.5, cy: 11 }); // the goal line
  });

  it('keeps spots outside the ice on its edge', () => {
    expect(toDrawing(1200, -50)).toEqual({ cx: 0, cy: 0 });
    expect(feetOf(-10, 2000)).toEqual({ d: 100, w: 42.5 });
  });
});

describe('areas of the ice', () => {
  it('finds the slot in front of the net, out to the tops of the circles', () => {
    expect(area(15, 0)).toBe('slot');
    expect(area(11, 0)).toBe('slot'); // on the goal line, between the posts
    expect(area(40, 18)).toBe('slot');
    expect(area(35, -15)).toBe('slot'); // the inside of a circle is the slot
    expect(area(45, 0)).toBe('slot');
  });

  it('finds the outside of each faceoff circle, from the shooter’s side', () => {
    expect(area(31, -30)).toBe('left');
    expect(area(31, 30)).toBe('right');
    expect(area(20, -25)).toBe('left'); // below the dot, outside the home plate
    expect(area(31, -36.5)).toBe('left'); // near the circle's edge
    expect(area(31, -38)).toBe('other'); // just outside it
  });

  it('finds the point between the circles and the blue line', () => {
    expect(area(65, 0)).toBe('point');
    expect(area(74, -35)).toBe('point');
    expect(area(47, 10)).toBe('point');
  });

  it('puts the rest under other: behind the net, the boards, the neutral zone', () => {
    expect(area(5, 0)).toBe('other');
    expect(area(15, -40)).toBe('other');
    expect(area(90, 0)).toBe('other');
    expect(area(12, 10)).toBe('other'); // beside the net, outside the posts' lines
  });
});

const spots = (kinds: string, period = 1) => kinds.split('').map((c, i) => ({
  kind: ({ g: 'goal', s: 'shot', m: 'miss', b: 'block' } as Record<string, string>)[c], period, id: i,
}));

describe('counts', () => {
  it('counts goals as shots on goal, and gives the shooting percentage', () => {
    expect(tally(spots('ggsssmmb'))).toEqual({ attempts: 8, onGoal: 5, goals: 2, missed: 2, blocked: 1, pct: 0.4 });
    expect(tally([])).toEqual({ attempts: 0, onGoal: 0, goals: 0, missed: 0, blocked: 0, pct: null });
    expect(tally(spots('mb')).pct).toBeNull();
  });

  it('gives every area a row, in order, even an empty one', () => {
    const rows = areaRows([{ kind: 'goal', area: 'slot' }, { kind: 'shot', area: 'slot' }, { kind: 'miss', area: 'point' }]);
    expect(rows.map(r => r.area)).toEqual(['slot', 'left', 'right', 'point', 'other']);
    expect(rows[0]).toMatchObject({ label: 'Slot', attempts: 2, onGoal: 2, goals: 1, pct: 0.5 });
    expect(rows[1]).toMatchObject({ label: 'Left circle', attempts: 0, pct: null });
    expect(rows[3]).toMatchObject({ attempts: 1, missed: 1, onGoal: 0 });
  });

  it('writes percentages with one decimal', () => {
    expect(pctText(1 / 6)).toBe('16.7%');
    expect(pctText(null)).toBe('–');
  });
});

describe('the summary', () => {
  it('says what the dots show', () => {
    const list = [
      { kind: 'goal', area: 'slot' as const }, { kind: 'shot', area: 'slot' as const }, { kind: 'shot', area: 'point' as const },
      { kind: 'miss', area: 'left' as const }, { kind: 'block', area: 'slot' as const },
    ];
    const t = tally(list);
    expect(shotSummary(t, areaRows(list))).toBe(
      '5 shot attempts: 1 goal, 2 other shots on goal, 1 missed the net and 1 blocked. 1 of 3 shots on goal went in (33.3%). Most came from the slot (3).',
    );
    expect(shotSummary(t, areaRows(list), 'in the 2nd period')).toMatch(/^5 shot attempts in the 2nd period: /);
  });

  it('names no area when two tie, and says when there were none', () => {
    const list = [{ kind: 'miss', area: 'left' as const }, { kind: 'miss', area: 'right' as const }];
    expect(shotSummary(tally(list), areaRows(list))).toBe('2 shot attempts: 0 goals, 0 other shots on goal, 2 missed the net and 0 blocked.');
    expect(shotSummary(tally([]), areaRows([]), 'in overtime')).toBe('No shot attempts recorded in overtime.');
  });
});

describe('the map', () => {
  const spot = (id: number, period: number, kind: string, d = 20, w = 0): MapSpot => mapSpot({ id, teamId: 1, playerId: null, period, elapsed: null, ...at(d, w), kind }, '', null);

  it('reads a saved spot, with an unknown kind as a shot', () => {
    const s = mapSpot({ id: 7, teamId: 1, playerId: 3, period: 2, elapsed: 65, x: 850, y: 500, kind: 'odd' }, '2nd 1:05', 'A. Player');
    expect(s).toEqual({ id: 7, cx: 42.5, cy: 15, kind: 'shot', area: 'slot', period: 2, when: '2nd 1:05', who: 'A. Player' });
  });

  it('filters by period when the spots cover two or more', () => {
    const m = buildMap([
      { key: 'a', title: 'Away', spots: [spot(1, 1, 'goal'), spot(2, 2, 'miss')] },
      { key: 'h', title: 'Home', spots: [spot(3, 4, 'shot')] },
    ], 3);
    expect(m.filters).toEqual([{ key: 'all', label: 'All' }, { key: '1', label: '1st' }, { key: '2', label: '2nd' }, { key: '4', label: 'OT' }]);
    expect(Object.keys(m.sides[0].views).sort()).toEqual(['1', '2', '4', 'all']);
    expect(m.sides[0].views.all.tally.attempts).toBe(2);
    expect(m.sides[0].views['2'].summary).toMatch(/in the 2nd period/);
    expect(m.sides[1].views['4'].summary).toBe('1 shot attempt in overtime: 0 goals, 1 other shot on goal, 0 missed the net and 0 blocked. 0 of 1 shot on goal went in (0.0%). Most came from the slot (1).');
    expect(m.sides[1].views['1'].summary).toBe('No shot attempts recorded in the 1st period.');
  });

  it('has nothing to filter with one period, or for a season map', () => {
    expect(buildMap([{ key: 'a', title: 'Away', spots: [spot(1, 2, 'goal'), spot(2, 2, 'shot')] }], 3).filters).toEqual([]);
    const season = buildMap([{ key: 's', title: '2026', spots: [spot(1, 1, 'goal'), spot(2, 3, 'shot')] }], null);
    expect(season.filters).toEqual([]);
    expect(Object.keys(season.sides[0].views)).toEqual(['all']);
  });
});
