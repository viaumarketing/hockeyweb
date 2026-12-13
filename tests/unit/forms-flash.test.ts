import { describe, expect, it } from 'vitest';
import { withFlash } from '@/lib/forms';

describe('withFlash', () => {
  it('puts the message in the query, keeping what is there and the #section last', () => {
    expect(withFlash('/office/l/teams', { ok: 'Saved.' })).toBe('/office/l/teams?ok=Saved.');
    expect(withFlash('/office/l/teams?season=3', { err: 'No.' })).toBe('/office/l/teams?season=3&err=No.');
    expect(withFlash('/office/l/teams/5#staff', { ok: 'Ann added.' })).toBe('/office/l/teams/5?ok=Ann+added.#staff');
    expect(withFlash('/office/l/roster?season=2#add', { err: 'Check it.' })).toBe('/office/l/roster?season=2&err=Check+it.#add');
    expect(withFlash('/office/l#top', {})).toBe('/office/l#top');
  });
});
