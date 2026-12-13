// Watch time from the player: POST {v: view id, g: game id, k: 'live' | 'replay', s: seconds}
// every 30 seconds while a video plays (sendBeacon sends it as text/plain when the page is left).
// Each report adds at most a minute, and only to a game the viewer may watch and that has video.
import { allow } from '@/lib/auth/rate-limit';
import { clientIp, getViewer } from '@/lib/auth/viewer';
import { watchAccess } from '@/lib/video/access';
import { pingTarget } from '@/lib/video/ping';
import { recordPing, VIEW_ID_RE, viewExists } from '@/lib/video/views';

export const dynamic = 'force-dynamic';

const reply = (body: Record<string, unknown>, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(req: Request) {
  const raw = await req.text();
  if (raw.length > 1024) return reply({ error: 'Too large' }, 413);
  let b: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
    b = parsed as Record<string, unknown>;
  } catch {
    return reply({ error: 'Send a JSON object' }, 400);
  }
  const viewId = typeof b.v === 'string' ? b.v : '';
  const gameId = Number(b.g);
  const kind = b.k === 'live' || b.k === 'replay' ? b.k : null;
  const seconds = Number(b.s);
  if (!VIEW_ID_RE.test(viewId) || !Number.isSafeInteger(gameId) || gameId <= 0 || !kind || !Number.isFinite(seconds) || seconds < 0) {
    return reply({ error: 'Expected {v, g, k, s}' }, 400);
  }

  const viewer = await getViewer();
  const ip = (await clientIp()) || 'unknown';
  // one viewer reports about 20 times in 10 minutes; a household or a rink shares an address
  const okIp = await allow(`vping:ip:${ip}`, 600, 600);
  const okUser = viewer ? await allow(`vping:u:${viewer.id}`, 60, 600) : true;
  if (!okIp || !okUser) return reply({ error: 'Too many reports' }, 429);

  const target = await pingTarget(gameId, kind);
  if (!target) return reply({ error: 'That game has no video to watch' }, 404);
  const access = await watchAccess(viewer, target.league, target.game, kind);
  if (!access.ok) return reply({ error: access.reason === 'signin' ? 'Sign in to watch' : 'A pass is needed to watch' }, 403);
  // each page load, part or reload starts a view; many more than that is a script making new
  // views to collect their opening credit
  if (!(await viewExists(viewId))) {
    const fresh = viewer ? await allow(`vping:new:u${viewer.id}`, 20, 600) : await allow(`vping:new:ip${ip}`, 120, 600);
    if (!fresh) return reply({ error: 'Too many new views' }, 429);
  }

  const total = await recordPing({
    viewId, userId: viewer?.id ?? null, leagueId: target.league.id, gameId, kind, purchaseId: access.purchaseId, claimed: seconds,
  });
  if (total == null) return reply({ error: 'That view belongs to another game or person' }, 409);
  return reply({ ok: true, seconds: total });
}
