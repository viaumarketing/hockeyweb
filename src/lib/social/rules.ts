// Automatic social media posts, the rules: the networks and what each one posts, what a post says
// (within each network's limits), which failures are worth another try and when, and which web
// addresses a webhook may send to. Pure: no database and no network (the rest of src/lib/social
// has those), so the office, the job and the tests share it. What a post says is in the league's
// language: pass its translator (English when none is given).
import type { SocialPostKinds } from '@/db/schema/types';
import { translator, type Translator } from '@/lib/i18n';

// ---------------------------------------------------------------------------------------------
// Networks and kinds of posts
// ---------------------------------------------------------------------------------------------

export type Network = 'facebook' | 'instagram' | 'x' | 'webhook';
export const NETWORKS: Network[] = ['facebook', 'instagram', 'x', 'webhook'];
export const isNetwork = (v: unknown): v is Network => typeof v === 'string' && (NETWORKS as string[]).includes(v);
export const NETWORK_LABEL: Record<Network, string> = { facebook: 'Facebook', instagram: 'Instagram', x: 'X', webhook: 'Webhook' };
/** What the account is on its network, for the office. */
export const ACCOUNT_LABEL: Record<Network, string> = {
  facebook: 'Facebook Page', instagram: 'Instagram professional account', x: 'X account', webhook: 'Webhook (Zapier, Make or your own tools)',
};

/** final | recap | news | stars: posted by themselves; manual: a test post from the office. */
export type PostKind = 'final' | 'recap' | 'news' | 'stars' | 'manual';
export type AutoKind = Exclude<PostKind, 'manual'>;
export const AUTO_KINDS: AutoKind[] = ['final', 'recap', 'news', 'stars'];
export const isPostKind = (v: unknown): v is PostKind => v === 'manual' || (AUTO_KINDS as unknown[]).includes(v);
export type PostStatus = 'queued' | 'sent' | 'failed' | 'skipped';
export type AccountStatus = 'active' | 'error' | 'off';

/** The account setting (social_accounts.posts) that turns each kind on. */
export const KIND_SETTING: Record<AutoKind, keyof SocialPostKinds> = { final: 'finals', recap: 'recaps', news: 'news', stars: 'stars' };
export const SETTINGS: (keyof SocialPostKinds)[] = ['finals', 'recaps', 'news', 'stars'];
export const KIND_LABEL: Record<PostKind, string> = {
  final: 'Final score', recap: 'Game recap', news: 'News story', stars: 'Players of the week', manual: 'Test post',
};
/** Each setting, in the office's words. */
export const SETTING_TEXT: Record<keyof SocialPostKinds, { label: string; hint: string }> = {
  finals: { label: 'Final scores', hint: 'With the score picture, a couple of minutes after each game ends.' },
  recaps: { label: 'Game recaps', hint: 'The story of each game, when it’s published on the site.' },
  news: { label: 'News stories', hint: 'Each league story, when it’s published on the site.' },
  stars: { label: 'Players of the week', hint: 'With their picture, when the office approves them.' },
};

/** What a newly connected account posts by itself: everything but recaps (the final score already tells the game). */
export function defaultKinds(): SocialPostKinds {
  return { finals: true, recaps: false, news: true, stars: true };
}

/** Whether an account posts this kind by itself (a test post always goes). */
export const postsKind = (kinds: SocialPostKinds | null | undefined, kind: PostKind): boolean => kind === 'manual' || !!kinds?.[KIND_SETTING[kind]];

/** The settings a form sends (checkboxes named finals, recaps, news, stars). */
export function readKinds(fd: { get(name: string): unknown }): SocialPostKinds {
  const on = (k: string) => fd.get(k) === 'on';
  return { finals: on('finals'), recaps: on('recaps'), news: on('news'), stars: on('stars') };
}

/** A post's reference: one post per account and thing (the unique index on account, kind and ref). */
export const refs = {
  game: (gameId: number) => `game:${gameId}`,
  news: (newsId: number) => `news:${newsId}`,
  stars: (period: string, start: string) => `stars:${period}:${start}`,
  test: (at: number) => `test:${at}`,
};

// ---------------------------------------------------------------------------------------------
// What a post says
// ---------------------------------------------------------------------------------------------

/** "Hawks 4, Owls 2": the team ahead first (the visitors first when level). */
export function scoreLine(home: { name: string }, away: { name: string }, hs: number, as: number): string {
  return hs > as ? `${home.name} ${hs}, ${away.name} ${as}` : `${away.name} ${as}, ${home.name} ${hs}`;
}

export interface FinalFacts {
  home: { name: string; abbr: string };
  away: { name: string; abbr: string };
  homeScore: number;
  awayScore: number;
  finalType: string | null;
  playoff?: boolean;
  /** "Reid won it in overtime." */
  decider?: string | null;
  /** each team's scorers: "HAW: Reid 2, Moreau" */
  scorers?: string[];
}

export function finalText(f: FinalFacts, t: Translator = translator('en')): string {
  const score = scoreLine(f.home, f.away, f.homeScore, f.awayScore);
  const head = f.finalType === 'OT' ? t('Final (OT): {score}', { score }) : f.finalType === 'SO' ? t('Final (SO): {score}', { score }) : t('Final: {score}', { score });
  const lines = [`${head}${f.playoff ? ` · ${t('Playoffs')}` : ''}`];
  if (f.decider) lines.push(f.decider);
  if (f.scorers?.length) lines.push(t('Goals: {list}', { list: f.scorers.join(' · ') }));
  return lines.join('\n');
}

export function storyText(s: { title: string; summary?: string | null }): string {
  const summary = String(s.summary ?? '').replace(/\s+/g, ' ').trim();
  return summary ? `${s.title.trim()}\n\n${summary}` : s.title.trim();
}

export interface StarsFacts {
  /** "Players of the week" */
  title: string;
  /** "Dec 7–13, 2026" */
  name: string;
  picks: { slot: string; name: string; team: string | null; line: string }[];
}

export function starsText(s: StarsFacts): string {
  return [`${s.title} · ${s.name}`, ...s.picks.map(p => `${p.slot}: ${p.name}${p.team ? ` (${p.team})` : ''} · ${p.line}`)].join('\n');
}

export function testText(leagueName: string, t: Translator = translator('en')): string {
  return t('A test post from the {league} office: final scores, news and players of the week will show up here by themselves.', { league: leagueName });
}

// ---- each network's limits ----

const X_MAX = 280;
const X_URL = 23;
const INSTAGRAM_MAX = 2200;

/** A character's weight on X: 1 for Latin, Greek, Cyrillic and common punctuation; 2 for the rest (CJK, emoji). */
function xWeight(cp: number): number {
  return cp <= 0x10ff || (cp >= 0x2000 && cp <= 0x200d) || (cp >= 0x2010 && cp <= 0x201f) || (cp >= 0x2032 && cp <= 0x2037) ? 1 : 2;
}

/** How long a post is on X: web addresses count 23 characters each. */
export function xLength(text: string): number {
  let n = 0;
  for (const part of text.split(/(https?:\/\/\S+)/)) {
    if (/^https?:\/\//.test(part)) n += X_URL;
    else for (const ch of part) n += xWeight(ch.codePointAt(0)!);
  }
  return n;
}

/** Text cut to fit `room` (X weights when `weigh`), at a word where it can, with an ellipsis. */
function cut(text: string, room: number, weigh: boolean): string {
  const len = (s: string) => (weigh ? xLength(s) : [...s].length);
  if (len(text) <= room) return text;
  const chars = [...text];
  let out = '';
  for (const ch of chars) {
    if (len(`${out}${ch}…`) > room) break;
    out += ch;
  }
  const word = out.replace(/\s+\S*$/, '');
  return `${(word.length > out.length * 0.6 ? word : out).trimEnd()}…`;
}

/** The words of a post on one network: its text and its link, within the network's limits. */
export function textFor(network: Network, c: { text: string; link: string | null }): string {
  const link = c.link ? `\n\n${c.link}` : '';
  if (network === 'x') {
    const room = X_MAX - (c.link ? xLength(link) : 0);
    return `${cut(c.text, room, true)}${link}`;
  }
  if (network === 'instagram') return cut(`${c.text}${link}`, INSTAGRAM_MAX, false);
  return `${c.text}${link}`;
}

// ---------------------------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------------------------

/** A post that didn't go: what to tell the office, and what happens next. */
export class SocialError extends Error {
  /** worth trying again later (the network is busy or down) */
  readonly retry: boolean;
  /** the account must be connected again (the token stopped working) */
  readonly reconnect: boolean;
  /** nothing to send: the network has it already, or it can't take this post (an Instagram post with no picture) */
  readonly skip: boolean;
  constructor(message: string, o: { retry?: boolean; reconnect?: boolean; skip?: boolean } = {}) {
    super(message);
    this.name = 'SocialError';
    this.retry = !!o.retry;
    this.reconnect = !!o.reconnect;
    this.skip = !!o.skip;
  }
}

/** Why an Instagram account skips a post. */
export const NO_PICTURE = 'Instagram posts need a picture, and this one has none Instagram can use.';

/** How fresh a thing must be to post by itself: a story published in the last two hours (not an old one edited), a game played today or yesterday, a week or month that ended in the last two weeks. */
export const FRESH = { storyMs: 2 * 3_600_000, gameDays: 1, starsDays: 14 } as const;

export const MAX_ATTEMPTS = 4;
const WAITS = [60, 5 * 60, 15 * 60];

/** Seconds before the next try after the given try failed (counted from 1); null: no more tries. */
export function retryDelaySec(attempt: number): number | null {
  if (attempt >= MAX_ATTEMPTS) return null;
  return WAITS[Math.max(0, attempt - 1)] ?? WAITS[WAITS.length - 1];
}

const clip = (s: unknown, n = 240) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

interface MetaErrorBody { error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string; is_transient?: boolean } }

/** A failed Graph API call (Facebook or Instagram), in the office's words. */
export function metaError(status: number, body: unknown, network: 'facebook' | 'instagram' = 'facebook'): SocialError {
  const e = (body as MetaErrorBody | null)?.error ?? {};
  const name = network === 'instagram' ? 'Instagram' : 'Facebook';
  const said = clip(e.error_user_msg || e.message);
  const code = Number(e.code) || 0;
  const sub = Number(e.error_subcode) || 0;
  if (code === 190 || code === 102 || code === 10 || (code >= 200 && code < 300)) {
    return new SocialError(`${name} stopped accepting the league’s connection (a password change, or access taken away). Connect the account again.${said ? ` ${name} said: ${said}` : ''}`, { reconnect: true });
  }
  if (code === 506 || sub === 1366046) return new SocialError(`${name} says this was posted already.`, { skip: true });
  if ([4, 17, 32, 613].includes(code) || (code >= 80001 && code <= 80014) || sub === 2207042) {
    return new SocialError(`${name} asked to slow down: the post goes out a little later.`, { retry: true });
  }
  if (sub === 2207052 || sub === 2207003 || code === 9004) {
    return new SocialError(`${name} couldn’t fetch the picture from the platform. It tries again in a few minutes.`, { retry: true });
  }
  if (sub === 2207026 || sub === 2207004 || sub === 2207005) return new SocialError(`${name} can’t use this picture.${said ? ` ${name} said: ${said}` : ''}`);
  if (status >= 500 || code === 1 || code === 2 || e.is_transient) {
    return new SocialError(`${name} isn’t answering right now. The post goes out when it’s back.`, { retry: true });
  }
  return new SocialError(said ? `${name} refused the post: ${said}` : `${name} refused the post (error ${status}).`);
}

interface XErrorBody { title?: string; detail?: string; errors?: { message?: string; title?: string }[]; error_description?: string; error?: string }

/** A failed X API call, in the office's words. */
export function xError(status: number, body: unknown): SocialError {
  const b = (body as XErrorBody | null) ?? {};
  const said = clip(b.detail || b.errors?.[0]?.message || b.error_description || b.title || b.error);
  if (status === 401) return new SocialError('X stopped accepting the league’s connection. Connect the account again.', { reconnect: true });
  if (status === 403 && /duplicate/i.test(said)) return new SocialError('X says this was posted already.', { skip: true });
  if (status === 403) return new SocialError(`X refused the post${said ? `: ${said}` : '.'} Check that the X app may post, then connect the account again.`, { reconnect: /permission|scope|oauth/i.test(said) });
  if (status === 429) return new SocialError('X’s limit on posts for now was reached: the post goes out a little later.', { retry: true });
  if (status >= 500) return new SocialError('X isn’t answering right now. The post goes out when it’s back.', { retry: true });
  return new SocialError(said ? `X refused the post: ${said}` : `X refused the post (error ${status}).`);
}

/** A webhook that didn't take the post. */
export function webhookError(status: number): SocialError {
  if (status === 410) return new SocialError('The webhook address says it’s gone (410): turn the Zap or scenario back on, or remove this webhook.', { reconnect: true });
  if (status === 404) return new SocialError('Nothing answers at the webhook address (404): check the address, or remove this webhook.');
  if (status === 408 || status === 425 || status === 429 || status >= 500) return new SocialError(`The webhook address didn’t take the post (${status}). It tries again in a few minutes.`, { retry: true });
  if (status >= 300 && status < 400) return new SocialError('The webhook address answered with a redirect. Use the address it sends to instead.');
  return new SocialError(`The webhook address refused the post (${status}).`);
}

// ---------------------------------------------------------------------------------------------
// Webhook addresses
// ---------------------------------------------------------------------------------------------

/** An IP address no webhook may send to: this machine, the private networks, link-local, multicast. */
export function privateAddress(ip: string): boolean {
  const s = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if ([a, b, Number(v4[3]), Number(v4[4])].some(n => n > 255)) return true;
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && Number(v4[3]) === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (!s.includes(':')) return false;
  if (s === '::' || s === '::1') return true;
  const mapped = /^(?:::ffff:|64:ff9b::)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped) return privateAddress(mapped[1]);
  if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(s)) return true;
  return /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s);
}

const INTERNAL_HOST = /(^|\.)(localhost|local|internal|intranet|lan|home\.arpa|localdomain)$/;

/** What is wrong with a webhook address (null: nothing). http only where `allowHttp` (development). */
export function webhookProblem(raw: string, allowHttp = false): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return 'Paste the webhook address.';
  if (s.length > 2000) return 'That address is too long.';
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return 'That isn’t a web address. It starts with https://';
  }
  if (u.protocol !== 'https:' && !(allowHttp && u.protocol === 'http:')) return 'Use an https:// address.';
  if (u.username || u.password) return 'Leave the name and password out of the address.';
  const host = u.hostname.toLowerCase();
  if (!allowHttp && (INTERNAL_HOST.test(host) || privateAddress(host))) return 'That address is on a private network: use a public address.';
  if (!host || (!host.includes('.') && !host.includes(':') && !allowHttp)) return 'Use the full address, with its domain name.';
  if (u.port && !['443', '8443', '80', '8080'].includes(u.port) && !allowHttp) return 'Use the standard port (leave the port out).';
  return null;
}

/** A short name for a webhook address: its host. */
export function webhookName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'Webhook';
  }
}

/** Where a sent post can be seen on its network, from the id the network gave it. */
export function postUrl(network: string, externalId: string | null | undefined): string | null {
  if (!externalId) return null;
  if (network === 'x' && /^\d+$/.test(externalId)) return `https://x.com/i/web/status/${externalId}`;
  if (network === 'facebook' && /^[\d_]+$/.test(externalId)) return `https://www.facebook.com/${externalId}`;
  if (network === 'instagram' && /^https:\/\/(www\.)?instagram\.com\//.test(externalId)) return externalId;
  return null;
}
