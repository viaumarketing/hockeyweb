// Answers office actions give their forms when a save is refused.
import type { FormState } from '@/lib/forms';

/** What was typed, to put back in the form (never passwords). */
export function formValues(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of fd.entries()) if (typeof v === 'string' && !/password|token|secret/i.test(k)) out[k] = v;
  return out;
}

/** A refused save: the message, the field it is about, and what was typed. */
export function refuse(fd: FormData, message: string, field?: string | Record<string, string>): FormState {
  const fieldErrors = typeof field === 'string' ? { [field]: message } : field;
  return { ok: false, error: message, fieldErrors, values: formValues(fd) };
}

/** Text from a text box: line breaks as \n (browsers send \r\n), trimmed, null when empty. */
export function multiline(v: string | null | undefined): string | null {
  const s = String(v ?? '').replace(/\r\n?/g, '\n').trim();
  return s ? s : null;
}
