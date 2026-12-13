'use server';
// The league's sign-in rule: whether its admins, or everyone on its staff, must use two-step sign-in.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { invalidateLeague } from '@/lib/cache';
import { parseForm, type FormState } from '@/lib/forms';
import { adminOffice, audited } from '@/lib/people/context';

const schema = z.object({ twoStep: z.enum(['off', 'admin', 'all'], { message: 'Choose who must use it.' }) });

export async function saveTwoStepRule(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const r = parseForm(schema, fd);
  if (!r.ok) return r.state;
  const rule = r.data.twoStep === 'off' ? null : r.data.twoStep;
  await audited(o, 'settings/sign-in', tx => tx.execute(sql`
    update leagues set settings = case
        when ${rule}::text is null then coalesce(settings, '{}'::jsonb) - 'twoStepRequired'
        else jsonb_set(coalesce(settings, '{}'::jsonb), '{twoStepRequired}', to_jsonb(${rule}::text), true) end,
      updated_at = now()
    where id = ${o.league.id}`));
  invalidateLeague(o.league.id);
  return {
    ok: true,
    message: rule === 'all' ? 'Saved: everyone on the staff must use two-step sign-in. Anyone without it is asked to set it up when they next open the office.'
      : rule === 'admin' ? 'Saved: league admins must use two-step sign-in. An admin without it is asked to set it up when they next open the office.'
        : 'Saved: two-step sign-in is up to each person.',
  };
}
