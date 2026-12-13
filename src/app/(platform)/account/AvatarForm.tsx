'use client';
// A photo: choosing a file sends it straight away.
import { Camera, Loader2 } from 'lucide-react';
import { useRef } from 'react';
import { useFormStatus } from 'react-dom';
import { buttonClass } from '@/components/ui/Button';
import { uploadAvatarAction } from './actions';

function Picker({ label }: { label: string }) {
  const { pending } = useFormStatus();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={input} id="avatar" name="avatar" type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="sr-only"
        onChange={e => e.currentTarget.files?.length && e.currentTarget.form?.requestSubmit()} disabled={pending} />
      <label htmlFor="avatar" aria-disabled={pending || undefined}
        className={buttonClass('secondary', 'sm', `cursor-pointer focus-within:ring-2 ${pending ? 'pointer-events-none opacity-60' : ''}`)}>
        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Camera className="size-4" aria-hidden />}
        {pending ? 'Uploading…' : label}
      </label>
    </>
  );
}

export function AvatarForm({ hasPhoto }: { hasPhoto: boolean }) {
  return (
    <form action={uploadAvatarAction}>
      <Picker label={hasPhoto ? 'Change photo' : 'Add a photo'} />
    </form>
  );
}
