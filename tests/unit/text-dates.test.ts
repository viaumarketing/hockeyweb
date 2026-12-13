import { describe, expect, it } from 'vitest';
import { addDays, formatTime, parseLooseDay, todayIn, zonedToUtc } from '@/lib/dates';
import { clockRemainingMs, mmss, parseMMSS, periodLabel, statusText } from '@/lib/hockey/format';
import { formatMoney, parseMoney } from '@/lib/money';
import { plainText, renderMarkdown } from '@/lib/markdown';
import { sniffImage } from '@/lib/storage';
import { cleanUrl, slugify } from '@/lib/text';

describe('text', () => {
  it('makes slugs', () => {
    expect(slugify('Saint-Jérôme Panthers!')).toBe('saint-jerome-panthers');
  });
  it('only links to web addresses', () => {
    expect(cleanUrl('www.example.com')).toBe('https://www.example.com/');
    expect(cleanUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('dates', () => {
  it('turns a local game time into UTC across DST', () => {
    expect(zonedToUtc('2026-12-13', '19:30', 'America/Toronto').toISOString()).toBe('2026-12-14T00:30:00.000Z');
    expect(zonedToUtc('2026-07-01', '19:30', 'America/Toronto').toISOString()).toBe('2026-07-01T23:30:00.000Z');
  });
  it('reads what people type', () => {
    expect(parseLooseDay('Jan 8 2027')).toBe('2027-01-08');
    expect(parseLooseDay('13/01/2027')).toBe('2027-01-13');
    expect(parseLooseDay('03/04/2027')).toBeNull();
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(formatTime('19:30')).toBe('7:30 PM');
    expect(todayIn('UTC')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('hockey format', () => {
  it('formats clocks and periods', () => {
    expect(mmss(754)).toBe('12:34');
    expect(parseMMSS('12:34')).toBe(754);
    expect(periodLabel(2)).toBe('2nd');
    expect(periodLabel(4)).toBe('OT');
    expect(periodLabel(5)).toBe('2OT');
  });
  it('runs the clock from when it started', () => {
    const now = Date.parse('2026-12-13T20:00:00Z');
    const g = { clockMode: 'run', clockRemainingMs: 600_000, clockRunning: true, clockStartedAt: new Date(now - 30_000) };
    expect(clockRemainingMs(g, now)).toBe(570_000);
    expect(clockRemainingMs({ ...g, clockMode: 'arena' }, now)).toBeNull();
    expect(statusText({ ...g, status: 'live', period: 2, intermission: false, finalType: null, time: null }, 3, now)).toBe('2nd 9:30');
  });
});

describe('money', () => {
  it('formats and parses amounts', () => {
    expect(formatMoney(799, 'cad')).toMatch(/7\.99/);
    expect(parseMoney('12.50')).toBe(1250);
    expect(parseMoney('abc')).toBeNull();
  });
});

describe('markdown', () => {
  it('renders safely', () => {
    const html = renderMarkdown('# Big win\n\n**Bold** <script>x</script> [site](https://a.ca)');
    expect(html).toContain('<h2>Big win</h2>');
    expect(html).toContain('<strong>Bold</strong>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(renderMarkdown('[x](javascript:alert(1))')).not.toContain('href');
    expect(plainText('**Hello** [there](/x)')).toBe('Hello there');
  });
});

describe('uploads', () => {
  it('recognises images by their content', () => {
    expect(sniffImage(Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))).toBe('image/png');
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe('image/svg+xml');
    expect(sniffImage(Buffer.from('<svg onload="alert(1)"></svg>'))).toBeNull();
    expect(sniffImage(Buffer.from('#!/bin/sh echo hello there'))).toBeNull();
  });
});
