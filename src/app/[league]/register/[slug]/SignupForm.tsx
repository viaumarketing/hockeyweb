'use client';
// The public registration form: the player, the league's questions, a parent or guardian when the
// player is under 18 on the form's day, and the waivers, signed by typing a full name. The server
// checks it all again (src/lib/registration/rules.ts: readSignup).
import { useState, type ReactNode } from 'react';
import { ArrowRight, Lock } from 'lucide-react';
import { CheckField, SelectField, StateForm, TextAreaField, TextField, useFormAnswer } from '@/components/people/form';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { RegistrationQuestion } from '@/db/schema/types';
import type { FormState } from '@/lib/forms';
import { POSITIONS } from '@/lib/hockey/format';
import { useT } from '@/lib/i18n/client';
import { answerField, isMinor, waiverField } from '@/lib/registration/rules';

export interface PublicWaiver {
  id: string;
  title: string;
  /** the waiver's text, as HTML (rendered from Markdown on the server) */
  html: string;
  required: boolean;
}

function Optional() {
  const t = useT();
  return <span className="font-normal text-slate-500"> {t('(optional)')}</span>;
}

function Label({ text, required }: { text: string; required?: boolean }) {
  return <>{text}{required ? undefined : <Optional />}</>;
}

/** One of the league's questions (or a simple standard one), as the field its type asks for. */
function Question({ q }: { q: RegistrationQuestion }) {
  const t = useT();
  const name = answerField(q.id);
  // the standard questions' words are the platform's (src/lib/registration/rules.ts: STANDARD); the league's own stay as written
  const own = (s: string) => (q.custom ? s : t(s));
  const help = q.help ? own(q.help) : q.help;
  const label = <Label text={own(q.label)} required={q.required} />;
  switch (q.type) {
    case 'textarea':
      return <TextAreaField name={name} label={label} hint={help} rows={3} maxLength={2000} className="sm:col-span-2" />;
    case 'select':
      return (
        <SelectField name={name} label={label} hint={help}>
          <option value="">{t('Choose…')}</option>
          {(q.options ?? []).map(o => <option key={o} value={o}>{own(o)}</option>)}
        </SelectField>
      );
    case 'checkbox':
      return <CheckField name={name} label={own(q.label)} hint={help} className="sm:col-span-2" />;
    case 'date':
      return <TextField name={name} label={label} hint={help} type="date" />;
    case 'number':
      return <TextField name={name} label={label} hint={help} inputMode="decimal" />;
    case 'phone':
      return <TextField name={name} label={label} hint={help} type="tel" autoComplete="tel" maxLength={30} />;
    case 'email':
      return <TextField name={name} label={label} hint={help} type="email" autoComplete="email" maxLength={254} />;
    default:
      return <TextField name={name} label={label} hint={help} maxLength={200} />;
  }
}

function Section({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} subtitle={subtitle} />
      <CardBody className="grid gap-4 sm:grid-cols-2">{children}</CardBody>
    </Card>
  );
}

function Fields({ questions, waivers, ageDay, ageDayText }: { questions: RegistrationQuestion[]; waivers: PublicWaiver[]; ageDay: string; ageDayText: string }) {
  const t = useT();
  const s = useFormAnswer();
  const typed = s.values && !s.ok ? s.values.birthdate ?? '' : '';
  const [birth, setBirth] = useState(typed);
  const [seen, setSeen] = useState(s);
  if (seen !== s) {
    // the action answered: the fields show what was sent
    setSeen(s);
    setBirth(typed);
  }
  const find = (id: string) => questions.find(q => q.id === id && !q.custom);
  const birthQ = find('birthdate');
  const posQ = find('position');
  const guardianQ = find('guardian');
  const emergencyQ = find('emergency');
  const minor = birthQ ? isMinor(/^\d{4}-\d{2}-\d{2}$/.test(birth) ? birth : null, ageDay) : null;
  const showGuardian = !!guardianQ && minor !== false;
  const guardianNeeded = minor === true || (minor === null && !!guardianQ?.required);
  const player = questions.filter(q => !q.custom && ['shoots', 'jersey', 'previousTeam'].includes(q.id));
  const contact = questions.filter(q => !q.custom && ['phone', 'address'].includes(q.id));
  const health = questions.filter(q => !q.custom && q.id === 'medical');
  const own = questions.filter(q => q.custom);

  return (
    <>
      <Section title={t('The player')} subtitle={t('The person who will play.')}>
        <TextField name="firstName" label={t('First name')} autoComplete="given-name" required maxLength={60} />
        <TextField name="lastName" label={t('Last name')} autoComplete="family-name" required maxLength={60} />
        {birthQ && (
          <TextField name="birthdate" label={<Label text={t('Birthdate')} required={birthQ.required} />} type="date" autoComplete="bday"
            onChange={e => setBirth(e.target.value)} hint={guardianQ ? t('Players under 18 on {date} need a parent or guardian.', { date: ageDayText }) : undefined} />
        )}
        {posQ && (
          <SelectField name="position" label={<Label text={t('Position')} required={posQ.required} />}>
            <option value="">{t('Choose…')}</option>
            {Object.entries(POSITIONS).map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
          </SelectField>
        )}
        {player.map(q => <Question key={q.id} q={q} />)}
      </Section>

      {(contact.length > 0 || emergencyQ) && (
        <Section title={t('Contact|registration')}>
          {contact.map(q => <Question key={q.id} q={q} />)}
          {emergencyQ && (
            <>
              <TextField name={answerField('emergency.name')} label={<Label text={t('Emergency contact')} required={emergencyQ.required} />} maxLength={120} hint={t('Someone to call if the player is hurt.')} />
              <TextField name={answerField('emergency.phone')} label={<Label text={t('Their phone')} required={emergencyQ.required} />} type="tel" maxLength={30} />
            </>
          )}
        </Section>
      )}

      {showGuardian && (
        <Section title={t('Parent or guardian')} subtitle={minor === true ? t('The player is under 18 on {date}: a parent or guardian registers them and signs the waivers.', { date: ageDayText }) : t('Needed for a player under 18.')}>
          <TextField name={answerField('guardian.name')} label={<Label text={t('Full name')} required={guardianNeeded} />} autoComplete="name" maxLength={120} />
          <TextField name={answerField('guardian.relation')} label={<Label text={t('Relation to the player')} />} placeholder={t('Mother, father, guardian…')} maxLength={60} />
          <TextField name={answerField('guardian.phone')} label={<Label text={t('Phone')} required={guardianNeeded} />} type="tel" autoComplete="tel" maxLength={30} />
          <TextField name={answerField('guardian.email')} label={<Label text={t('Email')} />} type="email" autoComplete="email" maxLength={254} />
        </Section>
      )}

      {(health.length > 0 || own.length > 0) && (
        <Section title={t('More about the player')}>
          {health.map(q => <Question key={q.id} q={q} />)}
          {own.map(q => <Question key={q.id} q={q} />)}
        </Section>
      )}

      {waivers.length > 0 && (
        <Card>
          <CardHeader title={t('Waivers|registration')} subtitle={minor === true ? t('A parent or guardian signs each one by typing their full name, as given above.') : t('Sign each one by typing the player’s full name. For a player under 18, a parent or guardian signs.')} />
          <CardBody className="space-y-6">
            {waivers.map(w => (
              <div key={w.id}>
                <h3 className="font-semibold text-slate-900">{w.title}{!w.required && <Optional />}</h3>
                <div tabIndex={0} role="region" aria-label={w.title} className="prose-hw mt-2 max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm"
                  dangerouslySetInnerHTML={{ __html: w.html }} />
                <TextField name={waiverField(w.id)} label={minor === true ? t('Parent or guardian’s full name, to sign') : t('Full name, to sign')} autoComplete="off" maxLength={120} className="mt-3 sm:max-w-sm" />
              </div>
            ))}
          </CardBody>
        </Card>
      )}
    </>
  );
}

export function SignupForm({ action, questions, waivers, ageDay, ageDayText, email, leagueName, submitLabel, paying, disabled }: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  questions: RegistrationQuestion[];
  waivers: PublicWaiver[];
  ageDay: string;
  ageDayText: string;
  /** the account's email (none: a demo league's form, shown to look at) */
  email: string | null;
  leagueName: string;
  submitLabel: string;
  /** the button leads to the card payment */
  paying: boolean;
  /** a preview, or a demo league's form: nothing can be sent */
  disabled?: boolean;
}) {
  const t = useT();
  const [before, after] = t('We email {email} about this registration.').split('{email}');
  return (
    <StateForm action={action} className="space-y-6">
      <Fields questions={questions} waivers={waivers} ageDay={ageDay} ageDayText={ageDayText} />
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white px-5 py-4 text-sm text-slate-600">
        <p>{t('Your answers go to the {league}, which runs this registration. Only the league’s administrators see them.', { league: leagueName })}</p>
        {email && <p>{before}<strong className="break-all text-slate-800">{email}</strong>{after}</p>}
        <SubmitButton variant="accent" size="lg" className="w-full sm:w-auto" disabled={disabled} pendingText={t('Sending…')} icon={paying ? <Lock /> : <ArrowRight />}>
          {submitLabel}
        </SubmitButton>
        {paying && <p className="text-xs text-slate-500">{t('Next, you pay by card on a secure page. The registration goes to the league once it’s paid.')}</p>}
      </div>
    </StateForm>
  );
}
