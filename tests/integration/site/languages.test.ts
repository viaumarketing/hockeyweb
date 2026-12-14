// The league site's languages against the test database, through the server actions: the office
// sets the site's language and whether visitors may switch (other settings kept, in the change
// history; admins only); a person picks the language of their league emails; and the site's
// actions answer in its language (the league's, or the visitor's choice when it lets them switch).
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const signedIn = vi.hoisted(() => ({ office: null as unknown, viewer: null as unknown, lang: null as string | null }));
// audited() reads the request's address; the language cookie is the visitor's choice
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (name: string) => (name === 'lang' && signedIn.lang ? { name, value: signedIn.lang } : undefined), set: () => {}, delete: () => {} }),
}));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
  forbidden: () => {
    throw new Error('forbidden');
  },
}));
// the league office: its admin, or nobody (forbidden)
vi.mock('@/lib/people/context', async orig => ({
  ...(await orig<typeof import('@/lib/people/context')>()),
  adminOffice: async () => {
    if (!signedIn.office) throw new Error('forbidden');
    return signedIn.office;
  },
}));
// the person on the site or the platform
vi.mock('@/lib/auth/viewer', async orig => ({
  ...(await orig<typeof import('@/lib/auth/viewer')>()),
  getViewer: async () => signedIn.viewer,
  requireViewer: async (next?: string) => {
    if (!signedIn.viewer) throw new Error(`redirect /login?next=${next}`);
    return signedIn.viewer;
  },
}));

const ok = await dbAvailable();

describe.skipIf(!ok)('the league site’s languages', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { invalidateLeague } = await import('@/lib/cache');
  const { getLeagueById } = await import('@/lib/leagues');
  const { mailLocale, siteLocale } = await import('@/lib/i18n/server');
  const Settings = await import('@/app/office/[league]/settings/actions');
  const Account = await import('@/app/(platform)/account/actions');
  const Fans = await import('@/app/[league]/vote/actions');
  const RegOffice = await import('@/app/office/[league]/registration/actions');
  const Reg = await import('@/app/[league]/register/[slug]/actions');
  const { makeLeague, makeUser, viewerOf } = await import('../commerce/fixtures');

  const SLUG = 'langl';
  let leagueId = 0;
  let adminId = 0;
  const people: Record<string, ReturnType<typeof viewerOf>> = {};

  const fd = (v: Record<string, string>) => {
    const f = new FormData();
    for (const [k, x] of Object.entries(v)) f.set(k, x);
    return f;
  };
  /** What a server action did: the address it sent to (flash included), or what it answered. */
  const outcome = async (p: Promise<unknown>) => {
    const r = await p.then(v => v, (e: Error) => e);
    if (r instanceof Error) return decodeURIComponent(r.message.replace(/\+/g, ' '));
    return r as { ok: boolean; message?: string; error?: string; fieldErrors?: Record<string, string> };
  };
  const settings = async () => (await db.select({ settings: S.leagues.settings }).from(S.leagues).where(eq(S.leagues.id, leagueId)))[0].settings;
  const asAdmin = async () => {
    invalidateLeague(leagueId);
    signedIn.office = { league: (await getLeagueById(leagueId))!, base: `/office/${SLUG}`, viewer: viewerOf({ id: adminId, email: 'admin@example.com', name: 'Ada Admin' }) };
  };
  const setLanguages = async (languages: { default: 'en' | 'fr'; switcher?: boolean }) => {
    await asAdmin();
    const r = await outcome(Settings.saveLanguages(SLUG, { ok: false }, fd({ language: languages.default, switcher: languages.switcher ? 'on' : '' })));
    invalidateLeague(leagueId);
    return r;
  };

  beforeAll(async () => {
    await truncateAll();
    const lg = await makeLeague(SLUG, { timezone: 'America/Toronto', settings: { periods: { count: 3, minutes: 15 }, shotMap: true } });
    leagueId = lg.id;
    await db.insert(S.seasons).values({ leagueId, name: '2026-27', isCurrent: true, startDate: '2026-09-15' });
    const admin = await makeUser('admin@example.com', { name: 'Ada Admin', emailVerifiedAt: new Date() });
    adminId = admin.id;
    await db.insert(S.leagueMembers).values({ leagueId, userId: admin.id, role: 'admin' });
    for (const k of ['fan', 'new']) people[k] = viewerOf(await makeUser(`${k}@example.com`));
    people.new = { ...people.new, emailVerified: false };
  });

  it('the office sets the site’s language and the switch, keeping every other setting, in the history', async () => {
    expect(await setLanguages({ default: 'fr', switcher: true })).toEqual({ ok: true, message: 'Saved. The league site is in French, and visitors can switch between English and French.' });
    expect(await settings()).toMatchObject({ periods: { count: 3, minutes: 15 }, shotMap: true, languages: { default: 'fr', switcher: true } });
    const [logged] = await db.select().from(S.auditLog).where(and(eq(S.auditLog.tableName, 'leagues'), eq(S.auditLog.leagueId, leagueId)));
    expect(logged).toMatchObject({ op: 'update', via: 'office: settings/branding', userId: adminId });
    expect((logged.newData as { settings: { languages: unknown } }).settings.languages).toEqual({ default: 'fr', switcher: true });

    expect(await setLanguages({ default: 'en' })).toEqual({ ok: true, message: 'Saved. The league site is in English.' });
    expect(await settings()).toMatchObject({ shotMap: true, languages: { default: 'en', switcher: false } });

    // a language the site doesn't have
    const bad = await outcome(Settings.saveLanguages(SLUG, { ok: false }, fd({ language: 'de' })));
    expect(bad).toMatchObject({ ok: false, fieldErrors: { language: expect.any(String) } });
    // nobody but the league's admins
    signedIn.office = null;
    expect(await outcome(Settings.saveLanguages(SLUG, { ok: false }, fd({ language: 'fr' })))).toBe('forbidden');
    expect(await settings()).toMatchObject({ languages: { default: 'en', switcher: false } });
  });

  it('a person picks the language of their league emails', async () => {
    const locale = async () => (await db.select({ locale: S.users.locale }).from(S.users).where(eq(S.users.id, people.fan.id)))[0].locale;
    signedIn.viewer = null;
    expect(await outcome(Account.saveEmailLanguageAction(fd({ locale: 'fr' })))).toMatch(/^redirect \/login/);
    signedIn.viewer = people.fan;
    expect(await outcome(Account.saveEmailLanguageAction(fd({ locale: 'fr' })))).toBe('redirect /account?ok=League emails now come to you in French.');
    expect(await locale()).toBe('fr');
    expect(await outcome(Account.saveEmailLanguageAction(fd({ locale: 'de' })))).toBe('redirect /account?err=Pick a language from the list.');
    expect(await locale()).toBe('fr');
    expect(await outcome(Account.saveEmailLanguageAction(fd({ locale: 'en' })))).toBe('redirect /account?ok=League emails now come to you in English.');
    expect(await locale()).toBe('en');
    expect(await outcome(Account.saveEmailLanguageAction(fd({ locale: '' })))).toBe('redirect /account?ok=League emails now come to you in each league’s own language.');
    expect(await locale()).toBeNull();
    // their choice wins; without one, the league's language
    const fr = { languages: { default: 'fr' as const } };
    expect([mailLocale(null, fr), mailLocale('en', fr), mailLocale('fr', {}), mailLocale(null, {})]).toEqual(['fr', 'en', 'fr', 'en']);
  });

  it('the site answers in the league’s language, or in the visitor’s when the league lets them switch', async () => {
    const vote = () => outcome(Fans.castBallot(SLUG, 999, { ok: false }, new FormData()));
    signedIn.viewer = null;
    signedIn.lang = 'fr';
    // English, no switch: the visitor's cookie changes nothing
    expect(await vote()).toEqual({ ok: false, error: 'Sign in to vote.' });

    await setLanguages({ default: 'fr' });
    signedIn.lang = 'en';
    expect(await siteLocale((await getLeagueById(leagueId))!)).toBe('fr');
    expect(await vote()).toEqual({ ok: false, error: 'Connectez-vous pour voter.' });
    signedIn.viewer = people.new;
    expect(await vote()).toEqual({ ok: false, error: 'Confirmez votre adresse courriel pour voter : ouvrez le lien que nous vous avons envoyé, ou demandez-en un nouveau depuis la page de votre compte.' });
    signedIn.viewer = people.fan;
    expect(await vote()).toEqual({ ok: false, error: 'Ce scrutin n’est plus sur le site.' });

    // with the switch on, the visitor's choice
    await setLanguages({ default: 'fr', switcher: true });
    expect(await vote()).toEqual({ ok: false, error: 'That ballot isn’t on the site anymore.' });
    signedIn.lang = 'fr';
    expect(await vote()).toEqual({ ok: false, error: 'Ce scrutin n’est plus sur le site.' });
    signedIn.lang = null;
    expect(await vote()).toEqual({ ok: false, error: 'Ce scrutin n’est plus sur le site.' });
  });

  it('registration answers in French on a French site: the checks, then the confirmation', async () => {
    await setLanguages({ default: 'fr' });
    await asAdmin();
    const made = await outcome(RegOffice.saveFormAction(SLUG, null, { ok: false }, fd({
      title: 'Summer shinny', kind: 'other', status: 'open',
      questions: JSON.stringify([{ id: 'birthdate', required: true }, { id: 'q_level', label: 'Level this season', type: 'select', options: ['AAA', 'AA'], required: true }]),
      waivers: JSON.stringify([{ id: 'w_release', title: 'Release', body: 'Hockey has risks, and I accept them.', required: true }]),
    })));
    const formId = Number(/registration\/(\d+)/.exec(String(made))?.[1]);
    expect(formId).toBeGreaterThan(0);
    invalidateLeague(leagueId);
    signedIn.viewer = people.fan;
    signedIn.lang = null;

    const missing = await outcome(Reg.signupAction(SLUG, formId, { ok: false }, fd({ firstName: '', lastName: 'Fraser', birthdate: '2031-01-01' })));
    expect(missing).toMatchObject({
      ok: false,
      error: 'Vérifiez les 4 réponses en surbrillance.',
      fieldErrors: {
        firstName: 'Entrez le prénom du joueur.',
        birthdate: 'La date de naissance ne peut pas être dans le futur.',
        'a.q_level': 'Choisissez une réponse pour « Level this season ».',
        'w.w_release': 'Signez « Release » en tapant le nom complet du joueur.',
      },
    });
    const wrongName = await outcome(Reg.signupAction(SLUG, formId, { ok: false }, fd({ firstName: 'Owen', lastName: 'Fraser', birthdate: '2000-01-09', 'a.q_level': 'AA', 'w.w_release': 'Someone Else' })));
    expect(wrongName).toMatchObject({ ok: false, error: 'Tapez exactement le nom complet du joueur : Owen Fraser.' });

    const sent = await outcome(Reg.signupAction(SLUG, formId, { ok: false }, fd({ firstName: 'Owen', lastName: 'Fraser', birthdate: '2000-01-09', 'a.q_level': 'AA', 'w.w_release': 'Owen Fraser' })));
    expect(sent).toMatch(/^redirect \/langl\/register\/summer-shinny\/signup\/\d+\?ok=Inscription envoyée\. La ligue vous écrit une fois sa décision prise\.$/);
    const again = await outcome(Reg.signupAction(SLUG, formId, { ok: false }, fd({ firstName: 'Owen', lastName: 'Fraser', birthdate: '2000-01-09', 'a.q_level': 'AA', 'w.w_release': 'Owen Fraser' })));
    expect(again).toMatch(/\?err=Owen Fraser a déjà une inscription à ce formulaire\.$/);
  });
});
