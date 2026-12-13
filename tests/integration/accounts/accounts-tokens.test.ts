// Account emails and their links (confirm, reset, sign-in, address moves), rate limits, the
// first-run setup code and two-step sign-in, against the test database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import { platformSettings } from '@/db/schema';
import { pendingEmailChange } from '@/lib/accounts/email-change';
import { sendEmailChangeConfirm, sendMagicLink, sendResetEmail, sendVerifyEmail } from '@/lib/accounts/emails';
import { LIMITS, within } from '@/lib/accounts/limits';
import { createOwner, hasOwner, setupCodeValid } from '@/lib/accounts/setup';
import { codeAt, hotp, stepAt, unbase32 } from '@/lib/accounts/totp';
import { beginSetup, confirmSetup, regenerateBackupCodes, turnOff, verifySecondStep } from '@/lib/accounts/twostep';
import { checkCurrentPassword, confirmEmailToken, createAccount, setPassword, userById, type UserRow } from '@/lib/accounts/users';
import { hashToken } from '@/lib/auth/tokens';
import { consumeUserToken, peekUserToken } from '@/lib/auth/user-tokens';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ready = await dbAvailable();
beforeAll(async () => { if (ready) await truncateAll(); });
afterAll(() => pool.end());

/** The token in the newest email of a kind to an address. */
async function tokenIn(to: string, kind: string, re: RegExp): Promise<string> {
  const { rows } = await pool.query<{ body_text: string }>(
    'select body_text from email_log where to_addr = $1 and kind = $2 order by id desc limit 1', [to, kind]);
  const m = re.exec(rows[0]?.body_text ?? '');
  if (!m) throw new Error(`no link in the ${kind} email to ${to}`);
  return decodeURIComponent(m[1]);
}
const VERIFY = /\/verify\?token=([\w%-]+)/;
const RESET = /\/reset\?token=([\w%-]+)/;
const MAGIC = /\/magic\/([\w%-]+)/;

async function person(email: string, name = 'Test Fan'): Promise<UserRow> {
  const u = await createAccount({ email, name, password: 'a long test password' });
  if (!u) throw new Error(`${email} exists`);
  return u;
}

describe.skipIf(!ready)('account links', () => {
  it('makes one account per address, stored in lower case', async () => {
    const u = await createAccount({ email: ' Ana@Example.COM ', name: ' Ana ', password: 'a long test password' });
    expect(u?.email).toBe('ana@example.com');
    expect(u?.name).toBe('Ana');
    expect(u?.emailVerifiedAt).toBeNull();
    expect(await createAccount({ email: 'ANA@example.com', password: 'another long password' })).toBeNull();
  });

  it('confirms an address with the newest link, once', async () => {
    const u = await person('cora@example.com');
    await sendVerifyEmail(u);
    const first = await tokenIn(u.email, 'verify', VERIFY);
    await sendVerifyEmail(u);
    const second = await tokenIn(u.email, 'verify', VERIFY);
    expect(await confirmEmailToken(first)).toEqual({ ok: false, reason: 'invalid' });
    const r = await confirmEmailToken(second);
    expect(r.ok && r.kind).toBe('verified');
    expect((await userById(u.id))?.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await confirmEmailToken(second)).toEqual({ ok: false, reason: 'invalid' });
    expect(await confirmEmailToken('not-a-token')).toEqual({ ok: false, reason: 'invalid' });
  });

  it('password links: the newest works once, and a new password ends them', async () => {
    const u = await person('dev@example.com');
    await sendResetEmail(u);
    const t1 = await tokenIn(u.email, 'reset', RESET);
    await sendResetEmail(u);
    const t2 = await tokenIn(u.email, 'reset', RESET);
    expect(await peekUserToken('reset', t1)).toBeNull();
    expect((await peekUserToken('reset', t2))?.userId).toBe(u.id);
    expect((await consumeUserToken('reset', t2))?.userId).toBe(u.id);
    expect(await consumeUserToken('reset', t2)).toBeNull();

    await sendResetEmail(u);
    const t3 = await tokenIn(u.email, 'reset', RESET);
    await setPassword(u.id, 'a brand new password');
    expect(await peekUserToken('reset', t3)).toBeNull();
    // a link of one kind is never another kind
    await sendResetEmail(u);
    expect(await peekUserToken('magic', await tokenIn(u.email, 'reset', RESET))).toBeNull();
  });

  it('sign-in links remember where to go, once', async () => {
    const u = await person('eli@example.com');
    await sendMagicLink(u, '/account/following');
    const t = await tokenIn(u.email, 'magic', MAGIC);
    const row = await consumeUserToken('magic', t);
    expect(row?.userId).toBe(u.id);
    expect((row?.data as { next?: string }).next).toBe('/account/following');
    expect(await consumeUserToken('magic', t)).toBeNull();
  });

  it('moves an address only when the link sent to the new one is opened', async () => {
    const u = await person('fay@example.com');
    await sendResetEmail(u); // sent to the old address: it stops working after the move
    const oldReset = await tokenIn(u.email, 'reset', RESET);
    await sendEmailChangeConfirm(u, 'fay.new@example.com');
    expect((await pendingEmailChange(u.id))?.email).toBe('fay.new@example.com');
    expect((await userById(u.id))?.email).toBe('fay@example.com');
    // the current address hears about it
    const { rows } = await pool.query('select 1 from email_log where to_addr = $1 and kind = $2', ['fay@example.com', 'email-change-requested']);
    expect(rows).toHaveLength(1);

    const r = await confirmEmailToken(await tokenIn('fay.new@example.com', 'email-change', VERIFY));
    expect(r.ok && r.kind).toBe('changed');
    const moved = await userById(u.id);
    expect(moved?.email).toBe('fay.new@example.com');
    expect(moved?.emailVerifiedAt).toBeInstanceOf(Date);
    expect(await pendingEmailChange(u.id)).toBeNull();
    expect(await peekUserToken('reset', oldReset)).toBeNull();
  });

  it('only the newest address move works, and not to an address taken meanwhile', async () => {
    const u = await person('gus@example.com');
    await sendEmailChangeConfirm(u, 'gus.one@example.com');
    const one = await tokenIn('gus.one@example.com', 'email-change', VERIFY);
    await sendEmailChangeConfirm(u, 'gus.two@example.com');
    const two = await tokenIn('gus.two@example.com', 'email-change', VERIFY);
    expect(await confirmEmailToken(one)).toEqual({ ok: false, reason: 'invalid' });
    expect((await pendingEmailChange(u.id))?.email).toBe('gus.two@example.com');
    await person('gus.two@example.com', 'Someone Else');
    expect(await confirmEmailToken(two)).toEqual({ ok: false, reason: 'taken' });
    expect((await userById(u.id))?.email).toBe('gus@example.com');
  });
});

describe.skipIf(!ready)('rate limits', () => {
  it('counts per name and key, case-insensitively', async () => {
    const [n] = LIMITS.emailTo;
    for (let i = 0; i < n; i++) expect(await within('emailTo', 'limit@example.com')).toBe(true);
    expect(await within('emailTo', 'LIMIT@example.com')).toBe(false);
    expect(await within('emailTo', 'other@example.com')).toBe(true);
    expect(await within('emailIp', 'limit@example.com')).toBe(true);
  });

  it('stops password guesses on the account pages, even the right one', async () => {
    const u = await person('hal@example.com');
    const [n] = LIMITS.confirm;
    for (let i = 0; i < n; i++) expect(await checkCurrentPassword(u, 'wrong password')).toMatch(/not right/);
    expect(await checkCurrentPassword(u, 'a long test password')).toMatch(/Too many tries/);
  });
});

describe.skipIf(!ready)('first-run setup code', () => {
  it('makes one owner, once', async () => {
    await db.insert(platformSettings).values({ key: 'setup_code', value: { hash: hashToken('setup-code-123') } });
    expect(await hasOwner()).toBe(false);
    expect(await setupCodeValid('nope')).toBe(false);
    expect(await setupCodeValid('setup-code-123')).toBe(true);

    // an existing account needs its own password, and the code isn't used up by a wrong one
    const wrong = await createOwner({ code: 'setup-code-123', name: null, email: 'ana@example.com', password: 'not her password' });
    expect(wrong).toMatchObject({ ok: false, field: 'password' });
    expect(await setupCodeValid('setup-code-123')).toBe(true);
    expect(await createOwner({ code: 'nope', name: 'Olive', email: 'olive@example.com', password: 'a long owner password' }))
      .toMatchObject({ ok: false, field: 'code' });

    const r = await createOwner({ code: 'setup-code-123', name: 'Olive', email: 'Olive@Example.com', password: 'a long owner password' });
    expect(r.ok && r.user).toMatchObject({ email: 'olive@example.com', platformRole: 'owner' });
    expect(r.ok && r.promoted).toBe(false);
    expect(await hasOwner()).toBe(true);
    expect(await setupCodeValid('setup-code-123')).toBe(false);
    expect(await createOwner({ code: 'setup-code-123', name: null, email: 'eve@example.com', password: 'a long owner password' }))
      .toMatchObject({ ok: false, field: 'code' });
  });
});

describe.skipIf(!ready)('two-step sign-in', () => {
  it('turns on with a code from the app, then takes each code once', async () => {
    const u = await person('ivy@example.com');
    const secret = await beginSetup(u.id);
    const now = Date.now();
    const far = hotp(unbase32(secret), stepAt(now) + 5);
    expect((await confirmSetup(u.id, far)).ok).toBe(false);

    const code = codeAt(secret, now);
    const r = await confirmSetup(u.id, code);
    if (!r.ok) throw new Error(r.error);
    expect(r.codes).toHaveLength(10);
    expect(new Set(r.codes).size).toBe(10);
    expect(await confirmSetup(u.id, code)).toMatchObject({ ok: false, twice: true });

    const on = (await userById(u.id))!;
    expect(on.totpEnabledAt).toBeInstanceOf(Date);
    expect(on.totpPending).toBeNull();
    // backup codes are stored hashed
    expect(JSON.stringify(on.totpBackupCodes)).not.toContain(r.codes[0]);

    // the code used to turn it on can't sign in again (replay); the next one can, once
    expect(await verifySecondStep(on, code)).toEqual({ ok: false });
    const next = hotp(unbase32(secret), stepAt(now) + 1);
    expect(await verifySecondStep((await userById(u.id))!, next)).toEqual({ ok: true, backup: false, left: 10 });
    expect(await verifySecondStep((await userById(u.id))!, next)).toEqual({ ok: false });
    expect(await verifySecondStep((await userById(u.id))!, far)).toEqual({ ok: false });

    // backup codes: once each, typed any way
    expect(await verifySecondStep((await userById(u.id))!, r.codes[0])).toEqual({ ok: true, backup: true, left: 9 });
    expect(await verifySecondStep((await userById(u.id))!, r.codes[0])).toEqual({ ok: false });
    const loose = ` ${r.codes[1].toUpperCase().replace(/-/g, ' ')} `;
    expect(await verifySecondStep((await userById(u.id))!, loose)).toEqual({ ok: true, backup: true, left: 8 });

    // new codes replace the old ones
    const fresh = await regenerateBackupCodes(u.id);
    expect(fresh).toHaveLength(10);
    expect(await verifySecondStep((await userById(u.id))!, r.codes[2])).toEqual({ ok: false });
    expect(await verifySecondStep((await userById(u.id))!, fresh![0])).toEqual({ ok: true, backup: true, left: 9 });

    await turnOff(u.id);
    const off = (await userById(u.id))!;
    expect(off.totpSecret).toBeNull();
    expect(await verifySecondStep(off, fresh![1])).toEqual({ ok: false });
    expect(await regenerateBackupCodes(u.id)).toBeNull();
  });

  it('a phone move keeps the old app working until the new one is confirmed', async () => {
    const u = await person('jo@example.com');
    const s1 = await beginSetup(u.id);
    expect((await confirmSetup(u.id, codeAt(s1))).ok).toBe(true);
    const s2 = await beginSetup(u.id);
    const mid = (await userById(u.id))!;
    expect(mid.totpSecret).toBe(s1);
    expect(mid.totpPending).toBe(s2);
    const step = stepAt(Date.now());
    expect((await verifySecondStep(mid, hotp(unbase32(s1), step + 1))).ok).toBe(true);
    expect((await confirmSetup(u.id, hotp(unbase32(s2), step))).ok).toBe(true);
    const moved = (await userById(u.id))!;
    expect(moved.totpSecret).toBe(s2);
    expect((await verifySecondStep(moved, hotp(unbase32(s1), step - 1))).ok).toBe(false);
  });
});
