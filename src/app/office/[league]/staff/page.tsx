import type { Metadata } from 'next';
import { asc, eq } from 'drizzle-orm';
import { Mail, RefreshCw, ShieldCheck, Trash2, UserPlus, Users, X } from 'lucide-react';
import { FormFooter, StateForm, TextField } from '@/components/people/form';
import { RoleFields } from '@/components/people/RoleFields';
import { Avatar } from '@/components/ui/Avatar';
import { Badge, type Tone } from '@/components/ui/Badge';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { leagueMembers, teams, users } from '@/db/schema';
import type { LeagueRole } from '@/db/schema/leagues';
import { ROLE_LABELS } from '@/lib/auth/permissions';
import { formatDay, formatStamp, localParts, relativeTime } from '@/lib/dates';
import { adminOffice } from '@/lib/people/context';
import { INVITE_DAYS, pendingInvites } from '@/lib/people/invites';
import { cancelInvite, changeRole, inviteStaff, removeRole, resendInvite } from './actions';

export const metadata: Metadata = { title: 'Staff & roles' };

const ROLE_ORDER: LeagueRole[] = ['admin', 'editor', 'scorekeeper', 'team'];
const ROLE_TONE: Record<LeagueRole, Tone> = { admin: 'brand', editor: 'purple', scorekeeper: 'blue', team: 'green' };
const ROLE_HELP: [LeagueRole, string][] = [
  ['admin', 'Everything in the office: settings, rules, schedule, rosters, discipline, video and the store, and these roles.'],
  ['editor', 'News, sponsors and the media library.'],
  ['scorekeeper', 'Scores any game in the live console and keeps the officials of each game, until the game is signed off.'],
  ['team', 'Their team’s roster and stories, and their own team’s games until they are final.'],
];

export default async function StaffPage({ params }: PageProps<'/office/[league]/staff'>) {
  const o = await adminOffice((await params).league);
  const { league } = o;
  const [rows, teamRows, invites] = await Promise.all([
    db.select({
      id: leagueMembers.id, role: leagueMembers.role, teamId: leagueMembers.teamId, since: leagueMembers.createdAt,
      userId: users.id, email: users.email, name: users.name, avatarKey: users.avatarKey, lastLoginAt: users.lastLoginAt,
      twoStep: users.totpEnabledAt, disabledAt: users.disabledAt,
    }).from(leagueMembers).innerJoin(users, eq(users.id, leagueMembers.userId)).where(eq(leagueMembers.leagueId, league.id)),
    db.select({ id: teams.id, city: teams.city, name: teams.name, active: teams.active }).from(teams)
      .where(eq(teams.leagueId, league.id)).orderBy(asc(teams.city), asc(teams.name)),
    pendingInvites(league.id),
  ]);
  const teamName = new Map(teamRows.map(t => [t.id, `${t.city || ''} ${t.name}`.trim()]));
  const teamOptions = teamRows.filter(t => t.active).map(t => ({ id: t.id, name: teamName.get(t.id)! }));

  // one entry per person, their roles in order
  const people = new Map<number, { userId: number; email: string; name: string | null; avatarKey: string | null; lastLoginAt: Date | null; twoStep: boolean; disabled: boolean; roles: typeof rows }>();
  for (const r of rows) {
    const p = people.get(r.userId) ?? { userId: r.userId, email: r.email, name: r.name, avatarKey: r.avatarKey, lastLoginAt: r.lastLoginAt, twoStep: !!r.twoStep, disabled: !!r.disabledAt, roles: [] };
    p.roles.push(r);
    people.set(r.userId, p);
  }
  const rank = (role: string) => ROLE_ORDER.indexOf(role as LeagueRole);
  const list = [...people.values()].map(p => ({ ...p, roles: p.roles.sort((a, b) => rank(a.role) - rank(b.role) || (teamName.get(a.teamId ?? 0) || '').localeCompare(teamName.get(b.teamId ?? 0) || '')) }))
    .sort((a, b) => rank(a.roles[0].role) - rank(b.roles[0].role) || (a.name || a.email).localeCompare(b.name || b.email));
  const admins = rows.filter(r => r.role === 'admin' && !r.disabledAt).length;

  return (
    <>
      <PageHeader title="Staff & roles" subtitle="The people who run the league with you. Everyone signs in with their own account; an invitation gives them their role once they accept it." />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardHeader title="Invite someone" subtitle={`They get an email with a link that works for ${INVITE_DAYS} days. New people create their account from it.`} />
            <CardBody>
              <StateForm action={inviteStaff.bind(null, league.slug)} className="space-y-4">
                <TextField name="email" type="email" label="Email address" autoComplete="off" maxLength={254} placeholder="name@example.com" />
                <RoleFields teams={teamOptions} idPrefix="invite" />
                <FormFooter className="mt-2 pt-4">
                  <SubmitButton icon={<UserPlus className="size-4" />} pendingText="Sending…">Send invitation</SubmitButton>
                </FormFooter>
              </StateForm>
            </CardBody>
          </Card>

          {invites.length > 0 && (
            <Card>
              <CardHeader title="Waiting for an answer" subtitle="Invitations not yet accepted." />
              <ul className="divide-y divide-slate-100 border-t border-slate-100">
                {invites.map(i => (
                  <li key={i.tokenHash} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-500"><Mail className="size-4" /></span>
                    <div className="min-w-0 flex-1 basis-56">
                      <p className="truncate font-medium text-slate-900">{i.email}</p>
                      <p className="text-xs text-slate-500">
                        <Badge tone={ROLE_TONE[i.role]} className="mr-1.5">{i.role === 'team' ? `Team manager · ${i.teamName ?? 'a team'}` : ROLE_LABELS[i.role]}</Badge>
                        Sent {relativeTime(i.createdAt)}{i.invitedByName ? ` by ${i.invitedByName}` : ''} · works until {formatStamp(i.expiresAt, league.timezone)}
                      </p>
                    </div>
                    <div className="ml-auto flex items-center gap-1">
                      <form action={resendInvite.bind(null, league.slug, i.tokenHash)}>
                        <SubmitButton variant="ghost" size="sm" icon={<RefreshCw className="size-4" />} pendingText="Sending…">Resend</SubmitButton>
                      </form>
                      <form action={cancelInvite.bind(null, league.slug, i.tokenHash)}>
                        <SubmitButton variant="ghost" size="sm" icon={<X className="size-4" />} confirm={`Cancel the invitation to ${i.email}? Its link stops working.`}>Cancel</SubmitButton>
                      </form>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card>
            <CardHeader title="People with a role" subtitle={`${people.size} ${people.size === 1 ? 'person' : 'people'} · ${admins} admin${admins === 1 ? '' : 's'}`} />
            {list.length === 0 ? (
              <CardBody>
                <Empty icon={<Users />} title="Nobody has a role yet">Invite the people who run the league: admins, editors, scorekeepers and team managers.</Empty>
              </CardBody>
            ) : (
              <ul className="divide-y divide-slate-100 border-t border-slate-100">
                {list.map(p => (
                  <li key={p.userId} className="px-4 py-4 sm:px-6">
                    <div className="flex items-start gap-3">
                      <Avatar name={p.name || p.email} photoKey={p.avatarKey} size={40} />
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-semibold text-slate-900">{p.name || p.email.split('@')[0]}</span>
                          {p.userId === o.viewer.id && <Badge>You</Badge>}
                          {p.twoStep && <Badge tone="green"><ShieldCheck className="size-3" /> Two-step sign-in</Badge>}
                          {p.disabled && <Badge tone="red">Account turned off</Badge>}
                        </p>
                        <p className="truncate text-sm text-slate-500">
                          {p.email} · {p.lastLoginAt ? `last signed in ${relativeTime(p.lastLoginAt)}` : 'never signed in'}
                        </p>
                        <ul className="mt-3 space-y-2">
                          {p.roles.map(r => {
                            const role = r.role as LeagueRole;
                            const label = role === 'team' ? `Team manager · ${teamName.get(r.teamId ?? 0) ?? 'no team'}` : ROLE_LABELS[role];
                            const lastAdmin = role === 'admin' && admins <= 1 && !r.disabledAt;
                            return (
                              <li key={r.id} className="rounded-lg border border-slate-200 bg-slate-50/60">
                                <details className="group">
                                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2 text-sm [&::-webkit-details-marker]:hidden">
                                    <Badge tone={ROLE_TONE[role]}>{label}</Badge>
                                    <span className="text-xs text-slate-500">since {formatDay(localParts(r.since, league.timezone).date, 'medium')}</span>
                                    <span className="ml-auto text-xs font-medium text-brand group-open:hidden">Change</span>
                                    <span className="ml-auto hidden text-xs font-medium text-slate-500 group-open:inline">Close</span>
                                  </summary>
                                  <div className="border-t border-slate-200 bg-white px-3 py-3">
                                    <StateForm action={changeRole.bind(null, league.slug, r.id)} className="space-y-3">
                                      <RoleFields teams={teamOptions} role={role} teamId={r.teamId} idPrefix={`m${r.id}`} />
                                      <div className="flex flex-wrap items-center justify-end gap-2">
                                        <SubmitButton size="sm" pendingText="Saving…">Save role</SubmitButton>
                                      </div>
                                    </StateForm>
                                    <form action={removeRole.bind(null, league.slug, r.id)} className="mt-3 flex items-center justify-between gap-3 border-t border-slate-100 pt-3">
                                      <p className="text-xs text-slate-500">{lastAdmin ? 'The league’s only admin: invite another admin before removing this role.' : 'Removing the role ends their access to what it gives.'}</p>
                                      <SubmitButton variant="ghost" size="sm" className="text-red-600 hover:bg-red-50" disabled={lastAdmin} icon={<Trash2 className="size-4" />}
                                        confirm={`Remove ${p.name || p.email}’s role as ${label}?`}>Remove</SubmitButton>
                                    </form>
                                  </div>
                                </details>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <aside className="space-y-6">
          <Card>
            <CardHeader title="What each role can do" />
            <CardBody className="space-y-4">
              {ROLE_HELP.map(([role, text]) => (
                <div key={role}>
                  <Badge tone={ROLE_TONE[role]}>{ROLE_LABELS[role]}</Badge>
                  <p className="mt-1.5 text-sm text-slate-600">{text}</p>
                </div>
              ))}
              <p className="border-t border-slate-100 pt-4 text-xs text-slate-500">A person can hold more than one role, such as scorekeeper and team manager. The platform’s own admins can open every league’s office.</p>
            </CardBody>
          </Card>
        </aside>
      </div>
    </>
  );
}
