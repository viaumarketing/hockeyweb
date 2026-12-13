// Small helpers for the office's server actions.
import type { FormState } from '@/lib/forms';

/** The state that sends a form back with a message, keeping what was typed. */
export function failed(fd: FormData, error: string, fieldErrors: Record<string, string> = {}, data?: unknown): FormState {
  const values: Record<string, string> = {};
  for (const [k, v] of fd.entries()) {
    if (typeof v === 'string' && !(k in values) && !/password|token|secret|^\$ACTION/i.test(k)) values[k] = v;
  }
  return { ok: false, error, fieldErrors, values, data };
}

/** A string field of a plain form. */
export const field = (fd: FormData, name: string, max = 500): string => String(fd.get(name) ?? '').trim().slice(0, max);

/** The ids of a repeated field ("team" checkboxes...). */
export const fieldIds = (fd: FormData, name: string): number[] =>
  fd.getAll(name).map(Number).filter(n => Number.isInteger(n) && n > 0 && n < 2 ** 31);
