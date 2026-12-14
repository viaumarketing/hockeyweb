import { describe, expect, it } from 'vitest';
import {
  defaultKinds, finalText, metaError, postUrl, postsKind, privateAddress, readKinds, refs, retryDelaySec, MAX_ATTEMPTS,
  starsText, storyText, textFor, webhookError, webhookName, webhookProblem, xError, xLength,
} from '@/lib/social/rules';

describe('what an account posts', () => {
  it('posts finals, news and players of the week by itself once connected, and recaps when turned on', () => {
    const kinds = defaultKinds();
    expect(postsKind(kinds, 'final')).toBe(true);
    expect(postsKind(kinds, 'news')).toBe(true);
    expect(postsKind(kinds, 'stars')).toBe(true);
    expect(postsKind(kinds, 'recap')).toBe(false);
    expect(postsKind({ ...kinds, recaps: true }, 'recap')).toBe(true);
    expect(postsKind({}, 'final')).toBe(false);
    expect(postsKind(null, 'manual')).toBe(true);
  });

  it('reads the settings a form sends', () => {
    const fd = new FormData();
    fd.set('finals', 'on');
    fd.set('stars', 'on');
    expect(readKinds(fd)).toEqual({ finals: true, recaps: false, news: false, stars: true });
  });

  it('names each thing once, so it posts once per account', () => {
    expect(refs.game(12)).toBe('game:12');
    expect(refs.news(4)).toBe('news:4');
    expect(refs.stars('week', '2026-12-07')).toBe('stars:week:2026-12-07');
  });
});

describe('what a post says', () => {
  const home = { name: 'Hawks', abbr: 'HAW' };
  const away = { name: 'Owls', abbr: 'OWL' };

  it('puts the winner first, with overtime and the goals', () => {
    expect(finalText({ home, away, homeScore: 2, awayScore: 4, finalType: null })).toBe('Final: Owls 4, Hawks 2');
    expect(finalText({ home, away, homeScore: 3, awayScore: 2, finalType: 'OT', playoff: true, decider: 'Reid won it in overtime.', scorers: ['HAW: Reid 2, Moreau', 'OWL: Diaz 2'] }))
      .toBe('Final (OT): Hawks 3, Owls 2 · Playoffs\nReid won it in overtime.\nGoals: HAW: Reid 2, Moreau · OWL: Diaz 2');
  });

  it('writes stories and players of the week', () => {
    expect(storyText({ title: 'Hawks clinch first ', summary: ' A big   night. ' })).toBe('Hawks clinch first\n\nA big night.');
    expect(storyText({ title: 'Schedule out', summary: null })).toBe('Schedule out');
    expect(starsText({ title: 'Players of the week', name: 'Dec 7–13, 2026', picks: [
      { slot: 'Forward', name: 'Sam Reid', team: 'Hawks', line: '4 G, 2 A' },
      { slot: 'Goalie', name: 'Lee Park', team: null, line: '.950' },
    ] })).toBe('Players of the week · Dec 7–13, 2026\nForward: Sam Reid (Hawks) · 4 G, 2 A\nGoalie: Lee Park · .950');
  });

  it('counts X’s way: web addresses are 23, wide characters 2', () => {
    expect(xLength('hello')).toBe(5);
    expect(xLength('see https://example.com/a/very/long/path/that/goes/on/and/on')).toBe(4 + 23);
    expect(xLength('日本')).toBe(4);
    expect(xLength('🏒')).toBe(2);
    expect(xLength('é—')).toBe(2);
    expect(xLength('…')).toBe(2);
  });

  it('fits a post to X with its link whole', () => {
    const link = 'https://hawks.example.com/news/a-story';
    const long = 'word '.repeat(100).trim();
    const out = textFor('x', { text: long, link });
    expect(xLength(out)).toBeLessThanOrEqual(280);
    expect(out.endsWith(`…\n\n${link}`)).toBe(true);
    expect(textFor('x', { text: 'Short', link })).toBe(`Short\n\n${link}`);
    expect(textFor('facebook', { text: long, link })).toBe(`${long}\n\n${link}`);
    expect([...textFor('instagram', { text: 'x'.repeat(3000), link: null })].length).toBe(2200);
  });
});

describe('failures', () => {
  it('waits longer each time, then stops', () => {
    expect(retryDelaySec(1)).toBe(60);
    expect(retryDelaySec(2)).toBe(300);
    expect(retryDelaySec(3)).toBe(900);
    expect(retryDelaySec(MAX_ATTEMPTS)).toBeNull();
  });

  it('tells a lost Meta connection from a busy network', () => {
    const lost = metaError(400, { error: { code: 190, message: 'Error validating access token' } });
    expect(lost.reconnect).toBe(true);
    expect(lost.retry).toBe(false);
    expect(lost.message).toContain('Connect the account again');
    expect(metaError(400, { error: { code: 4 } }).retry).toBe(true);
    expect(metaError(500, {}).retry).toBe(true);
    expect(metaError(400, { error: { code: 506 } }).skip).toBe(true);
    const ig = metaError(400, { error: { code: 9004, error_subcode: 2207052 } }, 'instagram');
    expect(ig.retry).toBe(true);
    expect(ig.message).toMatch(/^Instagram/);
    const refused = metaError(400, { error: { code: 100, message: 'Invalid parameter' } });
    expect(refused.retry || refused.reconnect).toBe(false);
    expect(refused.message).toBe('Facebook refused the post: Invalid parameter');
  });

  it('reads X’s answers', () => {
    expect(xError(401, {}).reconnect).toBe(true);
    expect(xError(429, {}).retry).toBe(true);
    expect(xError(503, {}).retry).toBe(true);
    expect(xError(403, { detail: 'You are not allowed to create a Tweet with duplicate content.' }).skip).toBe(true);
    expect(xError(400, { errors: [{ message: 'Bad media id' }] }).message).toBe('X refused the post: Bad media id');
  });

  it('reads a webhook’s answers', () => {
    expect(webhookError(503).retry).toBe(true);
    expect(webhookError(429).retry).toBe(true);
    expect(webhookError(410).reconnect).toBe(true);
    expect(webhookError(400).retry).toBe(false);
  });
});

describe('webhook addresses', () => {
  it('takes public https addresses', () => {
    expect(webhookProblem('https://hooks.zapier.com/hooks/catch/123/abc/')).toBeNull();
    expect(webhookProblem(' https://hook.eu1.make.com/xyz ')).toBeNull();
    expect(webhookName('https://www.example.com/hook')).toBe('example.com');
  });

  it('refuses what it can’t or shouldn’t send to', () => {
    expect(webhookProblem('')).toMatch(/Paste/);
    expect(webhookProblem('hooks.zapier.com/abc')).toMatch(/isn’t a web address/);
    expect(webhookProblem('http://hooks.example.com/abc')).toMatch(/https/);
    expect(webhookProblem('https://user:pw@hooks.example.com/')).toMatch(/password/);
    expect(webhookProblem('https://localhost/hook')).toMatch(/private/);
    expect(webhookProblem('https://printer.local/hook')).toMatch(/private/);
    expect(webhookProblem('https://10.0.0.5/hook')).toMatch(/private/);
    expect(webhookProblem('https://[::1]/hook')).toMatch(/private/);
    expect(webhookProblem('https://hooks.example.com:22/hook')).toMatch(/port/);
    expect(webhookProblem('http://localhost:3000/hook', true)).toBeNull();
  });

  it('knows the private networks', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
      expect(privateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '2606:4700::1111', 'example.com']) {
      expect(privateAddress(ip), ip).toBe(false);
    }
  });
});

describe('links to sent posts', () => {
  it('links X and Facebook posts by their ids', () => {
    expect(postUrl('x', '1868')).toBe('https://x.com/i/web/status/1868');
    expect(postUrl('facebook', '123_456')).toBe('https://www.facebook.com/123_456');
    expect(postUrl('instagram', 'https://www.instagram.com/p/abc/')).toBe('https://www.instagram.com/p/abc/');
    expect(postUrl('instagram', '1789')).toBeNull();
    expect(postUrl('webhook', 'x')).toBeNull();
    expect(postUrl('x', null)).toBeNull();
  });
});
