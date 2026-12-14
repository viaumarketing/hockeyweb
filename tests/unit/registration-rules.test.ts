// Online registration, the pure rules: reading the office's editor (questions, waivers, settings),
// reading a person's sign-up (a parent or guardian for minors, waivers signed by typing a name),
// whether a form takes sign-ups, spots held while paying, the day ages are counted on, and the
// spreadsheet.
import { describe, expect, it } from 'vitest';
import {
  ageDay, canWithdraw, demoOnly, formAgeDay, formSlugProblem, formState, holdsSpot, HOLD_MS, isMinor, paymentDue, readFormInput,
  readQuestions, readSignup, readWaivers, signupCsv, signupState, slugFromTitle, spotsLeft, spotsText, standardQuestion, answerText,
} from '@/lib/registration/rules';
import type { RegistrationQuestion, RegistrationWaiver } from '@/db/schema/types';

const TZ = 'America/Toronto';
const NOW = new Date('2027-01-10T15:00:00Z');

describe('the questions from the editor', () => {
  it('keeps the standard ones in the platform’s order, with only “required” from the office', () => {
    const { questions, errors } = readQuestions(JSON.stringify([
      { id: 'guardian', required: true, label: 'Hacked label' },
      { id: 'birthdate', required: true },
      { id: 'q_level', label: '  Level   this season ', type: 'select', options: ['AAA', 'AA', 'AAA', ''], required: true },
      { id: 'position' },
      { id: 'q_notes', label: 'Anything else?', type: 'textarea', help: 'Optional' },
    ]));
    expect(errors).toEqual([]);
    expect(questions.map(q => q.id)).toEqual(['birthdate', 'position', 'guardian', 'q_level', 'q_notes']);
    expect(questions.find(q => q.id === 'guardian')).toEqual(standardQuestion('guardian', true));
    expect(questions.find(q => q.id === 'position')?.required).toBe(false);
    expect(questions.find(q => q.id === 'q_level')).toEqual({ id: 'q_level', label: 'Level this season', type: 'select', options: ['AAA', 'AA'], required: true, custom: true });
    expect(questions.find(q => q.id === 'q_notes')).toMatchObject({ type: 'textarea', help: 'Optional', required: false, custom: true });
  });

  it('says what to fix: a choice with one option, a question with no words, a repeated id', () => {
    const { errors, questions } = readQuestions([
      { id: 'q_a', label: 'Pick one', type: 'select', options: 'Only\n' },
      { id: 'q_b', label: '   ', type: 'text' },
      { id: 'q_a', label: 'Again', type: 'text' },
      { id: 'phone', custom: true, label: 'Sneaky' },
    ]);
    expect(errors).toEqual([
      '“Pick one” needs at least two choices, one a line.',
      'Question 2 needs a question to ask.',
      'Two questions have the same id. Reload the page and try again.',
      'Two questions have the same id. Reload the page and try again.',
    ]);
    expect(questions.map(q => q.id)).toEqual(['q_a']);
    expect(readQuestions('not json').errors).toEqual(['The questions could not be read. Reload the page and try again.']);
  });

  it('turns an unknown type into short text', () => {
    expect(readQuestions([{ id: 'q_x', label: 'X', type: 'script' }]).questions[0].type).toBe('text');
  });
});

describe('the waivers from the editor', () => {
  it('needs a title and the text; an empty row is dropped; required unless switched off', () => {
    const { waivers, errors } = readWaivers(JSON.stringify([
      { id: 'w_release', title: 'Release', body: 'I accept the risks.' },
      { id: 'w_photo', title: 'Photos', body: 'Photos may be used.', required: false },
      { id: 'w_empty', title: '', body: '' },
      { id: 'w_notext', title: 'Code of conduct', body: '' },
    ]));
    expect(waivers.map(w => [w.id, w.required])).toEqual([['w_release', true], ['w_photo', false], ['w_notext', true]]);
    expect(errors).toEqual(['“Code of conduct” needs its text.']);
  });
});

describe('the form’s settings', () => {
  const base = { title: 'Spring camp 2027', kind: 'camp', fee: '175', currency: 'cad', capacity: '24', opensAt: '2027-01-05T09:00', closesAt: '2027-03-01T23:59', status: 'open' };

  it('reads the fee in cents, local times in the league’s time zone, and the address from the title', () => {
    const r = readFormInput(base, TZ);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data).toMatchObject({ title: 'Spring camp 2027', kind: 'camp', slug: 'spring-camp-2027', fee: 17500, capacity: 24, status: 'open', autoApprove: false, seasonId: null, teamId: null });
    expect(r.data.opensAt?.toISOString()).toBe('2027-01-05T14:00:00.000Z');
    expect(r.data.closesAt?.toISOString()).toBe('2027-03-02T04:59:00.000Z');
  });

  it('a free form leaves the fee empty; a fee below a card payment’s smallest is refused', () => {
    const free = readFormInput({ ...base, fee: '' }, TZ);
    expect(free.ok && free.data.fee).toBe(0);
    const tiny = readFormInput({ ...base, fee: '0.25' }, TZ);
    expect(!tiny.ok && tiny.fieldErrors.fee).toMatch(/A fee is at least/);
  });

  it('says which fields to fix', () => {
    const r = readFormInput({ ...base, title: '', slug: '-bad-', capacity: '0', closesAt: '2027-01-01T10:00', fee: 'lots' }, TZ);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(Object.keys(r.fieldErrors).sort()).toEqual(['capacity', 'closesAt', 'fee', 'slug', 'title']);
    expect(r.fieldErrors.closesAt).toBe('Registration has to close after it opens.');
  });

  it('makes addresses from titles', () => {
    expect(slugFromTitle('Été camp: U15 & U18!')).toBe('ete-camp-u15-u18');
    expect(slugFromTitle('!!!')).toBe('registration');
    expect(formSlugProblem('ok-slug-2')).toBeNull();
    expect(formSlugProblem('Has Spaces')).not.toBeNull();
  });
});

describe('whether a form takes sign-ups', () => {
  const f = (v: Partial<{ status: string; opensAt: Date | null; closesAt: Date | null }>) => ({ status: 'open', opensAt: null, closesAt: null, ...v });

  it('is a draft, opens later, is open, or closed (by the office or by its closing time)', () => {
    expect(formState(f({ status: 'draft' }), NOW)).toBe('draft');
    expect(formState(f({ status: 'closed' }), NOW)).toBe('closed');
    expect(formState(f({ opensAt: new Date('2027-01-11T00:00:00Z') }), NOW)).toBe('upcoming');
    expect(formState(f({ opensAt: new Date('2027-01-01T00:00:00Z'), closesAt: new Date('2027-02-01T00:00:00Z') }), NOW)).toBe('open');
    expect(formState(f({ closesAt: NOW }), NOW)).toBe('closed');
  });

  it('counts sent and approved sign-ups, and one at the payment step for a while', () => {
    expect(holdsSpot({ status: 'submitted', updatedAt: new Date(0) }, NOW)).toBe(true);
    expect(holdsSpot({ status: 'approved', updatedAt: new Date(0) }, NOW)).toBe(true);
    expect(holdsSpot({ status: 'waitlist', updatedAt: NOW }, NOW)).toBe(false);
    expect(holdsSpot({ status: 'pending_payment', updatedAt: new Date(NOW.getTime() - HOLD_MS + 60_000) }, NOW)).toBe(true);
    expect(holdsSpot({ status: 'pending_payment', updatedAt: new Date(NOW.getTime() - HOLD_MS) }, NOW)).toBe(false);
  });

  it('says the spots left', () => {
    expect(spotsLeft(null, 40)).toBeNull();
    expect(spotsLeft(10, 12)).toBe(0);
    expect(spotsText(null)).toBeNull();
    expect(spotsText(1)).toBe('1 spot left');
    expect(spotsText(5)).toBe('5 spots left');
    expect(spotsText(0)).toMatch(/waiting list/);
  });

  it('a demo league on a live site shows its forms without taking sign-ups', () => {
    expect(demoOnly({ demo: true }, false)).toBe(true);
    expect(demoOnly({ demo: true }, true)).toBe(false);
    expect(demoOnly({}, false)).toBe(false);
    expect(demoOnly(null, false)).toBe(false);
  });
});

describe('the day ages are counted on', () => {
  it('is the season’s first day, else the closing day (in the league’s time zone), else today', () => {
    expect(ageDay({ seasonStart: '2027-09-01', closesAt: new Date('2027-03-02T04:59:00Z'), tz: TZ, now: NOW })).toBe('2027-09-01');
    expect(ageDay({ seasonStart: null, closesAt: new Date('2027-03-02T04:59:00Z'), tz: TZ, now: NOW })).toBe('2027-03-01');
    expect(ageDay({ tz: TZ, now: NOW })).toBe('2027-01-10');
  });

  it('uses a season only when the form names one', () => {
    const season = { startDate: '2026-09-15' };
    const closesAt = new Date('2027-03-02T04:59:00Z');
    expect(formAgeDay({ seasonId: null, closesAt }, season, TZ, NOW)).toBe('2027-03-01');
    expect(formAgeDay({ seasonId: 4, closesAt }, season, TZ, NOW)).toBe('2026-09-15');
  });

  it('a player under 18 that day is a minor', () => {
    expect(isMinor('2009-03-02', '2027-03-01')).toBe(true);
    expect(isMinor('2009-03-01', '2027-03-01')).toBe(false);
    expect(isMinor(null, '2027-03-01')).toBeNull();
  });
});

describe('a person’s sign-up', () => {
  const questions: RegistrationQuestion[] = [
    standardQuestion('birthdate', true),
    standardQuestion('position', true),
    standardQuestion('guardian', true),
    standardQuestion('emergency', false),
    { id: 'q_level', label: 'Level', type: 'select', options: ['AAA', 'AA'], required: true, custom: true },
    { id: 'q_billet', label: 'Needs a billet', type: 'checkbox', custom: true },
    { id: 'q_games', label: 'Games played', type: 'number', custom: true },
  ];
  const waivers: RegistrationWaiver[] = [{ id: 'w_release', title: 'Release', body: 'I accept.', required: true }, { id: 'w_photo', title: 'Photos', body: 'OK', required: false }];
  const form = { questions, waivers };
  const ctx = { ageDay: '2027-03-01', now: NOW };
  const adult = { firstName: ' Owen ', lastName: 'Fraser', birthdate: '2008-01-09', position: 'D', 'a.q_level': 'AA', 'w.w_release': 'owen  FRASER' };

  it('an adult signs for themselves; no parent or guardian is asked', () => {
    const r = readSignup(form, { ...adult, 'a.guardian.name': 'Ignored Parent', 'a.q_billet': 'on', 'a.q_games': '41' }, ctx);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data).toMatchObject({ firstName: 'Owen', lastName: 'Fraser', birthdate: '2008-01-09', position: 'D', minor: false });
    expect(r.data.answers).toEqual({ q_level: 'AA', q_billet: true, q_games: 41 });
    expect(r.data.waivers).toEqual([{ id: 'w_release', title: 'Release', signedName: 'owen FRASER', acceptedAt: NOW.toISOString() }]);
  });

  it('a minor needs a parent or guardian, who signs the waivers', () => {
    const minor = { ...adult, firstName: 'Liam', lastName: 'Gauthier', birthdate: '2010-03-14', 'w.w_release': 'Liam Gauthier' };
    const missing = readSignup(form, minor, ctx);
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.fieldErrors).toMatchObject({
      'a.guardian.name': 'Enter the parent or guardian’s full name.',
      'a.guardian.phone': 'Enter a phone number for the parent or guardian.',
    });
    const signedByPlayer = readSignup(form, { ...minor, 'a.guardian.name': 'Nathalie Gauthier', 'a.guardian.phone': '613-555-0142' }, ctx);
    expect(!signedByPlayer.ok && signedByPlayer.fieldErrors['w.w_release']).toBe('Type the parent or guardian’s full name exactly: Nathalie Gauthier.');
    const ok = readSignup(form, { ...minor, 'a.guardian.name': 'Nathalie Gauthier', 'a.guardian.phone': '613-555-0142', 'a.guardian.email': 'N.G@Example.com', 'w.w_release': 'nathalie gauthier' }, ctx);
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.data.minor).toBe(true);
    expect(ok.data.answers).toMatchObject({ 'guardian.name': 'Nathalie Gauthier', 'guardian.phone': '613-555-0142', 'guardian.email': 'n.g@example.com' });
  });

  it('says what to fix in the player’s details and the answers', () => {
    const r = readSignup(form, { firstName: '', lastName: 'X', birthdate: '2030-01-01', position: 'QB', 'a.q_level': 'Pro', 'a.emergency.name': 'Mom', 'a.emergency.phone': 'call me' }, ctx);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.fieldErrors).toMatchObject({
      firstName: 'Enter the player’s first name.',
      birthdate: 'The birthdate can’t be in the future.',
      position: 'Choose a position from the list.',
      'a.q_level': 'Choose an answer for “Level” from the list.',
      'a.emergency.phone': 'Enter a phone number, like 613-555-0142.',
      'w.w_release': expect.stringMatching(/^Sign “Release” by typing/),
    });
    expect(r.error).toMatch(/^Check the \d+ highlighted answers\.$/);
  });

  it('puts answers into words for the office', () => {
    const r = { birthdate: '2010-03-14', position: 'D', answers: { 'guardian.name': 'Nathalie Gauthier', 'guardian.phone': '613-555-0142', q_billet: false, q_level: 'AA' } };
    expect(answerText(questions[0], r)).toBe('Sun, Mar 14, 2010');
    expect(answerText(questions[1], r)).toBe('Defence');
    expect(answerText(questions[2], r)).toBe('Nathalie Gauthier · 613-555-0142');
    expect(answerText(questions[5], r)).toBe('No');
    expect(answerText(questions[6], r)).toBe('');
  });
});

describe('where a sign-up stands', () => {
  it('approved with the fee unpaid is a payment due, which the person can still withdraw', () => {
    const due = { status: 'approved', amount: 17500, paidAt: null };
    expect(paymentDue(due)).toBe(true);
    expect(signupState(due).label).toBe('Approved: payment due');
    expect(canWithdraw(due)).toBe(true);
    const paid = { ...due, paidAt: NOW };
    expect(paymentDue(paid)).toBe(false);
    expect(signupState(paid).label).toBe('Approved');
    expect(canWithdraw(paid)).toBe(false);
    expect(paymentDue({ status: 'approved', amount: 0, paidAt: null })).toBe(false);
    expect(canWithdraw({ status: 'rejected', amount: 0, paidAt: null })).toBe(false);
  });
});

describe('the spreadsheet', () => {
  it('has a column for each question and waiver, times in the league’s time zone', () => {
    const questions: RegistrationQuestion[] = [standardQuestion('birthdate', true), standardQuestion('guardian', true), { id: 'q_billet', label: 'Billet', type: 'checkbox', custom: true }];
    const waivers: RegistrationWaiver[] = [{ id: 'w_release', title: 'Release', body: 'x' }];
    const { header, rows } = signupCsv({ questions, waivers }, [{
      id: 7, status: 'approved', createdAt: new Date('2027-01-05T14:30:00Z'), firstName: 'Liam', lastName: 'Gauthier', email: 'n.gauthier@example.com',
      birthdate: '2010-03-14', position: 'C', answers: { 'guardian.name': 'Nathalie Gauthier', q_billet: true },
      waivers: [{ id: 'w_release', title: 'Release', signedName: 'Nathalie Gauthier', acceptedAt: '2027-01-05T14:30:00.000Z' }],
      amount: 17500, currency: 'cad', paidAt: new Date('2027-01-05T14:34:00Z'), team: 'Hometown Hawks', note: null,
    }], TZ);
    expect(header).toEqual(['Sign-up', 'Status', 'Sent', 'First name', 'Last name', 'Email', 'Birthdate', 'Parent or guardian', 'Billet', 'Release (signed by)', 'Fee', 'Paid', 'Team', 'Office note']);
    expect(rows[0]).toEqual(['7', 'Approved', '2027-01-05 09:30', 'Liam', 'Gauthier', 'n.gauthier@example.com', '2010-03-14', 'Nathalie Gauthier', 'Yes', 'Nathalie Gauthier, 2027-01-05 09:30', '$175.00', '2027-01-05 09:34', 'Hometown Hawks', '']);
  });
});
