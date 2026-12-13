// Reading forms in server actions: zod schemas over FormData, and the state an action returns to
// useActionState (field errors stay next to their fields).
import { z } from 'zod';

export type FormState<T = unknown> = {
  ok?: boolean;
  /** a message for the whole form */
  error?: string;
  message?: string;
  fieldErrors?: Record<string, string>;
  /** what was typed, to keep it in the form after an error */
  values?: Record<string, string>;
  data?: T;
};

/** FormData as a plain object; repeated names become arrays. */
export function formObject(fd: FormData): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of fd.entries()) {
    if (typeof v !== 'string') continue;
    const prev = out[k];
    if (prev === undefined) out[k] = v;
    else out[k] = Array.isArray(prev) ? [...prev, v] : [prev, v];
  }
  return out;
}

export function parseForm<S extends z.ZodType>(schema: S, fd: FormData): { ok: true; data: z.infer<S> } | { ok: false; state: FormState } {
  const raw = formObject(fd);
  const r = schema.safeParse(raw);
  if (r.success) return { ok: true, data: r.data };
  const fieldErrors: Record<string, string> = {};
  for (const issue of r.error.issues) {
    const k = String(issue.path[0] ?? '_');
    if (!fieldErrors[k]) fieldErrors[k] = issue.message;
  }
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && !/password|token|secret/i.test(k)) values[k] = v;
  return { ok: false, state: { ok: false, error: fieldErrors._ || 'Check the highlighted fields.', fieldErrors, values } };
}

// Common field types (forms send strings; empty means "not given")
export const f = {
  text: (max = 200) => z.string().trim().max(max, `At most ${max} characters`),
  required: (label = 'This', max = 200) => z.string().trim().min(1, `${label} is required`).max(max, `At most ${max} characters`),
  optional: (max = 2000) => z.string().trim().max(max).optional().transform(v => (v ? v : null)),
  email: () => z.string().trim().toLowerCase().email('Enter a valid email address').max(254),
  int: (min = 0, max = 1_000_000) => z.coerce.number().int().min(min).max(max),
  optInt: (min = 0, max = 1_000_000) => z.union([z.literal(''), z.coerce.number().int().min(min).max(max)]).optional()
    .transform(v => (v === '' || v === undefined ? null : v)),
  bool: () => z.union([z.literal('on'), z.literal('1'), z.literal('true'), z.literal(''), z.literal('0'), z.literal('false')]).optional()
    .transform(v => v === 'on' || v === '1' || v === 'true'),
  day: () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date'),
  optDay: () => z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date')]).optional().transform(v => v || null),
  time: () => z.union([z.literal(''), z.string().regex(/^\d{2}:\d{2}$/, 'Pick a time')]).optional().transform(v => v || null),
  color: () => z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Pick a colour'),
  ids: () => z.union([z.string(), z.array(z.string())]).optional()
    .transform(v => (v == null ? [] : (Array.isArray(v) ? v : [v])).map(Number).filter(n => Number.isInteger(n) && n > 0)),
};

/** A redirect target with a message for <Flash/>. */
export function withFlash(path: string, msg: { ok?: string; err?: string }): string {
  // the message goes in the query, before a #section (after it, the server would never see it)
  const hash = path.indexOf('#');
  const anchor = hash >= 0 ? path.slice(hash) : '';
  const [base, qs = ''] = (hash >= 0 ? path.slice(0, hash) : path).split('?');
  const p = new URLSearchParams(qs);
  if (msg.ok) p.set('ok', msg.ok);
  if (msg.err) p.set('err', msg.err);
  const s = p.toString();
  return `${s ? `${base}?${s}` : base}${anchor}`;
}
