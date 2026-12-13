import { notFound } from 'next/navigation';
import { and, asc, eq } from 'drizzle-orm';
import { Plus, Trash2 } from 'lucide-react';
import { db } from '@/db';
import { staff, teams, venues } from '@/db/schema';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { ActionForm } from '@/components/office/ActionForm';
import { TextField } from '@/components/office/fields';
import { TeamForm } from '@/components/office/TeamForm';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input } from '@/components/ui/Field';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { TabLinks } from '@/components/ui/Tabs';
import { office, requireTeam, toId } from '@/lib/office/context';
import { addStaff, deleteStaff, deleteTeam, saveStaff, updateTeam } from '../actions';

export const metadata = { title: 'Team' };

export default async function TeamPage({ params }: PageProps<'/office/[league]/teams/[id]'>) {
  const { league: slug, id } = await params;
  const o = await office(slug);
  const teamId = toId(id);
  if (!teamId) notFound();
  requireTeam(o, teamId);
  const [[team], venueRows, staffRows] = await Promise.all([
    db.select().from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1),
    db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, o.league.id)).orderBy(asc(venues.name)),
    db.select().from(staff).where(and(eq(staff.teamId, teamId), eq(staff.leagueId, o.league.id))).orderBy(asc(staff.sortOrder), asc(staff.id)),
  ]);
  if (!team) notFound();
  const b = `${o.base}/teams/${team.id}`;

  return (
    <>
      <PageHeader
        crumbs={[{ href: `${o.base}/teams`, label: 'Teams' }, { label: `${team.city} ${team.name}` }]}
        title={<span className="flex items-center gap-3"><TeamLogo team={team} size={44} />{team.name}</span>}
        subtitle={team.city}
      />
      <TabLinks
        className="mb-6"
        items={[
          { href: b, label: 'Team', active: true },
          { href: `${b}/roster`, label: 'Roster' },
          { href: `${b}/sponsors`, label: 'Sponsors' },
          { href: `${o.base}/games?team=${team.id}`, label: 'Games' },
        ]}
      />

      <TeamForm action={updateTeam.bind(null, slug, team.id)} team={team} venues={venueRows} isAdmin={o.isAdmin} submitLabel="Save team" />

      <section id="staff" className="mt-6 scroll-mt-6">
        <Card>
          <CardHeader title="Staff" subtitle="Coaches and managers, shown on the team’s page and offered when a game sheet is signed." />
          {staffRows.length > 0 && (
            <ul className="divide-y divide-slate-100">
              {staffRows.map(s => (
                <li key={s.id}>
                  <form action={saveStaff.bind(null, slug, team.id, s.id)} className="grid grid-cols-2 items-center gap-2 px-5 py-3 md:grid-cols-[1.2fr_1fr_1.2fr_1fr_4rem_auto]">
                    <Input name="name" defaultValue={s.name} aria-label="Name" required maxLength={80} className="col-span-2 md:col-span-1" />
                    <Input name="role" defaultValue={s.role} aria-label="Role" required maxLength={60} />
                    <Input name="email" type="email" defaultValue={s.email ?? ''} aria-label="Email" placeholder="Email" />
                    <Input name="phone" type="tel" defaultValue={s.phone ?? ''} aria-label="Phone" placeholder="Phone" maxLength={40} />
                    <Input name="sortOrder" type="number" defaultValue={s.sortOrder} aria-label="Order" />
                    <div className="flex justify-end gap-1.5">
                      <SubmitButton size="sm" variant="secondary">Save</SubmitButton>
                      <SubmitButton size="sm" variant="ghost" formAction={deleteStaff.bind(null, slug, team.id, s.id)} confirm={`Remove ${s.name} from the staff?`} aria-label={`Remove ${s.name}`} icon={<Trash2 className="size-4" />} />
                    </div>
                  </form>
                </li>
              ))}
            </ul>
          )}
          <div className="border-t border-slate-100 bg-slate-50/50 px-5 py-4">
            <ActionForm action={addStaff.bind(null, slug, team.id)} className="!space-y-0">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1.2fr_1fr_auto] lg:items-end">
                <TextField name="name" label="Name" maxLength={80} />
                <TextField name="role" label="Role" placeholder="Head coach" maxLength={60} />
                <TextField name="email" label="Email" type="email" />
                <TextField name="phone" label="Phone" type="tel" maxLength={40} />
                <SubmitButton variant="secondary" icon={<Plus className="size-4" />}>Add</SubmitButton>
              </div>
            </ActionForm>
          </div>
        </Card>
      </section>

      {o.isAdmin && (
        <Card className="mt-6">
          <CardBody className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm">
              <p className="font-semibold text-slate-900">Delete the team</p>
              <p className="text-slate-500">Only a team without games or rosters can be deleted. Otherwise, untick “Active”.</p>
            </div>
            <form action={deleteTeam.bind(null, slug, team.id)}>
              <SubmitButton variant="danger" size="sm" icon={<Trash2 className="size-4" />} confirm={`Delete the ${team.city} ${team.name}? This can’t be undone.`}>Delete team</SubmitButton>
            </form>
          </CardBody>
        </Card>
      )}
    </>
  );
}
