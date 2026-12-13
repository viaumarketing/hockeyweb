// The league app's icon (192 or 512 pixels square): the league's logo on its colour, or its
// abbreviation when it has no logo. ?maskable=1 leaves the safe margin a maskable icon needs.
import { ImageResponse } from 'next/og';
import { resolveSite } from '@/lib/leagues';
import { getObjectBuffer, sniffImage } from '@/lib/storage';
import { contrastText, safeColor } from '@/lib/text';

export const dynamic = 'force-dynamic';
const SIZES = new Set([192, 512]);
const DRAWABLE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/svg+xml']);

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

export async function GET(req: Request, { params }: RouteContext<'/[league]/app-icon/[size]'>) {
  const { league: seg, size: raw } = await params;
  const size = Number(raw);
  const site = SIZES.has(size) ? await resolveSite(seg) : null;
  if (!site || site.league.status !== 'active') return new Response('Not found', { status: 404 });
  const l = site.league;
  const bg = safeColor(l.primaryColor, '#0b2346');
  const pad = new URL(req.url).searchParams.get('maskable') ? 0.2 : 0.1;
  const logo = await logoData(l.logoKey);
  const inner = Math.round(size * (1 - pad * 2));
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: logo ? '#ffffff' : bg }}>
        {logo
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={logo} alt="" width={inner} height={inner} style={{ objectFit: 'contain' }} />
          : <span style={{ color: contrastText(bg), fontSize: Math.round(inner / Math.max(2, (l.abbreviation || 'HL').length) * 1.2), fontWeight: 800 }}>{(l.abbreviation || 'HL').slice(0, 4)}</span>}
      </div>
    ),
    { width: size, height: size, headers: { 'Cache-Control': 'public, max-age=86400' } },
  );
}
