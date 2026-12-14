'use client';
// Under the roster import preview: the roster limits the import would go over (its action puts the
// words in the preview's data).
import { AlertTriangle } from 'lucide-react';
import { useFormValues } from '@/components/office/ActionForm';

export function ImportLimitNotice() {
  const s = useFormValues();
  const text = (s.data as { limits?: string } | undefined)?.limits;
  if (!text || !s.ok) return null;
  return (
    <p role="status" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{text}</span>
    </p>
  );
}
