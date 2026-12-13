// How much watch time one report from the player is credited with.
import { describe, expect, it } from 'vitest';
import { creditFor, PING_MAX_SEC, PING_SLACK_SEC, VIEW_ID_RE } from '@/lib/video/views';

describe('creditFor', () => {
  const now = Date.UTC(2026, 11, 13, 20, 0, 0);

  it('credits what a first report claims, up to a minute', () => {
    expect(creditFor(30, null, now)).toBe(30);
    expect(creditFor(60, null, now)).toBe(60);
    expect(creditFor(3600, null, now)).toBe(PING_MAX_SEC);
  });

  it('never more than the time since the last report (plus a little slack)', () => {
    expect(creditFor(30, now - 30_000, now)).toBe(30);
    expect(creditFor(30, now - 10_000, now)).toBe(10 + PING_SLACK_SEC);
    expect(creditFor(60, now - 1_000, now)).toBe(1 + PING_SLACK_SEC);
    expect(creditFor(60, now, now)).toBe(PING_SLACK_SEC);
  });

  it('never more than a minute, however long since the last report', () => {
    expect(creditFor(60, now - 3600_000, now)).toBe(60);
    expect(creditFor(600, now - 3600_000, now)).toBe(60);
  });

  it('nothing for nonsense', () => {
    expect(creditFor(-20, null, now)).toBe(0);
    expect(creditFor(Number.NaN, null, now)).toBe(0);
    expect(creditFor(Number('x'), now - 30_000, now)).toBe(0);
    // a clock that went backwards
    expect(creditFor(30, now + 60_000, now)).toBe(PING_SLACK_SEC);
  });

  it('whole seconds only', () => {
    expect(creditFor(29.9, null, now)).toBe(29);
  });
});

describe('view ids', () => {
  it('are random url-safe strings made by the player', () => {
    expect(VIEW_ID_RE.test('3f2a9c1e0b7d4e6f8a9b0c1d2e3f4a5b')).toBe(true);
    expect(VIEW_ID_RE.test('short')).toBe(false);
    expect(VIEW_ID_RE.test("x'; drop table video_views; --xxxxxxxx")).toBe(false);
    expect(VIEW_ID_RE.test('a'.repeat(65))).toBe(false);
  });
});
