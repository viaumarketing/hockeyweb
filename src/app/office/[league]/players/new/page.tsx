import { PlayerForm } from '@/components/office/PlayerForm';
import { SelectField, TextField } from '@/components/office/fields';
import { Card, CardBody } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { leagueTeams } from '@/lib/hockey/queries';
import { getCurrentSeason } from '@/lib/leagues';
import { officeAdmin, qs } from '@/lib/office/context';
import { createPlayer } from '../actions';

export const metadata = { title: 'New player' };

export default async function NewPlayerPage({ params, searchParams }: PageProps<'/office/[league]/players/new'>) {
  const [{ league: slug }, sp] = await Promise.all([params, searchParams]);
  const o = await officeAdmin(slug);
  const [season, tm] = await Promise.all([getCurrentSeason(o.league.id), leagueTeams(o.league.id)]);
  const teamsList = [...tm.values()].filter(t => t.active);
  return (
    <>
      <PageHeader crumbs={[{ href: `${o.base}/players`, label: 'Players' }, { label: 'New player' }]} title="New player" subtitle="To add a whole team at once, import its roster from a spreadsheet on the team’s roster page." />
      <Card className="max-w-3xl">
        <CardBody>
          <PlayerForm action={createPlayer.bind(null, slug)} submitLabel="Add the player">
            {season && teamsList.length > 0 && (
              <fieldset className="rounded-xl border border-slate-200 p-4">
                <legend className="px-1 text-sm font-medium text-slate-800">Roster ({season.name})</legend>
                <input type="hidden" name="seasonId" value={season.id} />
                <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
                  <SelectField name="teamId" label="Team" defaultValue={qs(sp.team)}>
                    <option value="">Not on a roster yet</option>
                    {teamsList.map(t => <option key={t.id} value={t.id}>{t.city} {t.name}</option>)}
                  </SelectField>
                  <TextField name="number" label="Number" inputMode="numeric" maxLength={2} />
                </div>
              </fieldset>
            )}
          </PlayerForm>
        </CardBody>
      </Card>
    </>
  );
}
