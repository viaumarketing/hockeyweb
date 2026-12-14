// The player form: name, position, hand, birth date, size, hometown, photo, a short bio, and whether
// the player is an import (the league's roster limits count import players).
import { Save } from 'lucide-react';
import type { FormState } from '@/lib/forms';
import { POSITIONS } from '@/lib/hockey/format';
import { Avatar } from '@/components/ui/Avatar';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { ActionForm } from './ActionForm';
import { UnsavedGuard } from './client';
import { CheckField, ConfirmWarnings, SelectField, TextAreaField, TextField } from './fields';

export interface PlayerFormPlayer {
  firstName: string;
  lastName: string;
  position: string;
  shoots: string | null;
  birthdate: string | null;
  height: string | null;
  weight: number | null;
  hometown: string | null;
  nationality: string | null;
  bio: string | null;
  photoKey: string | null;
  isImport?: boolean;
}

export function PlayerForm({ action, player, submitLabel, children, importLocked = false }: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  player?: PlayerFormPlayer;
  submitLabel: string;
  /** only the league office marks a player as an import: a team manager sees it, unchangeable */
  importLocked?: boolean;
  /** more fields (a roster to join) */
  children?: React.ReactNode;
}) {
  const p = player;
  return (
    <ActionForm action={action}>
      <UnsavedGuard />
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField name="firstName" label="First name" defaultValue={p?.firstName} required maxLength={60} autoComplete="off" />
        <TextField name="lastName" label="Last name" defaultValue={p?.lastName} required maxLength={60} autoComplete="off" />
      </div>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <SelectField name="position" label="Position" defaultValue={p?.position ?? 'F'}>
          {Object.entries(POSITIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </SelectField>
        <SelectField name="shoots" label="Shoots / catches" defaultValue={p?.shoots ?? ''}>
          <option value="">–</option><option value="L">Left</option><option value="R">Right</option>
        </SelectField>
        <TextField name="height" label="Height" defaultValue={p?.height ?? ''} maxLength={12} placeholder={'6\'1"'} />
        <TextField name="weight" label="Weight (lb)" type="number" min={50} max={400} defaultValue={p?.weight ?? ''} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField name="birthdate" label="Birth date" type="date" defaultValue={p?.birthdate ?? ''} />
        <TextField name="hometown" label="Hometown" defaultValue={p?.hometown ?? ''} maxLength={80} placeholder="Kenora, ON" />
        <TextField name="nationality" label="Nationality" defaultValue={p?.nationality ?? ''} maxLength={60} />
      </div>
      <CheckField name="isImport" label="Import player" defaultChecked={!!p?.isImport} disabled={importLocked}
        hint={importLocked ? 'Only the league office changes this.' : 'Counts toward the league’s import limit, if it has one.'} />
      <div className="flex items-start gap-4">
        {p && <Avatar name={`${p.firstName} ${p.lastName}`} photoKey={p.photoKey} size={64} />}
        <div className="min-w-0 flex-1">
          <label htmlFor="player-photo" className="mb-1.5 block text-sm font-medium text-slate-800">{p?.photoKey ? 'Replace the photo' : 'Photo'}</label>
          <input
            id="player-photo"
            name="photo"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-slate-700 hover:file:bg-slate-200"
          />
          <p className="mt-1.5 text-xs text-slate-500">A head-and-shoulders photo, 6 MB at most.</p>
          {p?.photoKey && <CheckField name="removePhoto" label="Remove the photo" className="mt-2" />}
        </div>
      </div>
      <TextAreaField name="bio" label="About the player" defaultValue={p?.bio ?? ''} rows={3} maxLength={4000} />
      {children}
      <ConfirmWarnings label="This is a different person: add them" />
      <SubmitButton icon={<Save className="size-4" />} pendingText="Saving…">{submitLabel}</SubmitButton>
    </ActionForm>
  );
}
