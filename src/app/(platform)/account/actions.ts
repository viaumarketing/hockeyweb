'use server';
import { eq } from 'drizzle-orm';
import { redirect } from 'next/navigation';
import { db } from '@/db';
import { users } from '@/db/schema';
import { cancelEmailChange } from '@/lib/accounts/email-change';
import { sendEmailChangeConfirm, sendEmailTaken, sendVerifyEmail } from '@/lib/accounts/emails';
import { within } from '@/lib/accounts/limits';
import { isTimeZone } from '@/lib/accounts/zones';
import { checkCurrentPassword, setAvatar, updateProfile, userByEmail, userById } from '@/lib/accounts/users';
import { clientIp, requireViewer } from '@/lib/auth/viewer';
import { type FormState, withFlash } from '@/lib/forms';
import { isLocale } from '@/lib/i18n';
import { deleteObject, saveImage, sniffImage, UploadError } from '@/lib/storage';
import { isEmail, normalizeEmail } from '@/lib/text';

const AVATAR_MAX = 5 * 1024 * 1024;

export async function saveProfileAction(fd: FormData): Promise<void> {
  const v = await requireViewer('/account');
  const name = String(fd.get('name') || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  const tz = String(fd.get('timezone') || '');
  if (tz && !isTimeZone(tz)) redirect(withFlash('/account', { err: 'Pick a time zone from the list.' }));
  await updateProfile(v.id, { name: name || null, timezone: tz || null });
  redirect(withFlash('/account', { ok: 'Your profile is saved.' }));
}

/** The language of the league emails this person gets: English, French, or (empty) each league's own. */
export async function saveEmailLanguageAction(fd: FormData): Promise<void> {
  const v = await requireViewer('/account');
  const raw = String(fd.get('locale') || '');
  if (raw && !isLocale(raw)) redirect(withFlash('/account', { err: 'Pick a language from the list.' }));
  const locale = isLocale(raw) ? raw : null;
  await db.update(users).set({ locale }).where(eq(users.id, v.id));
  redirect(withFlash('/account', {
    ok: locale === 'fr' ? 'League emails now come to you in French.'
      : locale === 'en' ? 'League emails now come to you in English.'
      : 'League emails now come to you in each league’s own language.',
  }));
}

export async function uploadAvatarAction(fd: FormData): Promise<void> {
  const v = await requireViewer('/account');
  const file = fd.get('avatar');
  if (!(file instanceof File) || file.size === 0) redirect(withFlash('/account', { err: 'Choose a photo first.' }));
  if (file.size > AVATAR_MAX) redirect(withFlash('/account', { err: 'That photo is too big (the limit is 5 MB).' }));
  // photos only: a drawing (SVG) can carry more than a picture
  const type = sniffImage(Buffer.from(await file.slice(0, 2048).arrayBuffer()));
  if (!type || type === 'image/svg+xml') redirect(withFlash('/account', { err: 'Use a JPEG, PNG, WebP or GIF photo.' }));
  const before = (await userById(v.id))?.avatarKey ?? null;
  let key: string;
  try {
    const saved = await saveImage(file, `avatars/${v.id}`, AVATAR_MAX);
    if (!saved) redirect(withFlash('/account', { err: 'Choose a photo first.' }));
    key = saved.key;
  } catch (err) {
    if (err instanceof UploadError) redirect(withFlash('/account', { err: err.message }));
    throw err;
  }
  await setAvatar(v.id, key);
  if (before && before !== key) await deleteObject(before).catch(() => {});
  redirect(withFlash('/account', { ok: 'Your photo is updated.' }));
}

export async function removeAvatarAction(): Promise<void> {
  const v = await requireViewer('/account');
  const before = (await userById(v.id))?.avatarKey ?? null;
  await setAvatar(v.id, null);
  if (before) await deleteObject(before).catch(() => {});
  redirect(withFlash('/account', { ok: 'Your photo was removed.' }));
}

/** A new address: nothing changes until the link sent to it is opened. */
export async function changeEmailAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const v = await requireViewer('/account');
  const user = await userById(v.id);
  if (!user) redirect('/login');
  const email = normalizeEmail(String(fd.get('email') || ''));
  const password = String(fd.get('password') || '');
  const values = { email };
  if (!isEmail(email)) return { error: 'Check the highlighted fields.', fieldErrors: { email: 'Enter a valid email address.' }, values };
  if (email === user.email) return { error: 'Check the highlighted fields.', fieldErrors: { email: 'That is the address your account has now.' }, values };
  if (user.passwordHash && !password) return { error: 'Check the highlighted fields.', fieldErrors: { password: 'Type your current password.' }, values };
  const bad = await checkCurrentPassword(user, password);
  if (bad) return { error: bad, fieldErrors: { password: bad }, values };
  if (!(await within('emailIp', (await clientIp()) || 'unknown')) || !(await within('emailTo', `change:${user.id}`))) {
    return { error: 'You asked for several changes just now. Wait an hour, then try again.', values };
  }
  const taken = await userByEmail(email);
  if (taken) await sendEmailTaken(email);
  else await sendEmailChangeConfirm(user, email);
  return { ok: true, message: `We sent a link to ${email}. Open it to start using that address; until then your account keeps ${user.email}.`, values: {} };
}

export async function cancelEmailChangeAction(): Promise<void> {
  const v = await requireViewer('/account');
  await cancelEmailChange(v.id);
  redirect(withFlash('/account', { ok: 'The change of address was cancelled.' }));
}

export async function resendVerifyAction(fd: FormData): Promise<void> {
  const v = await requireViewer('/account');
  const back = fd.get('back') === '/account/following' ? '/account/following' : '/account';
  const user = await userById(v.id);
  if (!user) redirect('/login');
  if (user.emailVerifiedAt) redirect(withFlash(back, { ok: 'Your address is already confirmed.' }));
  if (!(await within('emailTo', `verify:${user.email}`))) redirect(withFlash(back, { err: 'We sent several links just now. Check your inbox (and spam folder), or try again in an hour.' }));
  await sendVerifyEmail(user);
  redirect(withFlash(back, { ok: `We sent a new link to ${user.email}.` }));
}
