'use server';
// Fans & alerts: the league's alert settings, a test alert to the admin's own devices, and a copy
// of the daily report.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { withActor } from '@/db/actor';
import { GAMEDAY_HOURS, REPORT_HOURS } from '@/lib/accounts/alert-settings';
import { claimAlert } from '@/lib/accounts/alerts';
import { devicesOf, notePush, pushTo } from '@/lib/accounts/push';
import { allow } from '@/lib/auth/rate-limit';
import { invalidateLeague } from '@/lib/cache';
import { env } from '@/lib/env';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { sendMail } from '@/lib/mail';
import { actorFor, officeAdmin, toId } from '@/lib/office/context';
import { saveAlertSettings } from '@/lib/office/fans';
import { buildReport } from '@/lib/people/daily-report';
import { leagueTeams } from '@/lib/people/discipline';

const hour = (allowed: number[]) => z.coerce.number().int().refine(h => allowed.includes(h), 'Pick an hour from the list');
const schema = z.object({
  alertsOn: f.bool(),
  gamedayHour: hour(GAMEDAY_HOURS),
  reportOn: f.bool(),
  reportHour: hour(REPORT_HOURS),
  reportAdmins: f.bool(),
});

export async function saveFanSettings(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await officeAdmin(slug);
  const parsed = parseForm(schema, fd);
  if (!parsed.ok) return parsed.state;
  const d = parsed.data;
  await withActor(await actorFor(o, 'fans'), tx => saveAlertSettings(tx, o.league.id,
    { on: d.alertsOn, gamedayHour: d.gamedayHour }, { on: d.reportOn, hour: d.reportHour, admins: d.reportAdmins }));
  invalidateLeague(o.league.id);
  return { ok: true, message: d.alertsOn ? 'Saved.' : 'Saved. Fans won’t get alerts about the league’s games until you turn them back on.' };
}

export async function sendTestAlert(slug: string): Promise<void> {
  const o = await officeAdmin(slug);
  const back = `${o.base}/fans`;
  if (!(await allow(`fans-test:${o.viewer.id}`, 6, 600))) redirect(withFlash(back, { err: 'That’s a lot of tests. Wait a few minutes, then try again.' }));
  if (!(await devicesOf(o.viewer.id)).length) {
    redirect(withFlash(back, { err: 'Alerts aren’t on for any of your devices yet. Turn them on in your account (Following & alerts), then try again.' }));
  }
  const name = o.league.shortName || o.league.name;
  const key = `test:${o.league.id}:u${o.viewer.id}:${Date.now()}`;
  await claimAlert(key, { kind: 'test', leagueId: o.league.id, title: `Test alert from ${name}`, emails: 0 });
  const r = await pushTo([o.viewer.id], {
    title: `Test alert from ${name}`, body: 'Fans get alerts like this one for goals and final scores.', url: `${env.appUrl}${back}`, tag: 'test',
  }, { ttl: 600, urgency: 'high' });
  await notePush(key, r);
  redirect(withFlash(back, r.delivered
    ? { ok: `Sent to ${r.delivered === 1 ? 'your device' : `${r.delivered} of your devices`}. It should show in a few seconds.` }
    : { err: 'The alert services didn’t take it. Turn alerts off and on again on your device.' }));
}

export async function sendReportCopy(slug: string, fd: FormData): Promise<void> {
  const o = await officeAdmin(slug);
  const asked = toId(fd.get('team'));
  const team = asked && (await leagueTeams(o.league.id)).has(asked) ? asked : null;
  const back = `${o.base}/fans/report${team ? `?team=${team}` : ''}`;
  if (!(await allow(`report-copy:${o.viewer.id}`, 10, 3600))) redirect(withFlash(back, { err: 'That’s a lot of copies. Wait a while, then try again.' }));
  const r = await buildReport(o.league, team ? { admin: false, teamIds: [team] } : { admin: true, teamIds: [] });
  await sendMail({ ...r, subject: `Copy: ${r.subject}`, to: o.viewer.email, userId: o.viewer.id, leagueId: o.league.id, kind: 'report-copy' });
  redirect(withFlash(back, { ok: `A copy is on its way to ${o.viewer.email}.` }));
}
