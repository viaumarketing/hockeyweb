import { describe, expect, it } from 'vitest';
import { formatDay, formatTime, isLocale, num, translator } from '@/lib/i18n';
import { mailLocale, leagueLocale } from '@/lib/i18n/server';

describe('i18n', () => {
  it('translates, falls back to English and fills values', () => {
    const fr = translator('fr');
    const en = translator('en');
    expect(fr('Standings')).toBe('Classement');
    expect(en('Standings')).toBe('Standings');
    expect(fr('Some text nobody translated')).toBe('Some text nobody translated');
    expect(en('{team} won', { team: 'Bears' })).toBe('Bears won');
  });

  it('uses context keys for words with two meanings', () => {
    const fr = translator('fr');
    const en = translator('en');
    expect(en('SO|shutouts')).toBe('SO');
    expect(fr('SO|shutouts')).toBe('BL');
    expect(fr('SO')).toBe('TB');
    expect(fr('Home|record')).toBe('Domicile');
    expect(fr('Home')).toBe('Accueil');
    expect(fr('G|goals')).toBe('B');
    expect(fr('RW|position')).toBe('AD');
  });

  it('counts the way each language does', () => {
    expect(translator('en').n(0, 'one game', '{n} games')).toBe('0 games');
    expect(translator('en').n(1, 'one game', '{n} games')).toBe('one game');
    expect(translator('fr').n(0, '{n} game', '{n} games')).toBe('0 game');
  });

  it('writes numbers, dates and times', () => {
    expect(num('fr', '.915')).toBe(',915');
    expect(num('fr', '2.45 GAA')).toBe('2,45 GAA');
    expect(num('en', '2.45')).toBe('2.45');
    expect(formatDay('en', '2026-12-12')).toBe('Sat, Dec 12');
    expect(formatDay('fr', '2026-12-12')).toMatch(/^sam\. 12 déc\.?$/);
    expect(formatTime('en', '19:30')).toBe('7:30 PM');
    expect(formatTime('fr', '19:30')).toBe('19 h 30');
  });

  it('picks the language for a league and an email', () => {
    expect(isLocale('fr')).toBe(true);
    expect(isLocale('de')).toBe(false);
    expect(leagueLocale({ languages: { default: 'fr' } })).toBe('fr');
    expect(leagueLocale({})).toBe('en');
    expect(mailLocale('en', { languages: { default: 'fr' } })).toBe('en');
    expect(mailLocale(null, { languages: { default: 'fr' } })).toBe('fr');
  });
});
