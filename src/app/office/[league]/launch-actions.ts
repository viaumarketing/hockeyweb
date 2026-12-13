'use server';

import { eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { leagues } from '@/db/schema';
import { invalidate, invalidateLeague, scopes } from '@/lib/cache';
import { withFlash } from '@/lib/forms';
import { adminOffice, audited } from '@/lib/people/context';

/** Make a hidden league's site public: the last step of a new league's launch checklist. */
export async function goLiveAction(slug: string): Promise<void> {
  const o = await adminOffice(slug);
  if (o.league.status !== 'hidden') redirect(withFlash(`/office/${o.league.slug}`, { err: 'The site is already public.' }));
  await audited(o, 'launch', tx => tx.update(leagues).set({ status: 'active', updatedAt: new Date() }).where(eq(leagues.id, o.league.id)));
  invalidateLeague(o.league.id);
  invalidate(scopes.platform());
  redirect(withFlash(`/office/${o.league.slug}`, { ok: `${o.league.name}'s site is public now.` }));
}
