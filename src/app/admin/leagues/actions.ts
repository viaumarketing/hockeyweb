'use server';
// Leagues in the console: create one, list it or not, and choose its admins.
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { addLeagueAdmin, createLeague, removeLeagueMember, updateLeagueListing } from '@/lib/commerce/console';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';

const validZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const NewLeagueSchema = z.object({
  name: f.required('The name', 100),
  slug: z.string().trim().toLowerCase().min(1, 'Give it an address').max(40, 'At most 40 characters'),
  shortName: f.optional(40),
  abbreviation: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,8}$/, '2 to 8 letters or digits'),
  level: f.optional(60),
  region: f.optional(80),
  country: z.enum(['Canada', 'United States', '']).optional().transform(v => v || null),
  timezone: z.string().refine(validZone, 'Choose a time zone'),
  seasonName: f.required('The season', 40),
  seasonStart: f.optDay(),
  status: z.enum(['active', 'hidden']),
  listed: f.bool(),
  adminEmails: f.optional(4000),
});

/** "a@x.ca, b@y.ca" or one per line → addresses, and the first one that isn't valid. */
function emailsFrom(raw: string | null): { emails: string[]; bad: string | null } {
  const parts = (raw ?? '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
  const bad = parts.find(p => !z.email().safeParse(p).success) ?? null;
  return { emails: [...new Set(parts.map(p => p.toLowerCase()))], bad };
}

export async function createLeagueAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const parsed = parseForm(NewLeagueSchema, fd);
  if (!parsed.ok) return parsed.state;
  const d = parsed.data;
  const { emails, bad } = emailsFrom(d.adminEmails);
  if (bad) return { ok: false, error: `"${bad}" isn't an email address.`, fieldErrors: { adminEmails: `"${bad}" isn't an email address` } };
  const r = await createLeague({ ...d, adminEmails: emails }, viewer);
  if ('error' in r) return { ok: false, error: r.error, fieldErrors: r.field ? { [r.field]: r.error } : undefined };
  const who = emails.length ? ` ${emails.length === 1 ? 'Its admin was' : `Its ${emails.length} admins were`} emailed.` : '';
  redirect(withFlash(`/admin/leagues/${r.id}`, { ok: `League created with the standard penalties and its ${d.seasonName} season.${who}` }));
}

const idOf = (v: FormDataEntryValue | null) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
};

const ListingSchema = z.object({
  status: z.enum(['active', 'hidden', 'archived']),
  listed: f.bool(),
  sortOrder: f.optInt(-1000, 1000),
});

export async function saveListingAction(leagueId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const parsed = parseForm(ListingSchema, fd);
  if (!parsed.ok) return parsed.state;
  await updateLeagueListing(leagueId, { ...parsed.data, sortOrder: parsed.data.sortOrder ?? 0 }, viewer);
  redirect(withFlash(`/admin/leagues/${leagueId}`, { ok: 'Saved.' }));
}

export async function addAdminAction(leagueId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const viewer = await requirePlatformAdmin();
  const parsed = parseForm(z.object({ email: f.email() }), fd);
  if (!parsed.ok) return parsed.state;
  const r = await addLeagueAdmin(leagueId, parsed.data.email, viewer);
  if ('error' in r) return { ok: false, error: r.error, fieldErrors: { email: r.error } };
  redirect(withFlash(`/admin/leagues/${leagueId}`, {
    ok: r.isNew ? `${parsed.data.email} is an admin now. They were emailed how to set their password.` : `${parsed.data.email} is an admin now and was emailed.`,
  }));
}

export async function removeMemberAction(fd: FormData): Promise<void> {
  const viewer = await requirePlatformAdmin();
  const leagueId = idOf(fd.get('leagueId'));
  await removeLeagueMember(leagueId, idOf(fd.get('memberId')), viewer);
  redirect(withFlash(`/admin/leagues/${leagueId}`, { ok: 'Removed from the league.' }));
}
