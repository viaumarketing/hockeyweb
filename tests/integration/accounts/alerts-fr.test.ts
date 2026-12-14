// Fan emails in the fan's language: their account's when they chose one, else the league's. A
// French fan gets a postponed game and a final score in French (subject, body and footer); a fan
// with no language of their own gets the league's: English in an English league, French in a
// French one. Runs on the demo league data.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '@/db';
import { sendChangeEmails, sendFinalEmails, setEmailAlerts } from '@/lib/accounts/alerts';
import { followTeam } from '@/lib/accounts/follows';
import { createAccount, type UserRow } from '@/lib/accounts/users';
import { siteDay, siteTime } from '@/lib/i18n/format';
import { seedDemo } from '@/server/demo/seed';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ready = await dbAvailable();
beforeAll(async () => {
  if (!ready) return;
  await truncateAll();
  await seedDemo();
}, 180_000);
afterAll(() => pool.end());

const DAY = 86_400_000;
let n = 0;
async function fan(locale: 'en' | 'fr' | null): Promise<UserRow> {
  const u = await createAccount({ email: `langfan${++n}@example.com`, name: `Fan ${n}`, password: 'a long test password', verified: true });
  if (!u) throw new Error('exists');
  await setEmailAlerts(u.id, { gameday: true, finals: true, changes: true });
  await pool.query('update users set locale = $2 where id = $1', [u.id, locale]);
  return u;
}
async function mails(to: string, kind: string): Promise<{ subject: string; body_text: string; body_html: string | null }[]> {
  const { rows } = await pool.query('select subject, body_text, body_html from email_log where to_addr = $1 and kind = $2 order by id', [to, kind]);
  return rows;
}
type G = { id: number; league_id: number; date: string; time: string | null; home: string; away: string; home_full: string; away_full: string; venue: string | null };
async function game(where: string): Promise<G> {
  const { rows } = await pool.query<G>(`select g.id, g.league_id, g.date::text as date, left(g.time::text, 5) as time, h.name as home, a.name as away,
      trim(h.city || ' ' || h.name) as home_full, trim(a.city || ' ' || a.name) as away_full,
      coalesce(g.venue_name, v.name) as venue
    from games g join teams h on h.id = g.home_team_id join teams a on a.id = g.away_team_id left join venues v on v.id = g.venue_id
    where ${where} limit 1`);
  if (!rows[0]) throw new Error(`no game: ${where}`);
  return rows[0];
}
async function follow(g: G, ...fans: UserRow[]) {
  const { rows } = await pool.query('select home_team_id from games where id = $1', [g.id]);
  for (const u of fans) expect(await followTeam(u.id, rows[0].home_team_id)).toBe(true);
}
const setLanguage = (leagueId: number, lang: 'en' | 'fr' | null) =>
  pool.query(`update leagues set settings = jsonb_set(coalesce(settings, '{}'::jsonb), '{languages}', $2::jsonb) where id = $1`,
    [leagueId, JSON.stringify(lang ? { default: lang, switcher: true } : {})]);
// French puts no-break spaces in times and before ":"; compare them as plain spaces
const flat = (s: string) => s.replace(/\s/g, ' ');

describe.skipIf(!ready)('a postponed game', () => {
  it('in French for a French fan, in English for a fan with no language in an English league', async () => {
    const g = await game("g.status = 'scheduled' and g.auto_cancelled = false and g.time is not null and g.date > current_date + 3 order by g.date, g.id");
    await setLanguage(g.league_id, null);
    const fr = await fan('fr');
    const plain = await fan(null);
    await follow(g, fr, plain);
    await pool.query("update games set status = 'postponed' where id = $1", [g.id]);
    expect((await sendChangeEmails(g.id, 'postponed', Date.parse(`${g.date}T15:00:00Z`) - DAY)).sent).toBeGreaterThanOrEqual(2);

    const [f] = await mails(fr.email, 'alert-changes');
    expect(f.subject).toBe(`Reporté : ${g.away} à ${g.home}`);
    const when = `${siteDay('fr', g.date, 'long')} à ${siteTime('fr', g.time)}`;
    const line = g.venue ? `Le match du ${when} à ${g.venue} est reporté. La nouvelle date sera au calendrier.` : `Le match du ${when} est reporté. La nouvelle date sera au calendrier.`;
    expect(flat(f.body_text)).toContain(flat(line));
    expect(f.body_text).toContain(`Voir le calendrier: `);
    expect(f.body_text).toContain('Vous recevez ces courriels parce que vous les avez activés dans votre compte. Pour ne plus les recevoir : ');
    expect(f.body_html).toContain('<html lang="fr">');
    expect(f.body_html).toContain('Si le bouton ne fonctionne pas, copiez cette adresse dans votre navigateur :');
    expect(f.body_text).not.toMatch(/postponed|schedule|You get these/i);

    const [e] = await mails(plain.email, 'alert-changes');
    expect(e.subject).toBe(`Postponed: ${g.away} at ${g.home}`);
    expect(e.body_text).toContain(' is postponed. The new date will be on the schedule.');
    expect(e.body_text).toContain('See the schedule: ');
    expect(e.body_text).toContain('You get these emails because you turned them on in your account. Stop them: ');
    expect(e.body_html).toContain('If the button doesn&#39;t work, copy this address into your browser:');
  });
});

describe.skipIf(!ready)('a final score', () => {
  it('follows the league’s language for a fan who chose none, and the fan’s own when they did', async () => {
    const g = await game("g.status = 'final' order by g.date desc, g.id desc");
    const evening = Date.parse(`${g.date}T23:30:00Z`);
    await setLanguage(g.league_id, 'fr');
    const plain = await fan(null);
    const english = await fan('en');
    await follow(g, plain, english);
    try {
      expect((await sendFinalEmails(g.id, evening)).sent).toBeGreaterThanOrEqual(2);
    } finally {
      await setLanguage(g.league_id, null);
    }
    const [f] = await mails(plain.email, 'alert-finals');
    expect(f.subject).toMatch(/^Final( \((prol\.|TB)\))? : .+ \d+, .+ \d+$/);
    expect(flat(f.body_text)).toContain(flat(`${g.away_full} à ${g.home_full}, ${siteDay('fr', g.date, 'long')}.`));
    expect(f.body_text).toContain('Voir le sommaire: ');
    expect(f.body_html).toContain('<html lang="fr">');

    const [e] = await mails(english.email, 'alert-finals');
    expect(e.subject).toMatch(/^Final( \((OT|SO)\))?: .+ \d+, .+ \d+$/);
    expect(e.body_text).toContain(`${g.away_full} at ${g.home_full}, `);
    expect(e.body_text).toContain('See the box score: ');
  });
});
