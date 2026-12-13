'use server';
// A league signs up: the league is made (hidden, with the person signing up as its admin), then
// Stripe's checkout takes the plan's first payment (or starts its free trial).
import { forbidden, redirect } from 'next/navigation';
import { z } from 'zod';
import { isLeagueAdmin } from '@/lib/auth/permissions';
import { requireViewer } from '@/lib/auth/viewer';
import { startLeagueSignup } from '@/lib/billing/signup';
import { completeDemoPlanCheckout } from '@/lib/billing/stripe';
import { f, parseForm, type FormState } from '@/lib/forms';

const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const JoinSchema = z.object({
  planId: z.coerce.number({ message: 'Choose a plan' }).int().positive('Choose a plan'),
  name: f.required("The league's name", 100),
  slug: z.string().trim().toLowerCase().min(1, 'Give it an address').max(40, 'At most 40 characters'),
  shortName: f.optional(40),
  abbreviation: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,8}$/, '2 to 8 letters or digits'),
  level: f.optional(60),
  region: f.optional(80),
  country: z.enum(['Canada', 'United States', '']).optional().transform(v => v || null),
  timezone: z.string().refine(validZone, 'Choose a time zone'),
  seasonName: f.required('The season', 40),
  billingName: f.optional(120),
  billingEmail: f.email(),
});

export async function joinAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requireViewer('/join');
  const parsed = parseForm(JoinSchema, fd);
  if (!parsed.ok) return parsed.state;
  const r = await startLeagueSignup(viewer, parsed.data);
  if ('error' in r) return { ok: false, error: r.error, fieldErrors: r.field ? { [r.field]: r.error } : undefined };
  redirect(r.url);
}

/** The demo checkout (no Stripe key, not a real store): the plan starts and no money moves. */
export async function demoPayAction(leagueId: number, planId: number): Promise<void> {
  const viewer = await requireViewer();
  if (!isLeagueAdmin(viewer, leagueId)) forbidden();
  const r = await completeDemoPlanCheckout(leagueId, planId, viewer);
  if ('error' in r) redirect(`/join/demo/${leagueId}?plan=${planId}&err=${encodeURIComponent(r.error)}`);
  redirect(`/office/${r.slug}?ok=${encodeURIComponent('Your league is set up. Welcome aboard!')}`);
}
