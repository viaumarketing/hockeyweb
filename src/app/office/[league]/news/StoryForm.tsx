// The story editor, for a new story and an existing one.
import { asc, desc, eq } from 'drizzle-orm';
import { CheckField, SelectField, StateForm, TextAreaField, TextField } from '@/components/people/form';
import { ImageField } from '@/components/people/ImageField';
import { MarkdownField } from '@/components/people/MarkdownField';
import { PublishFields } from '@/components/people/PublishFields';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { db } from '@/db';
import { mediaFiles, teams } from '@/db/schema';
import { displayName, managedTeamIds } from '@/lib/auth/permissions';
import { localParts } from '@/lib/dates';
import { editsAllNews, type Office } from '@/lib/people/context';
import type { NewsRow } from '@/lib/people/news';
import { currentChoice } from '@/lib/people/news-status';
import { zoneLabel } from '@/lib/people/timezones';
import { saveStory } from './actions';

export async function StoryForm({ o, story }: { o: Office; story: NewsRow | null }) {
  const leagueId = o.league.id;
  const all = editsAllNews(o.viewer, leagueId);
  const mine = managedTeamIds(o.viewer, leagueId);
  const [teamRows, library] = await Promise.all([
    db.select({ id: teams.id, city: teams.city, name: teams.name, active: teams.active }).from(teams).where(eq(teams.leagueId, leagueId)).orderBy(asc(teams.city), asc(teams.name)),
    db.select({ key: mediaFiles.key, name: mediaFiles.name }).from(mediaFiles).where(eq(mediaFiles.leagueId, leagueId)).orderBy(desc(mediaFiles.createdAt)).limit(80),
  ]);
  const teamOptions = teamRows
    .filter(t => (all ? t.active || t.id === story?.teamId : mine.includes(t.id)))
    .map(t => ({ value: t.id, label: `${t.city || ''} ${t.name}`.trim() }));
  const tz = o.league.timezone;
  const at = story?.publishedAt && story.publishedAt.getTime() > Date.now() ? localParts(story.publishedAt, tz) : null;
  const tomorrow = localParts(Date.now() + 86_400_000, tz);

  return (
    <StateForm action={saveStory.bind(null, o.league.slug, story?.id ?? null)}>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-6">
          <Card>
            <CardBody className="space-y-5">
              <TextField name="title" label="Headline" value={story?.title} maxLength={160} required className="[&_input]:h-12 [&_input]:text-lg [&_input]:font-semibold" />
              <TextAreaField name="summary" label="Summary" value={story?.summary} rows={2} maxLength={400} hint="One or two sentences for the news list, the home page and links shared on social media." />
              <MarkdownField name="body" label="Story" value={story?.body} rows={18} placeholder="Write the story…" />
            </CardBody>
          </Card>
        </div>

        <aside className="space-y-6">
          <Card>
            <CardHeader title="Publishing" />
            <CardBody className="space-y-5">
              <PublishFields
                choice={currentChoice(story)}
                day={at?.date ?? tomorrow.date}
                time={at?.time.slice(0, 5) ?? '09:00'}
                tzLabel={zoneLabel(tz)}
              />
              {all && <CheckField name="featured" label="Pin to the top" hint="Shown first in the news and on the home page." checked={story?.featured ?? false} />}
              <SubmitButton className="w-full" pendingText="Saving…">{story ? 'Save story' : 'Save'}</SubmitButton>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Details" />
            <CardBody className="space-y-5">
              <SelectField name="teamId" label="Team" value={story?.teamId ?? (all ? '' : mine.length === 1 ? mine[0] : '')}
                hint={all ? 'A team’s story shows on the team’s page too.' : 'Your team’s page shows it too.'}>
                {all ? <option value="">The whole league</option> : mine.length > 1 && <option value="">Pick your team…</option>}
                {teamOptions.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
              </SelectField>
              <TextField name="author" label="Byline" value={story ? story.author : displayName(o.viewer)} maxLength={80} placeholder="League office" />
              <TextField name="slug" label="Address" value={story?.slug} maxLength={80} placeholder="Made from the headline"
                hint={story && story.status === 'published' ? 'Changing it breaks links already shared.' : 'Letters, digits and dashes; leave empty to make it from the headline.'} />
              <ImageField current={story?.imageKey ?? null} library={library} />
            </CardBody>
          </Card>
        </aside>
      </div>
    </StateForm>
  );
}
