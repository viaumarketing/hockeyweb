'use server';
// The media library: upload images (one per call, so any number of them fit the action's size
// limit), name and describe them, and delete the ones nothing uses.
import { and, eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { mediaFiles } from '@/db/schema';
import { allow } from '@/lib/auth/rate-limit';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { deleteObject, UploadError } from '@/lib/storage';
import { audited, contentOffice, idOf } from '@/lib/people/context';
import { mediaUsage, storeImage } from '@/lib/people/media';

export interface UploadAnswer {
  ok: boolean;
  name: string;
  error?: string;
}

export async function uploadMedia(slug: string, fd: FormData): Promise<UploadAnswer> {
  const o = await contentOffice(slug);
  const file = fd.get('file');
  const name = file && typeof file !== 'string' ? file.name : 'file';
  if (!(await allow(`media:upload:${o.league.id}`, 300, 3600))) return { ok: false, name, error: 'That’s a lot of uploads at once. Wait a while and try again.' };
  try {
    const saved = await audited(o, 'media', tx => storeImage(o.league.id, o.viewer.id, file, 'library', tx));
    if (!saved) return { ok: false, name, error: 'The file was empty.' };
  } catch (e) {
    if (e instanceof UploadError) return { ok: false, name, error: e.message };
    throw e;
  }
  return { ok: true, name };
}

/** After a batch of uploads: show them. */
export async function uploadsDone(slug: string): Promise<void> {
  await contentOffice(slug);
  refresh();
}

const infoSchema = z.object({ name: f.required('A name', 200), alt: f.optional(300) });

export async function saveMediaInfo(slug: string, mediaId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await contentOffice(slug);
  const p = parseForm(infoSchema, fd);
  if (!p.ok) return p.state;
  const id = idOf(mediaId);
  const r = id ? await audited(o, 'media', tx => tx.update(mediaFiles).set({ name: p.data.name, alt: p.data.alt })
    .where(and(eq(mediaFiles.id, id), eq(mediaFiles.leagueId, o.league.id))).returning({ id: mediaFiles.id })) : [];
  if (!r.length) return { ok: false, error: 'This image was deleted.' };
  refresh();
  return { ok: true, message: 'Saved.' };
}

export async function deleteMedia(slug: string, mediaId: number): Promise<void> {
  const o = await contentOffice(slug);
  const back = `${o.base}/media`;
  const id = idOf(mediaId);
  const [m] = id ? await db.select().from(mediaFiles).where(and(eq(mediaFiles.id, id), eq(mediaFiles.leagueId, o.league.id))).limit(1) : [];
  if (!m) redirect(withFlash(back, { err: 'That image was already deleted.' }));
  const used = (await mediaUsage(o.league.id)).get(m.key);
  if (used?.length) redirect(withFlash(back, { err: `“${m.name}” is still used (${used[0]}${used.length > 1 ? ` and ${used.length - 1} more` : ''}), so it stays.` }));
  await audited(o, 'media', tx => tx.delete(mediaFiles).where(and(eq(mediaFiles.id, m.id), eq(mediaFiles.leagueId, o.league.id))));
  try {
    await deleteObject(m.key);
  } catch (err) {
    console.warn(`[media] ${m.key} stays in storage:`, (err as Error).message);
  }
  redirect(withFlash(back, { ok: `Deleted “${m.name}”.` }));
}
