import { describe, expect, it } from 'vitest';
import { domainProblem, isApex, normalizeDomain } from '@/lib/people/domains';
import { currentChoice, decidePublish, freeSlug, newsState } from '@/lib/people/news-status';

const now = new Date('2026-03-01T12:00:00Z');
const hours = (h: number) => new Date(now.getTime() + h * 3_600_000);

describe('news publishing', () => {
  it('a story is a draft, scheduled or published', () => {
    expect(newsState({ status: 'draft', publishedAt: null }, now)).toBe('draft');
    expect(newsState({ status: 'published', publishedAt: hours(2) }, now)).toBe('scheduled');
    expect(newsState({ status: 'published', publishedAt: hours(-2) }, now)).toBe('published');
    expect(currentChoice({ status: 'published', publishedAt: hours(2) }, now)).toBe('schedule');
    expect(currentChoice(null, now)).toBe('draft');
  });

  it('publishing a story that is out keeps its time', () => {
    const out = decidePublish('now', { status: 'published', publishedAt: hours(-48) }, null, now);
    expect(out).toEqual({ status: 'published', publishedAt: hours(-48) });
    expect(decidePublish('now', { status: 'draft', publishedAt: null }, null, now)).toEqual({ status: 'published', publishedAt: now });
    // a scheduled story published now goes out now
    expect(decidePublish('now', { status: 'published', publishedAt: hours(5) }, null, now)).toEqual({ status: 'published', publishedAt: now });
    expect(decidePublish('draft', { status: 'published', publishedAt: hours(-1) }, null, now)).toEqual({ status: 'draft', publishedAt: null });
  });

  it('a schedule needs a time still to come, within a year', () => {
    expect(decidePublish('schedule', null, hours(3), now)).toEqual({ status: 'published', publishedAt: hours(3) });
    expect(decidePublish('schedule', null, null, now)).toMatchObject({ field: 'scheduleDay' });
    expect(decidePublish('schedule', null, hours(-1), now)).toMatchObject({ field: 'scheduleTime' });
    expect(decidePublish('schedule', null, hours(24 * 400), now)).toMatchObject({ field: 'scheduleDay' });
  });

  it('finds a free address', () => {
    expect(freeSlug('season-preview', [])).toBe('season-preview');
    expect(freeSlug('season-preview', ['season-preview', 'season-preview-2'])).toBe('season-preview-3');
  });
});

describe('league domains', () => {
  it('normalizes what people paste', () => {
    expect(normalizeDomain('https://WWW.Example.ca:443/news?x=1')).toBe('example.ca');
    expect(normalizeDomain(' hockey.example.org. ')).toBe('hockey.example.org');
    expect(normalizeDomain(null)).toBe('');
  });

  it('refuses what can’t be a league’s own domain', () => {
    expect(domainProblem('example')).toMatch(/whole domain/);
    expect(domainProblem('10.0.0.1')).toMatch(/IP address/);
    expect(domainProblem('bad_name.com')).toMatch(/letters, digits/);
    expect(domainProblem('league.up.railway.app')).toMatch(/Railway/);
    expect(domainProblem('gljhl.hockeyweb.ca', { baseDomain: 'hockeyweb.ca' })).toMatch(/given by the platform/);
    expect(domainProblem('app.hockeyweb.ca', { platformHosts: ['https://app.hockeyweb.ca'] })).toMatch(/platform/);
    expect(domainProblem('greatlakesjhl.ca')).toBeNull();
  });

  it('knows a bare domain from a subdomain', () => {
    expect(isApex('example.ca')).toBe(true);
    expect(isApex('example.co.uk')).toBe(true);
    expect(isApex('www2.example.ca')).toBe(false);
  });
});
