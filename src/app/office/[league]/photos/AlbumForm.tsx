// An album's details, for a new album and an existing one: its title, day, game, team, photographer,
// description, address and whether it is published.
import { SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { formatDay, todayIn } from '@/lib/dates';
import { getCurrentSeason } from '@/lib/leagues';
import { leagueTeams } from '@/lib/hockey/queries';
import type { Office } from '@/lib/people/context';
import { albumGames, type AlbumRow } from '@/lib/site/photos';
import { saveAlbum } from './actions';

export async function AlbumForm({ o, album, gameId }: { o: Office; album: AlbumRow | null; gameId?: number | null }) {
  const leagueId = o.league.id;
  const today = todayIn(o.league.timezone);
  const season = await getCurrentSeason(leagueId);
  const [choices, tm] = await Promise.all([albumGames(leagueId, season?.id ?? null, today, album?.gameId ?? gameId ?? null), leagueTeams(leagueId)]);
  const name = (id: number) => {
    const t = tm.get(id);
    return t ? `${t.city} ${t.name}`.trim() : 'Team';
  };
  const gameOptions = choices.map(g => ({
    value: g.id,
    label: `${formatDay(g.date, 'short')} · ${name(g.awayTeamId)} at ${name(g.homeTeamId)}${g.status === 'final' ? ` (${g.awayScore}–${g.homeScore})` : ''}`,
  }));
  const teamOptions = [...tm.values()].filter(t => t.active || t.id === album?.teamId).map(t => ({ value: t.id, label: `${t.city} ${t.name}`.trim() }));
  const defaultGame = album ? album.gameId : gameId ?? null;
  return (
    <StateForm action={saveAlbum.bind(null, o.league.slug, album?.id ?? null)} fieldPrefix="album-">
      <Card>
        <CardHeader title={album ? 'Album details' : 'New album'} />
        <CardBody className="space-y-5">
          <SelectField name="gameId" label="Game" value={defaultGame ?? ''} hint="Its game page shows the album. Leave empty for a day that isn’t a game.">
            <option value="">No game</option>
            {gameOptions.map(g => <option key={g.value} value={g.value}>{g.label}</option>)}
          </SelectField>
          <TextField name="title" label="Title" value={album?.title} maxLength={120} placeholder={album ? undefined : 'Made from the game'}
            hint={album ? undefined : 'Leave empty to name it after its game (“Brant Bears at Avon Stallions”).'} />
          <TextField name="takenOn" label="Date" type="date" value={album?.takenOn ?? ''} max={today}
            hint={album ? undefined : 'Leave empty to use the game’s date (or today).'} />
          <SelectField name="teamId" label="Team" value={album?.teamId ?? ''} hint="A team’s album shows on its website too. Game albums show on both teams’ websites already.">
            <option value="">The whole league</option>
            {teamOptions.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
          </SelectField>
          <TextField name="photographer" label="Photographer" value={album?.photographer} maxLength={80} hint="Credited under each photo." />
          <TextAreaField name="description" label="Description" value={album?.description} rows={3} maxLength={1000} />
          {album && (
            <TextField name="slug" label="Address" value={album.slug} maxLength={120}
              hint={album.status === 'published' ? 'Changing it breaks links already shared.' : 'Letters, digits and dashes.'} />
          )}
          <SelectField name="status" label="Status" value={album?.status ?? 'draft'}
            options={[{ value: 'draft', label: 'Draft: only the office sees it' }, { value: 'published', label: 'Published: on the website' }]} />
          <SubmitButton className="w-full" pendingText="Saving…">{album ? 'Save details' : 'Make the album'}</SubmitButton>
        </CardBody>
      </Card>
    </StateForm>
  );
}
