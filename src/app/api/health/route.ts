// Railway's health check (railway.json → healthcheckPath). Healthy once the app has booted and the
// database answers; a new deployment only takes traffic after this says so.
import { pool } from '@/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  const started = Date.now();
  try {
    await pool.query('select 1');
    return Response.json(
      { ok: true, db: 'up', ms: Date.now() - started },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    console.error('[health] database check failed:', (err as Error).message);
    return Response.json({ ok: false, db: 'down' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
