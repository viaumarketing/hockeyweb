// The fields of an official (inside an <ActionForm>).
import { CheckField, SelectField, TextAreaField, TextField } from './fields';
import { OFFICIAL_ROLES, ROLE_LABEL } from '@/lib/office/crews';

export interface OfficialValues {
  firstName: string;
  lastName: string;
  role: string;
  number: string | null;
  email: string | null;
  phone: string | null;
  level: string | null;
  notes: string | null;
  active: boolean;
}

export function OfficialFields({ v }: { v?: Partial<OfficialValues> }) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField name="firstName" label="First name" defaultValue={v?.firstName} required maxLength={60} autoComplete="off" />
        <TextField name="lastName" label="Last name" defaultValue={v?.lastName} required maxLength={60} autoComplete="off" />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <SelectField name="role" label="Works as" defaultValue={v?.role ?? 'referee'}>
          {OFFICIAL_ROLES.map(r => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </SelectField>
        <TextField name="number" label="Number" defaultValue={v?.number} maxLength={6} inputMode="numeric" />
        <TextField name="level" label="Level" defaultValue={v?.level} maxLength={40} placeholder="Level 3" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField name="email" label="Email" type="email" defaultValue={v?.email} maxLength={254} autoComplete="off" />
        <TextField name="phone" label="Phone" type="tel" defaultValue={v?.phone} maxLength={30} autoComplete="off" />
      </div>
      <TextAreaField name="notes" label="Notes" defaultValue={v?.notes} rows={2} maxLength={1000} hint="For the league office only." />
      <CheckField name="active" label="Active" hint="Inactive officials keep their past games but get no new ones." defaultChecked={v?.active ?? true} />
    </>
  );
}
