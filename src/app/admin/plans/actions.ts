'use server';
// League plans in the console: what leagues can pay for, once a year.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { savePlan } from '@/lib/billing/plans';
import { highlightsFrom } from '@/lib/billing/rules';
import { consoleActor } from '@/lib/commerce/console';
import { parseAmount } from '@/lib/commerce/schemas';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { CURRENCIES } from '@/lib/money';

const intOrNull = (label: string, min: number, max: number) =>
  z.string().trim().optional().transform((v, ctx) => {
    if (!v) return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) {
      ctx.addIssue({ code: 'custom', message: `${label}: ${min} to ${max}, or leave it empty` });
      return z.NEVER;
    }
    return n;
  });

const PlanSchema = z.object({
  name: f.required('The name', 60),
  slug: z.string().trim().toLowerCase().min(1, 'Give it an address').max(60, 'At most 60 characters'),
  tagline: f.optional(160),
  description: f.optional(4000),
  amount: z.string().trim().transform((v, ctx) => {
    const cents = parseAmount(v);
    if (cents == null) {
      ctx.addIssue({ code: 'custom', message: 'Enter the yearly price like 1200 or 1200.00' });
      return z.NEVER;
    }
    return cents;
  }),
  currency: z.enum(CURRENCIES),
  trialDays: intOrNull('Free days', 1, 90),
  maxTeams: intOrNull('Teams', 2, 500),
  highlights: f.optional(2000).transform(v => highlightsFrom(v)),
  status: z.enum(['draft', 'active', 'archived']),
  visibility: z.enum(['public', 'unlisted']),
  highlight: f.optional(30),
  sortOrder: z.coerce.number().int().min(0).max(999).default(0),
});

export async function savePlanAction(id: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const parsed = parseForm(PlanSchema, fd);
  if (!parsed.ok) return parsed.state;
  const data = { ...parsed.data, features: fd.getAll('features').map(String) };
  const r = await savePlan(id, data, consoleActor(viewer, `console: plans/${id ?? 'new'}`));
  if ('error' in r) return { ok: false, error: r.error, fieldErrors: r.field ? { [r.field]: r.error } : undefined };
  redirect(withFlash('/admin/plans', { ok: id ? `${data.name} saved.` : `${data.name} created.${data.status === 'active' ? ' It is on the pricing page.' : ''}` }));
}
