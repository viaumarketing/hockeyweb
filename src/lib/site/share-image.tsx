// The picture of a game for sharing: what a link to the game shows on Facebook, X, iMessage or
// Slack, and the score picture a league posts on Instagram (square). Drawn with next/og from the
// game sheet: both teams in their colours, the score or the puck drop, and where and when, in the
// league's language.
import 'server-only';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';
import { todayIn } from '@/lib/dates';
import { gameDetail, getGame, type GameRow, type TeamLite } from '@/lib/hockey/queries';
import { translator, type Translator } from '@/lib/i18n';
import { leagueLocale } from '@/lib/i18n/server';
import { getLeagueById, leagueAbsoluteUrl, type League } from '@/lib/leagues';
import { dayText, finalText, periodText, timeText } from '@/lib/site/i18n';
import { getObjectBuffer, sniffImage } from '@/lib/storage';

export const WIDE = { width: 1200, height: 630 } as const;
export const SQUARE = { width: 1080, height: 1080 } as const;

let fonts: Promise<{ name: string; data: Buffer; weight: 700 | 800; style: 'normal' }[]> | null = null;
function loadFonts() {
  fonts ??= Promise.all(([700, 800] as const).map(async weight => ({
    name: 'Barlow',
    data: await readFile(path.join(process.cwd(), 'public', 'og', `barlow-condensed-${weight}.woff`)),
    weight,
    style: 'normal' as const,
  }))).catch(err => {
    fonts = null;
    throw err;
  });
  return fonts;
}

const hex = (c: string | null | undefined, d: string) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c!.toLowerCase() : d);

/** A team colour darkened enough for white text on top. */
function deep(c: string, keep = 0.45): string {
  const n = parseInt(c.slice(1), 16);
  const ch = (v: number) => Math.round(v * keep).toString(16).padStart(2, '0');
  return `#${ch((n >> 16) & 255)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

function readable(bg: string) {
  const n = parseInt(bg.slice(1), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.6 ? '#0f172a' : '#ffffff';
}

// the font has no star glyph: a drawn one
const STAR = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6-4.9-4.6 6.6-.8z" fill="#facc15"/></svg>').toString('base64')}`;

const DRAWABLE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml']);

/** The team's uploaded logo as a data URL, when it is a kind the renderer can draw. */
async function logoData(key: string | null): Promise<string | null> {
  if (!key) return null;
  try {
    const buf = await getObjectBuffer(key);
    if (!buf || buf.length > 2_000_000) return null;
    const type = sniffImage(buf);
    return type && DRAWABLE.has(type) ? `data:${type};base64,${buf.toString('base64')}` : null;
  } catch {
    return null;
  }
}

function shield(primary: string, secondary: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 44"><path d="M20 1.5 37.5 7v14.5c0 10.6-7.4 17.4-17.5 21-10.1-3.6-17.5-10.4-17.5-21V7L20 1.5Z" fill="${primary}" stroke="${secondary}" stroke-width="2.5"/></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

interface Side {
  team: TeamLite;
  logo: string | null;
  score: number;
  won: boolean;
  scorers: string;
}

function Logo({ side, size }: { side: Side; size: number }) {
  const t = side.team;
  if (side.logo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={side.logo} width={size} height={size} style={{ objectFit: 'contain' }} alt="" />;
  }
  const primary = hex(t.primaryColor, '#334155');
  const secondary = hex(t.secondaryColor, '#cbd5e1');
  const text = (t.abbr || t.name || '?').slice(0, 3).toUpperCase();
  return (
    <div style={{ display: 'flex', position: 'relative', width: size, height: size * 1.1, alignItems: 'center', justifyContent: 'center' }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={shield(primary, secondary)} width={size} height={size * 1.1} style={{ position: 'absolute', top: 0, left: 0 }} alt="" />
      <div style={{ display: 'flex', fontSize: size * (text.length > 2 ? 0.3 : 0.38), fontWeight: 800, color: readable(primary), marginTop: -size * 0.1 }}>{text}</div>
    </div>
  );
}

function fit(text: string, sizes: [number, number, number]): number {
  return text.length <= 10 ? sizes[0] : text.length <= 14 ? sizes[1] : sizes[2];
}

function TeamBlock({ side, logo, width, dim }: { side: Side; logo: number; width: number; dim: boolean }) {
  const t = side.team;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width, flexShrink: 0, opacity: dim ? 0.82 : 1 }}>
      <Logo side={side} size={logo} />
      {t.city ? (
        <div style={{ display: 'flex', marginTop: 22, fontSize: fit(t.city, [32, 28, 24]), fontWeight: 700, letterSpacing: 2, textTransform: 'uppercase', color: 'rgba(255,255,255,0.78)' }}>{t.city}</div>
      ) : null}
      <div style={{ display: 'flex', marginTop: t.city ? 2 : 22, fontSize: fit(t.name, [58, 48, 38]), fontWeight: 800, lineHeight: 1, textTransform: 'uppercase', textAlign: 'center' }}>{t.name}</div>
      {side.scorers ? (
        <div style={{ display: 'flex', marginTop: 14, fontSize: 24, fontWeight: 700, color: 'rgba(255,255,255,0.72)', textAlign: 'center', maxWidth: width }}>{side.scorers}</div>
      ) : null}
    </div>
  );
}

function scorersOf(d: NonNullable<Awaited<ReturnType<typeof gameDetail>>>, teamId: number): string {
  const counts = new Map<string, number>();
  for (const g of d.goals) {
    if (g.teamId !== teamId || !g.scorer) continue;
    const name = g.scorer.lastName || g.scorer.name;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const names = [...counts.entries()].map(([n, c]) => (c > 1 ? `${n} ${c}` : n));
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} …` : names.join(', ');
}

const en = translator('en');

/** What the picture says about the game, also used for its alt text (in t's language: English by default). */
export function shareStatus(g: GameRow, league: Pick<League, 'timezone' | 'rules'>, t: Translator = en): { label: string; tone: 'final' | 'live' | 'upcoming' | 'off' } {
  if (g.status === 'final') return { label: finalText(t, g.finalType === 'OT' || g.finalType === 'SO' ? g.finalType : null), tone: 'final' };
  if (g.status === 'live') {
    const p = periodText(t, g.period, league.rules.periods.count);
    return { label: `${t('Live')}${p ? ` · ${p}${g.intermission ? ` ${t('int.|intermission')}` : ''}` : ''}`, tone: 'live' };
  }
  if (g.status === 'postponed') return { label: t('Postponed'), tone: 'off' };
  if (g.status === 'cancelled') return { label: t('Cancelled'), tone: 'off' };
  return { label: g.date === todayIn(league.timezone) ? t('Game day') : dayText(t, g.date, 'short'), tone: 'upcoming' };
}

export function shareAlt(g: GameRow, league: Pick<League, 'name' | 'timezone' | 'rules'>, away: TeamLite, home: TeamLite, t: Translator = en): string {
  const A = `${away.city ? `${away.city} ` : ''}${away.name}`;
  const H = `${home.city ? `${home.city} ` : ''}${home.name}`;
  const st = shareStatus(g, league, t);
  if (g.status === 'final' || g.status === 'live') return `${st.label}: ${A} ${g.awayScore}, ${H} ${g.homeScore} (${league.name})`;
  const vars = { away: A, home: H, date: dayText(t, g.date, 'long'), time: timeText(t, g.time), league: league.name };
  return g.time ? t('{away} at {home}, {date} at {time} ({league})', vars) : t('{away} at {home}, {date} ({league})', vars);
}

const PILL: Record<'final' | 'live' | 'upcoming' | 'off', { bg: string; fg: string }> = {
  final: { bg: '#ffffff', fg: '#0f172a' },
  live: { bg: '#dc2626', fg: '#ffffff' },
  upcoming: { bg: 'rgba(255,255,255,0.16)', fg: '#ffffff' },
  off: { bg: '#f59e0b', fg: '#1c1917' },
};

/**
 * The picture for one game, or null when there is no such game in a public league.
 * version: the game's version the link was made for (the picture is then cached for good).
 */
export async function gameShareImage(gameId: number, opts: { square?: boolean; version?: string | null } = {}): Promise<Response | null> {
  const g = await getGame(gameId);
  if (!g) return null;
  const league = await getLeagueById(g.leagueId);
  if (!league || league.status !== 'active') return null;
  const d = await gameDetail(league, g.id);
  if (!d) return null;
  const t = translator(leagueLocale(league.settings));

  const played = g.status === 'final' || g.status === 'live';
  const [awayLogo, homeLogo, site, fontData] = await Promise.all([
    logoData(d.away.logoKey), logoData(d.home.logoKey), leagueAbsoluteUrl(league), loadFonts(),
  ]);
  const away: Side = { team: d.away, logo: awayLogo, score: g.awayScore, won: g.status === 'final' && g.awayScore > g.homeScore, scorers: played ? scorersOf(d, g.awayTeamId) : '' };
  const home: Side = { team: d.home, logo: homeLogo, score: g.homeScore, won: g.status === 'final' && g.homeScore > g.awayScore, scorers: played ? scorersOf(d, g.homeTeamId) : '' };
  const st = shareStatus(g, league, t);
  const dims = opts.square ? SQUARE : WIDE;
  const sq = !!opts.square;
  const awayBg = deep(hex(d.away.primaryColor, '#334155'));
  const homeBg = deep(hex(d.home.primaryColor, '#334155'));
  const venue = g.venueName || null;
  const where = [dayText(t, g.date, 'medium'), venue].filter(Boolean).join(' · ');
  const leagueLine = `${league.shortName || league.name}${g.gameType === 'playoff' ? ` · ${t('Playoffs')}` : ''}`;
  const brand = site.replace(/^https?:\/\//, '');
  const stars = sq && g.status === 'final' ? d.stars.filter((s): s is NonNullable<typeof s> => !!s) : [];
  const logo = sq ? 210 : 176;
  const teamWidth = sq ? 420 : 330;
  const scoreSize = sq ? 230 : 196;

  const center = played ? (
    <div style={{ display: 'flex', alignItems: 'center', fontSize: scoreSize, fontWeight: 800, lineHeight: 1 }}>
      <div style={{ display: 'flex', flexShrink: 0, opacity: g.status === 'final' && !away.won ? 0.55 : 1 }}>{String(g.awayScore)}</div>
      <div style={{ display: 'flex', fontSize: scoreSize * 0.55, margin: '0 26px', opacity: 0.4 }}>–</div>
      <div style={{ display: 'flex', flexShrink: 0, opacity: g.status === 'final' && !home.won ? 0.55 : 1 }}>{String(g.homeScore)}</div>
    </div>
  ) : g.status === 'scheduled' ? (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div style={{ display: 'flex', fontSize: 40, fontWeight: 700, letterSpacing: 4, opacity: 0.6 }}>VS</div>
      <div style={{ display: 'flex', fontSize: g.time ? 104 : 72, fontWeight: 800, lineHeight: 1.05 }}>{g.time ? timeText(t, g.time) : t('Time TBA')}</div>
    </div>
  ) : (
    <div style={{ display: 'flex', fontSize: 44, fontWeight: 700, letterSpacing: 4, opacity: 0.6 }}>VS</div>
  );

  const tree = (
    <div
      style={{
        width: '100%', height: '100%', display: 'flex', flexDirection: 'column', color: '#ffffff', fontFamily: 'Barlow',
        backgroundColor: '#0b1220',
        backgroundImage: `linear-gradient(${sq ? 100 : 112}deg, ${awayBg} 0%, ${awayBg} 40%, #0b1220 50%, ${homeBg} 60%, ${homeBg} 100%)`,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: sq ? '56px 64px 0' : '40px 56px 0' }}>
        <div style={{ display: 'flex', fontSize: 30, fontWeight: 700, letterSpacing: 3, textTransform: 'uppercase', color: 'rgba(255,255,255,0.85)' }}>{leagueLine}</div>
        <div style={{ display: 'flex', fontSize: 30, fontWeight: 800, letterSpacing: 2, textTransform: 'uppercase', padding: '8px 22px', borderRadius: 999, backgroundColor: PILL[st.tone].bg, color: PILL[st.tone].fg }}>{st.label}</div>
      </div>

      {sq ? (
        <div style={{ display: 'flex', flex: 1, flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '0 64px' }}>
          <div style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <TeamBlock side={away} logo={logo} width={teamWidth} dim={g.status === 'final' && !away.won} />
            <TeamBlock side={home} logo={logo} width={teamWidth} dim={g.status === 'final' && !home.won} />
          </div>
          <div style={{ display: 'flex', marginTop: 30 }}>{center}</div>
        </div>
      ) : (
        <div style={{ display: 'flex', flex: 1, alignItems: 'center', justifyContent: 'space-between', padding: '0 48px' }}>
          <TeamBlock side={away} logo={logo} width={teamWidth} dim={g.status === 'final' && !away.won} />
          <div style={{ display: 'flex', flexGrow: 1, flexShrink: 0, justifyContent: 'center' }}>{center}</div>
          <TeamBlock side={home} logo={logo} width={teamWidth} dim={g.status === 'final' && !home.won} />
        </div>
      )}

      {stars.length ? (
        <div style={{ display: 'flex', justifyContent: 'center', gap: 34, padding: '0 64px 26px', fontSize: 28, fontWeight: 700 }}>
          {stars.map((s, i) => (
            <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ display: 'flex', gap: 2 }}>
                {Array.from({ length: 3 - i }, (_, k) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={k} src={STAR} width={24} height={24} alt="" />
                ))}
              </div>
              <div style={{ display: 'flex' }}>{s.lastName || s.name}{s.team?.abbr ? ` (${s.team.abbr})` : ''}</div>
            </div>
          ))}
        </div>
      ) : null}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: sq ? '0 64px 52px' : '0 56px 36px', fontSize: 28, fontWeight: 700, color: 'rgba(255,255,255,0.72)' }}>
        <div style={{ display: 'flex' }}>{where}</div>
        <div style={{ display: 'flex' }}>{brand}</div>
      </div>
    </div>
  );

  const current = opts.version != null && opts.version === String(g.version);
  return new ImageResponse(tree, {
    ...dims,
    fonts: fontData,
    headers: {
      // a link made for this version of the game never changes; anything else is re-drawn soon
      'cache-control': current && g.status !== 'live' ? 'public, max-age=31536000, immutable' : 'public, max-age=60',
    },
  });
}
