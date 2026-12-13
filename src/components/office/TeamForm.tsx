// The team form: names and address (league office), colours with a live preview, logo, home
// venue, contact details and links.
import { Save } from 'lucide-react';
import type { SocialLinks } from '@/db/schema/types';
import type { FormState } from '@/lib/forms';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { ActionForm } from './ActionForm';
import { UnsavedGuard } from './client';
import { ColorFields } from './ColorFields';
import { CheckField, SelectField, TextAreaField, TextField } from './fields';

export interface TeamFormTeam {
  city: string;
  name: string;
  abbr: string;
  slug: string;
  primaryColor: string;
  secondaryColor: string;
  logoKey: string | null;
  homeVenueId: number | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  social: SocialLinks;
  ticketsUrl: string | null;
  ticketsInfo: string | null;
  about: string | null;
  founded: string | null;
  streamUrl: string | null;
  active: boolean;
}

export function TeamForm({ action, team, venues, isAdmin, submitLabel }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  team?: TeamFormTeam;
  venues: { id: number; name: string }[];
  isAdmin: boolean;
  submitLabel: string;
}) {
  const t = team;
  return (
    <ActionForm action={action} className="space-y-6">
      <UnsavedGuard />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Team" subtitle={isAdmin ? undefined : 'The league office sets the team’s name, address and venue.'} />
          <CardBody className="space-y-4">
            {isAdmin ? (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField name="city" label="City or place" defaultValue={t?.city} required maxLength={60} placeholder="Thunder Bay" />
                  <TextField name="name" label="Team name" defaultValue={t?.name} required maxLength={60} placeholder="Northern Hawks" />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField name="abbr" label="Abbreviation" defaultValue={t?.abbr} required maxLength={5} placeholder="TBH" hint="2 to 5 letters, for scoreboards." className="uppercase" />
                  <TextField name="slug" label="Address" defaultValue={t?.slug} maxLength={60} placeholder="made from the name" hint="The team’s page: /teams/<address>." />
                </div>
                <SelectField name="homeVenueId" label="Home venue" defaultValue={t?.homeVenueId ?? ''} hint="New games at home are played here unless another venue is picked.">
                  <option value="">No home venue</option>
                  {venues.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                </SelectField>
                <CheckField name="active" label="Active" hint="Inactive teams keep their history but aren’t added to new seasons." defaultChecked={t ? t.active : true} />
              </>
            ) : t ? (
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div><dt className="text-slate-500">Team</dt><dd className="font-semibold">{t.city} {t.name}</dd></div>
                <div><dt className="text-slate-500">Abbreviation</dt><dd className="font-semibold">{t.abbr}</dd></div>
                <div className="col-span-2"><dt className="text-slate-500">Home venue</dt><dd className="font-semibold">{venues.find(v => v.id === t.homeVenueId)?.name ?? 'None'}</dd></div>
              </dl>
            ) : null}
            <TextField name="founded" label="Founded" defaultValue={t?.founded ?? ''} maxLength={20} placeholder="1974" />
            <TextAreaField name="about" label="About the team" defaultValue={t?.about ?? ''} rows={4} maxLength={5000} hint="Shown on the team’s page. Plain text; a blank line starts a new paragraph." />
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Colours & logo" />
          <CardBody className="space-y-5">
            <ColorFields
              primary={t?.primaryColor ?? '#0b2346'}
              secondary={t?.secondaryColor ?? '#f2c14e'}
              team={{ city: t?.city ?? '', name: t?.name ?? '', abbr: t?.abbr ?? '', logoKey: t?.logoKey }}
            />
            <div className="flex items-start gap-4">
              {t?.logoKey && <TeamLogo team={t} size={56} />}
              <div className="min-w-0 flex-1">
                <label htmlFor="team-logo" className="mb-1.5 block text-sm font-medium text-slate-800">{t?.logoKey ? 'Replace the logo' : 'Logo'}</label>
                <input
                  id="team-logo"
                  name="logo"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif"
                  className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-slate-700 hover:file:bg-slate-200"
                />
                <p className="mt-1.5 text-xs text-slate-500">A square PNG or SVG with a clear background works best (4 MB at most). Without a logo, a shield in the team’s colours is shown.</p>
                {t?.logoKey && <CheckField name="removeLogo" label="Remove the logo" className="mt-2" />}
              </div>
            </div>
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader title="Contact & links" />
        <CardBody className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <TextField name="website" label="Website" defaultValue={t?.website ?? ''} placeholder="https://" inputMode="url" />
          <TextField name="email" label="Email" type="email" defaultValue={t?.email ?? ''} />
          <TextField name="phone" label="Phone" type="tel" defaultValue={t?.phone ?? ''} maxLength={40} />
          <TextField name="ticketsUrl" label="Tickets page" defaultValue={t?.ticketsUrl ?? ''} placeholder="https://" inputMode="url" />
          <TextField name="ticketsInfo" label="Ticket prices" defaultValue={t?.ticketsInfo ?? ''} maxLength={500} placeholder="Adults $12, students $8" />
          <TextField name="streamUrl" label="Own stream" defaultValue={t?.streamUrl ?? ''} placeholder="https://" hint="Where the team streams games the league doesn’t." inputMode="url" />
          <TextField name="instagram" label="Instagram" defaultValue={t?.social.instagram ?? ''} placeholder="https://instagram.com/…" inputMode="url" />
          <TextField name="facebook" label="Facebook" defaultValue={t?.social.facebook ?? ''} placeholder="https://facebook.com/…" inputMode="url" />
          <TextField name="x" label="X" defaultValue={t?.social.x ?? ''} placeholder="https://x.com/…" inputMode="url" />
          <TextField name="youtube" label="YouTube" defaultValue={t?.social.youtube ?? ''} placeholder="https://youtube.com/@…" inputMode="url" />
          <TextField name="tiktok" label="TikTok" defaultValue={t?.social.tiktok ?? ''} placeholder="https://tiktok.com/@…" inputMode="url" />
        </CardBody>
      </Card>

      <div className="flex justify-end">
        <SubmitButton size="lg" icon={<Save className="size-4" />} pendingText="Saving…">{submitLabel}</SubmitButton>
      </div>
    </ActionForm>
  );
}
