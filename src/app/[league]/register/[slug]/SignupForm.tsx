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
import { answerField, isMinor, waiverField } from '@/lib/registration/rules';

export interface PublicWaiver {
  id: string;
  title: string;
  /** the waiver's text, as HTML (rendered from Markdown on the server) */
  html: string;
  required: boolean;
}

const req = (on: boolean | undefined) => (on ? undefined : <span className="font-normal text-slate-500"> (optional)</span>);

function Label({ text, required }: { text: string; required?: boolean }) {
  return <>{text}{req(required)}</>;
}

/** One of the league's questions (or a simple standard one), as the field its type asks for. */
function Question({ q }: { q: RegistrationQuestion }) {
  const name = answerField(q.id);
  const label = <Label text={q.label} required={q.required} />;
  switch (q.type) {
    case 'textarea':
      return <TextAreaField name={name} label={label} hint={q.help} rows={3} maxLength={2000} className="sm:col-span-2" />;
    case 'select':
      return (
        <SelectField name={name} label={label} hint={q.help}>
          <option value="">Choose…</option>
          {(q.options ?? []).map(o => <option key={o} value={o}>{o}</option>)}
        </SelectField>
      );
    case 'checkbox':
      return <CheckField name={name} label={q.label} hint={q.help} className="sm:col-span-2" />;
    case 'date':
      return <TextField name={name} label={label} hint={q.help} type="date" />;
    case 'number':
      return <TextField name={name} label={label} hint={q.help} inputMode="decimal" />;
    case 'phone':
      return <TextField name={name} label={label} hint={q.help} type="tel" autoComplete="tel" maxLength={30} />;
    case 'email':
      return <TextField name={name} label={label} hint={q.help} type="email" autoComplete="email" maxLength={254} />;
    default:
      return <TextField name={name} label={label} hint={q.help} maxLength={200} />;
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
      <Section title="The player" subtitle="The person who will play.">
        <TextField name="firstName" label="First name" autoComplete="given-name" required maxLength={60} />
        <TextField name="lastName" label="Last name" autoComplete="family-name" required maxLength={60} />
        {birthQ && (
          <TextField name="birthdate" label={<Label text="Birthdate" required={birthQ.required} />} type="date" autoComplete="bday"
            onChange={e => setBirth(e.target.value)} hint={guardianQ ? `Players under 18 on ${ageDayText} need a parent or guardian.` : undefined} />
        )}
        {posQ && (
          <SelectField name="position" label={<Label text="Position" required={posQ.required} />}>
            <option value="">Choose…</option>
            {Object.entries(POSITIONS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </SelectField>
        )}
        {player.map(q => <Question key={q.id} q={q} />)}
      </Section>

      {(contact.length > 0 || emergencyQ) && (
        <Section title="Contact">
          {contact.map(q => <Question key={q.id} q={q} />)}
          {emergencyQ && (
            <>
              <TextField name={answerField('emergency.name')} label={<Label text="Emergency contact" required={emergencyQ.required} />} maxLength={120} hint="Someone to call if the player is hurt." />
              <TextField name={answerField('emergency.phone')} label={<Label text="Their phone" required={emergencyQ.required} />} type="tel" maxLength={30} />
            </>
          )}
        </Section>
      )}

      {showGuardian && (
        <Section title="Parent or guardian" subtitle={minor === true ? `The player is under 18 on ${ageDayText}: a parent or guardian registers them and signs the waivers.` : 'Needed for a player under 18.'}>
          <TextField name={answerField('guardian.name')} label={<Label text="Full name" required={guardianNeeded} />} autoComplete="name" maxLength={120} />
          <TextField name={answerField('guardian.relation')} label={<Label text="Relation to the player" />} placeholder="Mother, father, guardian…" maxLength={60} />
          <TextField name={answerField('guardian.phone')} label={<Label text="Phone" required={guardianNeeded} />} type="tel" autoComplete="tel" maxLength={30} />
          <TextField name={answerField('guardian.email')} label={<Label text="Email" />} type="email" autoComplete="email" maxLength={254} />
        </Section>
      )}

      {(health.length > 0 || own.length > 0) && (
        <Section title="More about the player">
          {health.map(q => <Question key={q.id} q={q} />)}
          {own.map(q => <Question key={q.id} q={q} />)}
        </Section>
      )}

      {waivers.length > 0 && (
        <Card>
          <CardHeader title="Waivers" subtitle={minor === true ? 'A parent or guardian signs each one by typing their full name, as given above.' : 'Sign each one by typing the player’s full name. For a player under 18, a parent or guardian signs.'} />
          <CardBody className="space-y-6">
            {waivers.map(w => (
              <div key={w.id}>
                <h3 className="font-semibold text-slate-900">{w.title}{!w.required && <span className="font-normal text-slate-500"> (optional)</span>}</h3>
                <div tabIndex={0} role="region" aria-label={w.title} className="prose-hw mt-2 max-h-64 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm"
                  dangerouslySetInnerHTML={{ __html: w.html }} />
                <TextField name={waiverField(w.id)} label={minor === true ? 'Parent or guardian’s full name, to sign' : 'Full name, to sign'} autoComplete="off" maxLength={120} className="mt-3 sm:max-w-sm" />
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
  return (
    <StateForm action={action} className="space-y-6">
      <Fields questions={questions} waivers={waivers} ageDay={ageDay} ageDayText={ageDayText} />
      <div className="space-y-3 rounded-xl border border-slate-200 bg-white px-5 py-4 text-sm text-slate-600">
        <p>Your answers go to the {leagueName}, which runs this registration. Only the league’s administrators see them.</p>
        {email && <p>We email <strong className="break-all text-slate-800">{email}</strong> about this registration.</p>}
        <SubmitButton variant="accent" size="lg" className="w-full sm:w-auto" disabled={disabled} pendingText="Sending…" icon={paying ? <Lock /> : <ArrowRight />}>
          {submitLabel}
        </SubmitButton>
        {paying && <p className="text-xs text-slate-500">Next, you pay by card on a secure page. The registration goes to the league once it’s paid.</p>}
      </div>
    </StateForm>
  );
}
