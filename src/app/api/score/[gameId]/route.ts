// The scoring console's API. GET: the game sheet and everything the console needs. POST: one
// command ({ requestId, command }), saved exactly once however many times the device sends it.
import type { NextRequest } from 'next/server';
import { clientIp, getViewer } from '@/lib/auth/viewer';
import { RequestSchema } from '@/lib/scoring/commands';
import { CommandError } from '@/lib/scoring/reducer';
import { loadConsoleState, runCommand } from '@/lib/scoring/server';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

function gameIdOf(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n < 2_147_483_647 ? n : null;
}

export async function GET(_req: NextRequest, ctx: RouteContext<'/api/score/[gameId]'>) {
  const id = gameIdOf((await ctx.params).gameId);
  if (!id) return json({ error: 'That game was not found.' }, 404);
  const res = await loadConsoleState(id, await getViewer());
  if ('error' in res) return json({ error: res.error }, res.status);
  return json({ state: res.state });
}

export async function POST(req: NextRequest, ctx: RouteContext<'/api/score/[gameId]'>) {
  // only the console's own pages send commands (the session cookie is SameSite=Lax as well)
  if (req.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Requests from other sites are not accepted.' }, 403);
  if (!(req.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return json({ error: 'Send the command as JSON.' }, 415);
  const id = gameIdOf((await ctx.params).gameId);
  if (!id) return json({ error: 'That game was not found.' }, 404);
  const viewer = await getViewer();
  if (!viewer) return json({ error: 'Your sign-in ended. Sign in again: nothing on this device is lost.' }, 401);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'That request could not be read.' }, 400);
  }
  const parsed = RequestSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return json({ error: issue ? `${issue.path.join('.') || 'command'}: ${issue.message}` : 'That command could not be read.' }, 400);
  }
  try {
    const out = await runCommand({ gameId: id, requestId: parsed.data.requestId, command: parsed.data.command, viewer, ip: await clientIp() });
    return json({
      ok: true, repeat: out.repeat, createdId: out.createdId, sheet: out.sheet, roster: out.roster, reports: out.reports,
      submissions: out.submissions ?? null, serverNow: Date.now(),
    });
  } catch (err) {
    if (err instanceof CommandError) return json({ error: err.message }, err.status);
    console.error('[score] command failed:', err);
    return json({ error: 'The server could not save that. The console will try again.' }, 500);
  }
}
