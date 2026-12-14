// The league site in French: the visitor's language switch (?lang= in the request proxy), the
// site's date, money and hockey words, registration's and voting's messages, and a page piece
// rendered in French. English must come out exactly as before.
import { NextRequest } from 'next/server';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { ballotWhenText, voteMessage } from '@/app/[league]/vote/words';
import { feeWords, fieldMessages, signupMessage, spotsWords, stateWords, timingWords } from '@/app/[league]/register/words';
import { IceMatchup } from '@/components/hockey/IceMatchup';
import * as D from '@/lib/dates';
import { translator } from '@/lib/i18n';
import { askedLang, LANG_COOKIE as CHOICE_COOKIE, LANG_COOKIE_MAX_AGE } from '@/lib/i18n/choice';
import { ordinal, siteDay, siteMoney, siteShortDate, siteStamp, siteTime } from '@/lib/i18n/format';
import {
  awardText, gameFormatText, periodText, pointSystemText, roundText, spotText, strengthText, suspensionNote,
} from '@/lib/i18n/hockey';
import { FR } from '@/lib/i18n/fr';
import { LANG_COOKIE, leagueLocale, offersSwitch } from '@/lib/i18n/server';
import { shortDate } from '@/lib/commerce/pricing';
import { resolveSettings } from '@/lib/hockey/settings';
import { formatMoney } from '@/lib/money';
import { readSignup, signupState, spotsText, timingText } from '@/lib/registration/rules';
import { ballotWhen, checkPicks } from '@/lib/site/ballots';
import { gameFormat, pointSystem } from '@/lib/site/rules';
import { proxy } from '@/proxy';

const en = translator('en');
const fr = translator('fr');
// French puts no-break spaces in numbers and before "$"; compare them as plain spaces
const flat = (s: string) => s.replace(/\s/g, ' ');

describe('the language switch in the request proxy', () => {
  const saved = { BASE_DOMAIN: process.env.BASE_DOMAIN, APP_URL: process.env.APP_URL };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const run = (url: string, init: { headers?: Record<string, string>; method?: string } = {}) => {
    const res = proxy(new NextRequest(url, { headers: init.headers ?? {}, method: init.method ?? 'GET' }));
    return { res, status: res.status, location: res.headers.get('location'), cookie: res.cookies.get('lang') };
  };

  it('keeps the choice in a cookie and goes back to the same page without ?lang', () => {
    process.env.APP_URL = 'https://sportnex.app';
    const r = run('https://sportnex.app/tjhl/standings?lang=fr');
    expect(r.status).toBe(307);
    expect(r.location).toBe('https://sportnex.app/tjhl/standings');
    expect(r.cookie).toMatchObject({ name: 'lang', value: 'fr', path: '/', maxAge: 31536000, sameSite: 'lax' });
    const header = r.res.headers.get('set-cookie') ?? '';
    for (const part of [/^lang=fr;/, /; Path=\/(;|$)/, /; Max-Age=31536000(;|$)/, /; SameSite=lax(;|$)/i]) expect(header).toMatch(part);
    expect(r.res.headers.get('cache-control')).toBe('private, no-store');
    expect(run('https://sportnex.app/tjhl?lang=EN').cookie?.value).toBe('en');
  });

  it('keeps the page’s other parameters', () => {
    process.env.APP_URL = 'https://sportnex.app';
    expect(run('https://sportnex.app/tjhl/schedule?team=3&lang=en&month=2027-01').location).toBe('https://sportnex.app/tjhl/schedule?team=3&month=2027-01');
  });

  it('works the same on a league subdomain, a custom domain and a team site', () => {
    process.env.APP_URL = 'https://sportnex.app';
    process.env.BASE_DOMAIN = 'sportnex.app';
    const sub = run('https://tjhl.sportnex.app/stats?lang=fr', { headers: { host: 'tjhl.sportnex.app' } });
    expect([sub.status, sub.location, sub.cookie?.value]).toEqual([307, 'https://tjhl.sportnex.app/stats', 'fr']);
    const own = run('https://www.tjhl.ca/?lang=fr', { headers: { host: 'www.tjhl.ca' } });
    expect([own.status, own.location, own.cookie?.value]).toEqual([307, 'https://www.tjhl.ca/', 'fr']);
    const team = run('https://sportnex.app/tjhl/sites/stallions/roster?lang=fr');
    expect([team.status, team.location]).toEqual([307, 'https://sportnex.app/tjhl/sites/stallions/roster']);
    const teamSub = run('https://stallions--tjhl.sportnex.app/?lang=en', { headers: { host: 'stallions--tjhl.sportnex.app' } });
    expect([teamSub.status, teamSub.location, teamSub.cookie?.value]).toEqual([307, 'https://stallions--tjhl.sportnex.app/', 'en']);
  });

  it('ignores a language it doesn’t have, a form being sent, and the platform’s own pages', () => {
    process.env.APP_URL = 'https://sportnex.app';
    for (const r of [
      run('https://sportnex.app/tjhl/standings?lang=de'),
      run('https://sportnex.app/tjhl/standings?lang='),
      run('https://sportnex.app/tjhl/vote/all-stars?lang=fr', { method: 'POST' }),
      run('https://sportnex.app/account?lang=fr'),
      run('https://sportnex.app/office/tjhl/settings?lang=fr'),
      run('https://sportnex.app/api/v2/leagues/tjhl?lang=fr'),
      run('https://sportnex.app/embed/tjhl/standings?lang=fr'),
    ]) {
      expect(r.location).toBeNull();
      expect(r.cookie).toBeUndefined();
    }
    // HEAD is a page load too
    expect(run('https://sportnex.app/tjhl?lang=fr', { method: 'HEAD' }).status).toBe(307);
  });

  it('reads the choice the way the site does', () => {
    expect(CHOICE_COOKIE).toBe(LANG_COOKIE);
    expect(LANG_COOKIE_MAX_AGE).toBe(31536000);
    expect(askedLang(new URLSearchParams('lang=fr'))).toBe('fr');
    expect(askedLang(new URLSearchParams('lang= En '))).toBe('en');
    expect(askedLang(new URLSearchParams('lang=fr-CA'))).toBeNull();
    expect(askedLang(new URLSearchParams('x=1'))).toBeNull();
    expect(leagueLocale({ languages: { default: 'fr' } })).toBe('fr');
    expect(leagueLocale({})).toBe('en');
    expect(offersSwitch({ languages: { default: 'fr', switcher: true } })).toBe(true);
    expect(offersSwitch({ languages: { default: 'fr' } })).toBe(false);
  });
});

describe('dates, times and money on the site', () => {
  const at = new Date('2026-12-13T00:45:00Z'); // Sat, Dec 12, 2026, 7:45 PM in Toronto
  it('gives exactly the English it gave before', () => {
    for (const style of ['short', 'medium', 'long', 'day', 'numeric'] as const) expect(siteDay('en', '2026-12-12', style)).toBe(D.formatDay('2026-12-12', style));
    expect(siteTime('en', '19:30')).toBe(D.formatTime('19:30'));
    expect(siteStamp('en', at, 'America/Toronto')).toBe(D.formatStamp(at, 'America/Toronto'));
    expect(siteMoney('en', 15000, 'cad')).toBe(formatMoney(15000, 'cad'));
    expect(siteShortDate('en', at, 'America/Toronto')).toBe(shortDate(at, 'America/Toronto'));
    expect(ordinal('en', 2)).toBe('2nd');
  });
  it('follows Quebec usage in French', () => {
    expect(siteDay('fr', '2026-12-12')).toBe('sam. 12 déc.');
    expect(siteDay('fr', '2027-05-01')).toBe('sam. 1er mai');
    expect(siteDay('fr', '2026-12-12', 'long')).toBe('samedi 12 décembre 2026');
    expect(siteTime('fr', '19:30')).toBe('19 h 30');
    expect(siteTime('fr', null)).toBe('À confirmer');
    expect(siteStamp('fr', at, 'America/Toronto')).toBe('sam. 12 déc. 2026 à 19 h 45');
    expect(flat(siteMoney('fr', 15000, 'cad'))).toBe('150,00 $');
    expect(siteShortDate('fr', new Date('2027-02-01T17:00:00Z'), 'America/Toronto')).toBe('1er févr. 2027');
    expect([ordinal('fr', 1), ordinal('fr', 1, true), ordinal('fr', 3)]).toEqual(['1er', '1re', '3e']);
  });
});

describe('hockey words on the site', () => {
  it('writes periods, strengths, rounds and playoff spots in French', () => {
    expect(['1st', '3rd', '4th', 'OT', '2OT', 'SO'].map(p => periodText(fr, p))).toEqual(['1re', '3e', '4e', 'Prol.', '2e prol.', 'TB']);
    expect(['1st', '4th', 'OT', '2OT'].map(p => periodText(en, p))).toEqual(['1st', '4th', 'OT', '2OT']);
    expect(['PP', 'SH', 'EV'].map(s => strengthText(en, s))).toEqual(['PP', 'SH', '']);
    expect(strengthText(fr, 'PP')).not.toBe('PP');
    expect(roundText(en, 'Semifinals')).toBe('Semifinals');
    expect(roundText(fr, 'Round 2')).toBe(fr('Round {n}|playoffs', { n: 2 }));
    expect(roundText(fr, 'Our own name')).toBe('Our own name');
    expect(spotText(en, '1st in East')).toBe('1st in East');
    expect(spotText(fr, '3rd in the league')).toBe(fr('{place} in the league', { place: '3e' }));
  });
  it('turns suspension lengths into French, keeping English as it was', () => {
    expect(suspensionNote(en, 'Game 2 of 3')).toBe('Game 2 of 3');
    expect(suspensionNote(fr, '1 game')).toBe('1 match');
    expect(suspensionNote(fr, '3 games')).toBe('3 matchs');
    expect(suspensionNote(fr, 'Game 2 of 3')).toBe(fr('Game {n} of {total}|suspension', { n: 2, total: 3 }));
    expect(suspensionNote(fr, 'Through Jan 4, 2027')).toBe(fr('Through {date}|suspension', { date: '4 janv. 2027' }));
  });
  it('describes the game and the point system as the rules page did in English', () => {
    const s = resolveSettings(null);
    expect(gameFormatText(en, s.periods)).toEqual(gameFormat(s.periods));
    expect(pointSystemText(en, s.points, s.periods)).toEqual(pointSystem(s.points, s.periods));
    expect(gameFormatText(fr, s.periods)[0]).toMatch(/^Les matchs /);
    expect(pointSystemText(fr, s.points, s.periods)[0]).toEqual({ label: 'Victoire', value: `${s.points.win} points` });
  });
  it('translates the awards a league starts with, not the ones it writes', () => {
    expect(awardText(en, 'Most Valuable Player')).toBe('Most Valuable Player');
    expect(awardText(fr, 'Most Valuable Player')).not.toBe('Most Valuable Player');
    expect(awardText(fr, 'The Smith Cup')).toBe('The Smith Cup');
  });
});

describe('registration in the site’s language', () => {
  const form = {
    questions: [
      { id: 'birthdate', label: 'Birthdate', type: 'date' as const, required: true },
      { id: 'q_size', label: 'Helmet size', type: 'select' as const, options: ['S', 'M'], required: true, custom: true },
      { id: 'phone', label: 'Phone', type: 'phone' as const, required: true },
    ],
    waivers: [{ id: 'w_rules', title: 'League rules', body: 'Play fair.', required: true }],
  };
  const read = readSignup(form, { firstName: 'Alex', lastName: 'Tremblay', birthdate: '2000-03-04' }, { ageDay: '2026-09-01', now: new Date('2026-08-01T12:00:00Z') });

  it('leaves English exactly as registration writes it', () => {
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(signupMessage(en, read.error)).toBe(read.error);
    expect(fieldMessages(en, read.fieldErrors)).toEqual(read.fieldErrors);
    expect(spotsWords(en, 3)).toBe(spotsText(3));
    expect(spotsWords(en, 1)).toBe(spotsText(1));
    expect(spotsWords(en, 0)).toBe(spotsText(0));
    const f = { status: 'open', opensAt: null, closesAt: new Date('2027-01-05T17:00:00Z') };
    expect(timingWords(en, f, 'America/Toronto', new Date('2026-12-14T12:00:00Z'))).toBe(timingText(f, 'America/Toronto', new Date('2026-12-14T12:00:00Z')));
    const r = { status: 'waitlist', amount: 0, paidAt: null };
    expect(stateWords(en, r)).toEqual(signupState(r));
  });

  it('writes the checks in French, keeping the league’s own names', () => {
    if (read.ok) return;
    const e = fieldMessages(fr, read.fieldErrors);
    expect(signupMessage(fr, read.error)).toBe('Vérifiez les 3 réponses en surbrillance.');
    expect(e['a.q_size']).toBe('Choisissez une réponse pour « Helmet size ».');
    expect(e['a.phone']).toBe('Remplissez « Téléphone ».');
    expect(e['w.w_rules']).toBe('Signez « League rules » en tapant le nom complet du joueur.');
    expect(signupMessage(fr, 'Type the player’s full name exactly: Alex Tremblay or Sam Roy.')).toBe('Tapez exactement le nom complet du joueur : Alex Tremblay ou Sam Roy.');
    expect(signupMessage(fr, 'This form takes registrations from Feb 1, 2027.')).toBe('Ce formulaire accepte les inscriptions à partir du 1er févr. 2027.');
    expect(signupMessage(fr, 'This form was not found.')).toBe('Ce formulaire est introuvable.');
  });

  it('writes the fee, the spots, the dates and the state in French', () => {
    expect(feeWords(fr, 0, 'cad')).toBe('Gratuit');
    expect(flat(feeWords(fr, 12500, 'cad'))).toBe('125,00 $');
    expect(spotsWords(fr, 1)).toBe('1 place restante');
    expect(spotsWords(fr, 4)).toBe('4 places restantes');
    const f = { status: 'open', opensAt: null, closesAt: new Date('2027-01-05T17:00:00Z') };
    expect(timingWords(fr, f, 'America/Toronto', new Date('2026-12-14T12:00:00Z'))).toBe('Ferme le 5 janv. 2027');
    const r = { status: 'approved', amount: 5000, paidAt: null };
    expect(stateWords(fr, r).label).toBe(fr(`${signupState(r).label}|signup`));
    expect(stateWords(fr, { ...r, status: 'waitlist' }).label).toBe('Liste d’attente');
  });
});

describe('voting in the site’s language', () => {
  const now = Date.parse('2026-12-14T15:00:00Z');
  const b = { status: 'open', opensAt: new Date('2026-12-01T05:00:00Z'), closesAt: new Date('2026-12-19T04:59:00Z') } as Parameters<typeof ballotWhen>[0];
  it('says when a ballot closes', () => {
    expect(ballotWhenText(en, b, 'America/Toronto', now)).toBe(ballotWhen(b, 'America/Toronto', now));
    expect(ballotWhenText(fr, b, 'America/Toronto', now)).toBe('Ouvert jusqu’au ven. 18 déc. 2026 à 23 h 59');
    expect(ballotWhenText(fr, { ...b, status: 'closed' }, 'America/Toronto', now)).toBe('Fermé');
  });
  it('writes the pick checks in French, keeping the group’s name', () => {
    const groups = [{ id: 'g1', label: 'Forwards', picks: 2 }];
    const offered = new Map([['g1', new Set([1, 2, 3])]]);
    const one = checkPicks(groups, offered, { g1: [1] });
    const none = checkPicks(groups, offered, { g1: [] });
    expect('error' in one && voteMessage(en, one.error)).toBe('Forwards: pick 2 players. You picked 1.');
    expect('error' in one && voteMessage(fr, one.error)).toBe('Forwards : choisissez 2 joueurs. Vous en avez choisi 1.');
    expect('error' in none && voteMessage(fr, none.error)).toBe('Forwards : choisissez 2 joueurs. Vous n’avez encore choisi personne.');
    expect(voteMessage(fr, 'You voted on this ballot already.')).toBe('Vous avez déjà voté sur ce scrutin.');
  });
});

describe('a page piece in French', () => {
  const team = (name: string, color: string) => ({ name, city: 'Ottawa', abbr: name.slice(0, 3).toUpperCase(), logoKey: null, primaryColor: color, secondaryColor: null });
  const game = (status: string) => ({
    away: team('Bears', '#003366'), home: team('Wolves', '#990000'), status, awayScore: 2, homeScore: 3, finalType: status === 'final' ? 'OT' : null, time: '19:30',
    clock: { status, period: 0, intermission: false, clockMode: 'stopped', clockRemainingMs: null, clockRunning: false, clockStartedAt: null }, regulation: 3,
  });
  it('draws the matchup with French words and a 24-hour time', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const frHtml = renderToStaticMarkup(createElement(IceMatchup, { ...game('scheduled'), locale: 'fr' }));
    expect(frHtml).toContain(FR['Puck drop'] ?? 'Puck drop');
    expect(frHtml).toContain('19 h 30');
    const enHtml = renderToStaticMarkup(createElement(IceMatchup, game('scheduled')));
    expect(enHtml).toContain('Puck drop');
    expect(enHtml).toContain('7:30');
    expect(renderToStaticMarkup(createElement(IceMatchup, { ...game('final'), locale: 'fr' }))).toContain(FR['Final/OT']);
  });
  it('has a French entry for every context key it uses', () => {
    for (const k of ['Free|fee', 'Waiting list|signup', 'the player’s full name|signer', 'Vote|page', 'Open|ballot', 'Closed|ballots']) expect(FR[k], k).toBeTruthy();
  });
});
