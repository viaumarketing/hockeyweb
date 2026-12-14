// Registration emails in the person's language: their account's when they chose one, else the
// league's. The approval, the waiting list and a decline in French (subject, heading, body, the fee
// in Quebec money and time); English stays exactly as before for an account with no language in an
// English league.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, pool } from '@/db';
import * as S from '@/db/schema';
import { sendSignupEmail } from '@/lib/registration/emails';
import { dbAvailable, truncateAll } from '../../helpers/db';
import { makeLeague, makeUser } from '../commerce/fixtures';

const ok = await dbAvailable();
afterAll(() => pool.end());

// French puts no-break spaces in amounts, times and before ":"; compare them as plain spaces
const flat = (s: string | null) => (s ?? '').replace(/\s/g, ' ');

describe.skipIf(!ok)('registration emails in the person’s language', () => {
  let leagueId = 0;
  let formId = 0;
  let n = 0;

  beforeAll(async () => {
    await truncateAll();
    const lg = await makeLeague('regfr', { name: 'Ligue de hockey Avon', timezone: 'America/Toronto' });
    leagueId = lg.id;
    const [form] = await db.insert(S.registrationForms).values({ leagueId, slug: 'camp-ete', title: 'Camp d’été', kind: 'camp', fee: 15000, status: 'open' }).returning();
    formId = form.id;
  });

  const signup = async (locale: 'en' | 'fr' | null, over: Partial<typeof S.registrations.$inferInsert> = {}) => {
    const u = await makeUser(`famille${++n}@example.com`, { locale });
    const [r] = await db.insert(S.registrations).values({
      leagueId, formId, userId: u.id, email: u.email, firstName: 'Léa', lastName: 'Tremblay', status: 'approved', amount: 15000,
      paidAt: new Date('2026-12-12T15:30:00Z'), ...over,
    }).returning();
    return r;
  };
  const mails = async (to: string) => db.select().from(S.emailLog).where(eq(S.emailLog.toAddr, to)).orderBy(S.emailLog.id);
  const setLanguage = async (lang: 'en' | 'fr' | null) => {
    const [lg] = await db.select({ settings: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, leagueId));
    await db.update(S.leagues).set({ settings: { ...lg.settings, languages: lang ? { default: lang } : undefined } }).where(eq(S.leagues.id, leagueId));
  };

  it('an approval, paid, in French for a French account', async () => {
    const r = await signup('fr');
    await sendSignupEmail(r.id, 'approved');
    const [m] = await mails(r.email);
    expect(m.subject).toBe('Inscription approuvée : Camp d’été');
    const text = flat(m.bodyText);
    for (const line of [
      'C’est confirmé pour Léa Tremblay',
      'La Ligue de hockey Avon a approuvé l’inscription de Léa Tremblay pour Camp d’été.',
      'La ligue vous écrira pour la suite.',
      'Frais : 150,00 $, payé le sam. 12 déc. 2026 à 10 h 30.',
      'Voir l’inscription: ',
      'Vous recevez ce courriel parce que vous avez inscrit Léa Tremblay sur le site de la Ligue de hockey Avon.',
    ]) expect(text).toContain(line);
    expect(m.bodyHtml).toContain('<html lang="fr">');
    expect(text).not.toMatch(/registration|approved|Fee:/i);
  });

  it('the waiting list and a decline with the league’s message, in French', async () => {
    const w = await signup('fr', { status: 'waitlist', paidAt: null });
    await sendSignupEmail(w.id, 'waitlist');
    const [wait] = await mails(w.email);
    expect(wait.subject).toBe('Sur la liste d’attente : Camp d’été');
    expect(flat(wait.bodyText)).toContain('Léa Tremblay est sur la liste d’attente');

    const d = await signup('fr', { status: 'declined', paidAt: null });
    await sendSignupEmail(d.id, 'declined', { message: 'Le camp est réservé aux 12 à 14 ans.' });
    const [no] = await mails(d.email);
    expect(no.subject).toBe('Inscription refusée : Camp d’été');
    expect(flat(no.bodyText)).toContain('Votre inscription a été refusée');
    expect(flat(no.bodyText)).toContain('La Ligue de hockey Avon a refusé l’inscription de Léa Tremblay pour Camp d’été.');
    expect(flat(no.bodyText)).toContain('Message de la ligue : Le camp est réservé aux 12 à 14 ans.');
  });

  it('the league’s language for an account with none: English, then French', async () => {
    const en = await signup(null);
    await sendSignupEmail(en.id, 'approved');
    const [m] = await mails(en.email);
    expect(m.subject).toBe('Registration approved: Camp d’été');
    expect(m.bodyText).toContain('The Ligue de hockey Avon approved Léa Tremblay’s registration for Camp d’été.');
    expect(m.bodyText).toContain('Fee: $150.00, paid Sat, Dec 12, 2026, 10:30 AM.');
    expect(m.bodyText).toContain('You get this because you registered Léa Tremblay on the Ligue de hockey Avon’s website.');

    await setLanguage('fr');
    try {
      const fr = await signup(null);
      await sendSignupEmail(fr.id, 'approved');
      expect((await mails(fr.email))[0].subject).toBe('Inscription approuvée : Camp d’été');
      // an account's own language wins over the league's
      const mine = await signup('en');
      await sendSignupEmail(mine.id, 'approved');
      expect((await mails(mine.email))[0].subject).toBe('Registration approved: Camp d’été');
    } finally {
      await setLanguage(null);
    }
  });
});
