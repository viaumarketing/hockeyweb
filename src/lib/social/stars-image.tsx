// The players-of-the-week (or month) picture: square 1080×1080 for Instagram and the league's own
// posts, wide 1200×630 for links and X. The league's logo and colours, "Players of the week ·
// Dec 7–13, 2026", and the four approved picks, each with their photo (or initials in their team's
// colour), name, team and a short stat line. Drawn with next/og; only approved picks are drawn. In
// the league's language.
import 'server-only';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ImageResponse } from 'next/og';
import { leaguePlanState } from '@/lib/billing/standing';
import { translator } from '@/lib/i18n';
import { leagueLocale } from '@/lib/i18n/server';
import { getLeagueBySlug, leagueAbsoluteUrl } from '@/lib/leagues';
import type { StarPeriod } from '@/lib/people/star-rules';
import { approvedStars, periodPicks, type ShownPeriod, type ShownPick } from '@/lib/people/stars';
import { periodNameIn, slotLabel, starShortIn, starsTitle } from '@/lib/site/star-text';
import { getObjectBuffer } from '@/lib/storage';
import { imageData } from './jpeg';

export const STARS_SQUARE = { width: 1080, height: 1080 } as const;
export const STARS_WIDE = { width: 1200, height: 630 } as const;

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
const lum = (c: string) => {
  const n = parseInt(c.slice(1), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
};
/** A colour darkened enough for white text on top. */
function deep(c: string, keep = 0.42): string {
  const n = parseInt(c.slice(1), 16);
  const ch = (v: number) => Math.round(v * keep).toString(16).padStart(2, '0');
  return `#${ch((n >> 16) & 255)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

async function stored(key: string | null, size: number, fit: 'cover' | 'contain'): Promise<string | null> {
  if (!key) return null;
  try {
    return await imageData(await getObjectBuffer(key), size, fit);
  } catch {
    return null;
  }
}

const initials = (p: Pick<ShownPick, 'firstName' | 'lastName' | 'name'>) =>
  (`${p.firstName?.[0] ?? ''}${p.lastName?.[0] ?? ''}` || p.name.slice(0, 2)).toUpperCase();

/** A name's size, so a long one still fits on two lines. */
const nameSize = (name: string, sizes: [number, number, number, number]) =>
  name.length <= 14 ? sizes[0] : name.length <= 18 ? sizes[1] : name.length <= 24 ? sizes[2] : sizes[3];

interface Drawn {
  pick: ShownPick;
  photo: string | null;
  teamLogo: string | null;
}

function Face({ d, size }: { d: Drawn; size: number }) {
  const team = hex(d.pick.team?.primaryColor, '#334155');
  if (d.photo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={d.photo} width={size} height={size} style={{ borderRadius: size, border: `${Math.round(size / 25)}px solid ${team}`, objectFit: 'cover' }} alt="" />;
  }
  return (
    <div style={{
      display: 'flex', width: size, height: size, borderRadius: size, alignItems: 'center', justifyContent: 'center', flexShrink: 0,
      backgroundColor: team, color: lum(team) > 0.6 ? '#0f172a' : '#ffffff', fontSize: size * 0.4, fontWeight: 800,
      border: `${Math.round(size / 25)}px solid rgba(255,255,255,0.85)`,
    }}>
      {initials(d.pick)}
    </div>
  );
}

function TeamLine({ d, size, abbr }: { d: Drawn; size: number; abbr?: boolean }) {
  const t = d.pick.team;
  if (!t) return null;
  const label = abbr ? (t.abbr || t.name) : `${t.city ? `${t.city} ` : ''}${t.name}`;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: size * 0.35, fontSize: size, fontWeight: 700, color: 'rgba(255,255,255,0.78)' }}>
      {d.teamLogo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={d.teamLogo} width={size * 1.3} height={size * 1.3} style={{ objectFit: 'contain' }} alt="" />
      ) : (
        <div style={{ display: 'flex', width: size * 0.5, height: size * 1.1, borderRadius: 4, backgroundColor: hex(t.primaryColor, '#94a3b8') }} />
      )}
      <div style={{ display: 'flex' }}>{label}</div>
    </div>
  );
}

export interface StarsImageOptions {
  wide?: boolean;
  /** the approval the link was made for: the picture is then cached for good */
  version?: string | null;
}

/** The picture of a league's approved players of a week or month; null when there's nothing approved to draw. */
export async function starsImage(slug: string, period: StarPeriod, start: string, o: StarsImageOptions = {}): Promise<Response | null> {
  const league = await getLeagueBySlug(slug);
  if (!league || league.status !== 'active') return null;
  if ((await leaguePlanState(league.id)).standing.sitePaused) return null;
  const rows = await periodPicks(league.id, period, start);
  const approvedAt = rows.find(r => r.approvedAt)?.approvedAt;
  if (!approvedAt) return null;
  const shown: ShownPeriod | undefined = (await approvedStars(league, period, rows[0].seasonId)).find(p => p.start === start);
  if (!shown?.picks.length) return null;

  const wide = !!o.wide;
  const dims = wide ? STARS_WIDE : STARS_SQUARE;
  const face = wide ? 132 : 150;
  const [fontData, logo, site, drawn] = await Promise.all([
    loadFonts(),
    stored(league.logoKey, wide ? 168 : 240, 'contain'),
    leagueAbsoluteUrl(league),
    Promise.all(shown.picks.map(async (pick): Promise<Drawn> => ({
      pick,
      photo: await stored(pick.photoKey, face * 2, 'cover'),
      teamLogo: await stored(pick.team?.logoKey ?? null, 72, 'contain'),
    }))),
  ]);

  const primary = hex(league.primaryColor, '#0b2346');
  const secondary = hex(league.secondaryColor, '#c8102e');
  const accent = lum(secondary) < 0.3 ? '#ffffff' : secondary;
  const bg = deep(primary);
  const t = translator(leagueLocale(league.settings));
  const title = starsTitle(t, period);
  const periodLine = periodNameIn(t, period, shown.start, shown.end);
  const leagueName = league.shortName || league.name;
  const brand = site.replace(/^https?:\/\//, '');

  const header = (
    <div style={{ display: 'flex', alignItems: 'center', gap: wide ? 24 : 32 }}>
      {logo ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logo} width={wide ? 84 : 120} height={wide ? 84 : 120} style={{ objectFit: 'contain' }} alt="" />
      ) : null}
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', fontSize: wide ? 24 : 30, fontWeight: 700, letterSpacing: 3, textTransform: 'uppercase', color: 'rgba(255,255,255,0.75)' }}>{leagueName}</div>
        <div style={{ display: 'flex', fontSize: wide ? 58 : 84, fontWeight: 800, lineHeight: 1, textTransform: 'uppercase' }}>{title}</div>
        <div style={{ display: 'flex', fontSize: wide ? 28 : 40, fontWeight: 700, color: accent, marginTop: 4 }}>{periodLine}</div>
      </div>
    </div>
  );

  const square = (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 24, marginTop: 48 }}>
      {drawn.map(d => (
        <div key={d.pick.slot} style={{
          display: 'flex', flexDirection: 'column', justifyContent: 'space-between', width: 464, height: 330, padding: '28px 30px', borderRadius: 26,
          backgroundColor: 'rgba(255,255,255,0.09)', borderLeft: `12px solid ${hex(d.pick.team?.primaryColor, accent)}`,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
            <Face d={d} size={face} />
            <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', fontSize: 26, fontWeight: 800, letterSpacing: 3, textTransform: 'uppercase', color: accent }}>{slotLabel(t, d.pick.slot)}</div>
              <div style={{ display: 'flex', fontSize: nameSize(d.pick.name, [46, 40, 34, 30]), fontWeight: 800, lineHeight: 1.02, marginTop: 4 }}>{d.pick.name}</div>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <TeamLine d={d} size={26} />
            <div style={{ display: 'flex', fontSize: 36, fontWeight: 800 }}>{starShortIn(t, d.pick.line)}</div>
          </div>
        </div>
      ))}
    </div>
  );

  const row = (
    <div style={{ display: 'flex', gap: 20, marginTop: 32 }}>
      {drawn.map(d => (
        <div key={d.pick.slot} style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', width: 261, height: 368, padding: '22px 16px 20px', borderRadius: 22,
          backgroundColor: 'rgba(255,255,255,0.09)', borderTop: `10px solid ${hex(d.pick.team?.primaryColor, accent)}`,
        }}>
          <Face d={d} size={face} />
          <div style={{ display: 'flex', fontSize: 22, fontWeight: 800, letterSpacing: 3, textTransform: 'uppercase', color: accent, marginTop: 14 }}>{slotLabel(t, d.pick.slot)}</div>
          <div style={{ display: 'flex', flex: 1, alignItems: 'center', textAlign: 'center', fontSize: nameSize(d.pick.name, [34, 30, 26, 23]), fontWeight: 800, lineHeight: 1.02 }}>{d.pick.name}</div>
          <TeamLine d={d} size={20} abbr />
          <div style={{ display: 'flex', fontSize: 23, fontWeight: 800, marginTop: 8, textAlign: 'center' }}>{starShortIn(t, d.pick.line)}</div>
        </div>
      ))}
    </div>
  );

  const tree = (
    <div style={{
      width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', color: '#ffffff', fontFamily: 'Barlow',
      backgroundColor: bg, backgroundImage: `linear-gradient(150deg, ${bg} 0%, ${bg} 45%, #0b1220 100%)`, padding: wide ? '36px 48px 28px' : '60px 64px 48px',
    }}>
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {header}
        {wide ? row : square}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', fontSize: wide ? 22 : 28, fontWeight: 700, color: 'rgba(255,255,255,0.7)' }}>{brand}</div>
    </div>
  );

  const current = o.version != null && o.version === String(approvedAt.getTime());
  return new ImageResponse(tree, {
    ...dims,
    fonts: fontData,
    headers: { 'cache-control': current ? 'public, max-age=31536000, immutable' : 'public, max-age=300' },
  });
}

/** The picture's file name for a download. */
export function starsFileName(period: StarPeriod, start: string, jpeg: boolean): string {
  return `players-of-the-${period}-${period === 'month' ? start.slice(0, 7) : start}.${jpeg ? 'jpg' : 'png'}`;
}
