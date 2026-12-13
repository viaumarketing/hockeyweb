// Two-step sign-in rules (a league's for its staff, the platform's for its admins), help for
// someone locked out (from the console, and TWO_STEP_OFF at startup), and the league's data
// download, against a real database.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';
import { unzip } from '../../helpers/unzip';

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));

const ok = await dbAvailable();

describe.skipIf(!ok)('two-step rules, lock-outs and the league’s data', async () => {
  const { pool } = await import('@/db');
  const { getLeagueById } = await import('@/lib/leagues');
  const { invalidateLeague } = await import('@/lib/cache');
  const { loadMemberships, toViewer } = await import('@/lib/auth/viewer');
  const { verifyPassword } = await import('@/lib/auth/password');
  const rule = await import('@/lib/accounts/twostep-rule');
  const lockout = await import('@/lib/accounts/lockout');
  const { EXPORT_PARTS, LEFT_OUT, leagueExport } = await import('@/lib/office/league-export');
  type Viewer = import('@/lib/auth/permissions').Viewer;
  const q = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as R[];

  const viewer = async (id: number, extra: Partial<Viewer> = {}): Promise<Viewer> => {
    const [u] = await q<import('@/lib/auth/session').UserRow>('select id, email, name, platform_role as "platformRole", email_verified_at as "emailVerifiedAt", totp_enabled_at as "totpEnabledAt" from users where id = $1', [id]);
    return { ...toViewer(u, await loadMemberships(id)), ...extra };
  };
  const setRule = async (leagueId: number, value: string | null) => {
    await q(`update leagues set settings = case when $2::text is null then settings - 'twoStepRequired' else jsonb_set(settings, '{twoStepRequired}', to_jsonb($2::text)) end where id = $1`, [leagueId, value]);
    invalidateLeague(leagueId);
  };

  beforeAll(async () => {
    await truncateAll();
    await pool.query(`
      insert into leagues (id, slug, name, abbreviation, timezone, settings) values
        (1, 'aaa', 'Alpha League', 'AL', 'UTC', '{"twoStepRequired": "admin"}'), (2, 'bbb', 'Beta League', 'BL', 'UTC', '{}');
      insert into users (id, email, name, platform_role, totp_enabled_at, totp_secret) values
        (1, 'owner@example.test', 'Owner', 'owner', null, null),
        (2, 'padmin@example.test', 'Platform Admin', 'admin', null, null),
        (3, 'aadmin@example.test', 'Alpha Admin', null, null, null),
        (4, 'akeeper@example.test', 'Alpha Keeper', null, null, null),
        (5, 'badmin@example.test', 'Beta Admin', null, null, null),
        (6, 'secure@example.test', 'Secure Admin', null, now(), 'JBSWY3DPEHPK3PXP');
      insert into league_members (league_id, user_id, role) values (1, 3, 'admin'), (1, 4, 'scorekeeper'), (2, 5, 'admin'), (1, 6, 'admin');
      insert into seasons (id, league_id, name, is_current) values (1, 1, 'Alpha season', true), (2, 2, 'Beta season', true);
      insert into teams (id, league_id, slug, city, name, abbr) values
        (1, 1, 'aces', 'Alpha', 'Aces', 'AAA'), (2, 1, 'bears', 'Beta', 'Bears', 'BBB'), (3, 2, 'other', 'Elsewhere', 'Others', 'OTH');
      insert into players (id, league_id, first_name, last_name, search_name, position) values
        (1, 1, '=cmd', 'Roy', 'cmd roy', 'C'), (2, 2, 'Secret', 'Beta', 'secret beta', 'D');
      insert into games (id, league_id, season_id, date, home_team_id, away_team_id, status, home_score, away_score) values
        (1, 1, 1, '2026-11-01', 1, 2, 'final', 3, 0), (2, 2, 2, '2026-11-01', 3, 3, 'scheduled', 0, 0);
      insert into game_events (league_id, game_id, type, team_id, period) values (1, 1, 'goal', 1, 1), (1, 1, 'goal', 1, 2);
      insert into cameras (league_id, name, provider, input_id, ingest) values (1, 'Rink cam', 'none', 'in_123', '{"streamKey": "sk_live_hidden"}');
      insert into packages (id, slug, name, status, scope, owner_league_id, features) values (1, 'alpha-season', 'Alpha season pass', 'active', 'selected', 1, '{live}');
      insert into package_prices (package_id, label, kind, interval, amount, currency) values (1, 'Monthly', 'recurring', 'month', 999, 'cad');
      select setval(pg_get_serial_sequence('users', 'id'), 100);
    `);
  });

  describe('who must set up two-step sign-in', () => {
    it('sends a league’s admins to set it up before its office, and nobody else', async () => {
      const aAdmin = await viewer(3);
      expect(await rule.twoStepNeededFor(aAdmin, '/office/aaa/games?season=1')).toBe('Alpha League');
      expect(await rule.twoStepNeededFor(aAdmin, '/office/bbb')).toBeNull();
      expect(await rule.twoStepNeededFor(aAdmin, '/my')).toBeNull();
      expect(await rule.twoStepNeededFor(aAdmin, '/account/security/two-step?required=1')).toBeNull();
      expect(await rule.twoStepNeededFor(await viewer(4), '/office/aaa')).toBeNull();
      expect(await rule.twoStepNeededFor(await viewer(6), '/office/aaa')).toBeNull();
      expect(await rule.twoStepNeededFor({ ...aAdmin, impersonatorId: 1 }, '/office/aaa')).toBeNull();
      expect(rule.twoStepSetupPath('/office/aaa/games')).toBe('/account/security/two-step?required=1&next=%2Foffice%2Faaa%2Fgames');
    });

    it('covers the whole staff when the league asks for everyone', async () => {
      await setRule(1, 'all');
      expect(await rule.twoStepNeededFor(await viewer(4), '/office/aaa')).toBe('Alpha League');
      await setRule(1, null);
      expect(await rule.twoStepNeededFor(await viewer(3), '/office/aaa')).toBeNull();
      await setRule(1, 'admin');
    });

    it('sends platform admins to set it up when the platform asks', async () => {
      const pAdmin = await viewer(2);
      expect(await rule.twoStepNeededFor(pAdmin, '/admin/users')).toBeNull();
      await rule.saveSecuritySettings({ twoStepAdmins: true }, { userId: 1, name: 'Owner', role: 'platform-owner', via: 'test' });
      expect(await rule.getSecuritySettings()).toEqual({ twoStepAdmins: true });
      expect(await rule.twoStepNeededFor(pAdmin, '/admin')).toBe('platform');
      expect(await rule.twoStepNeededFor(pAdmin, '/office/bbb/games')).toBe('platform');
      expect(await rule.twoStepNeededFor(await viewer(5), '/admin')).toBeNull();
    });

    it('asks right after signing in', async () => {
      expect(await rule.twoStepNeededAtSignIn(3)).toBe(true);
      expect(await rule.twoStepNeededAtSignIn(4)).toBe(false);
      expect(await rule.twoStepNeededAtSignIn(5)).toBe(false);
      expect(await rule.twoStepNeededAtSignIn(6)).toBe(false);
      expect(await rule.twoStepNeededAtSignIn(2)).toBe(true);
      expect(await rule.afterSignIn(3, '/office/aaa')).toBe('/account/security/two-step?required=1&next=%2Foffice%2Faaa');
      expect(await rule.afterSignIn(5, '/my')).toBe('/my');
      await rule.saveSecuritySettings({ twoStepAdmins: false }, { userId: 1, name: 'Owner', role: 'platform-owner', via: 'test' });
      expect(await rule.twoStepNeededAtSignIn(2)).toBe(false);
    });
  });

  describe('locked out', () => {
    it('lets the console turn off two-step, set a password and verify an email, recorded', async () => {
      const owner = await viewer(1);
      const pAdmin = await viewer(2);
      await q(`update users set totp_enabled_at = now(), totp_secret = 'JBSWY3DPEHPK3PXP' where id = 1`);
      expect(await lockout.turnOffTwoStepFor(1, pAdmin)).toEqual({ error: 'Only an owner can change a platform admin’s sign-in.' });
      expect(await lockout.turnOffTwoStepFor(2, pAdmin)).toEqual({ error: 'Use your own account page for your account.' });

      expect(await lockout.turnOffTwoStepFor(6, pAdmin)).toHaveProperty('ok');
      expect((await q('select totp_enabled_at, totp_secret from users where id = 6'))[0]).toEqual({ totp_enabled_at: null, totp_secret: null });

      await q(`insert into sessions (id, user_id, expires_at) values ('s1', 3, now() + interval '1 day'), ('s2', 3, now() + interval '1 day')`);
      expect(await lockout.setPasswordFor(3, 'short', owner)).toEqual({ error: 'Use a password of at least 8 characters.' });
      expect(await lockout.setPasswordFor(3, 'a-long-new-password', owner)).toHaveProperty('ok');
      const [u] = await q<{ password_hash: string }>('select password_hash from users where id = 3');
      expect(await verifyPassword('a-long-new-password', u.password_hash)).toBe(true);
      expect(await q('select id from sessions where user_id = 3')).toEqual([]);

      expect(await lockout.markEmailVerifiedFor(4, owner)).toEqual({ ok: 'akeeper@example.test is marked verified.' });
      expect((await q<{ v: boolean }>('select email_verified_at is not null as v from users where id = 4'))[0].v).toBe(true);

      const log = await q<{ via: string; user_id: number }>(`select via, user_id from audit_log where table_name = 'users' and via like 'console: users/%' order by id`);
      expect(log).toEqual([
        { via: 'console: users/6/two-step-off', user_id: 2 },
        { via: 'console: users/3/new-password', user_id: 1 },
        { via: 'console: users/4/verify-email', user_id: 1 },
      ]);
    });

    it('turns two-step off at startup for TWO_STEP_OFF, once per list', async () => {
      await q(`update users set totp_enabled_at = now(), totp_secret = 'JBSWY3DPEHPK3PXP' where id in (1, 6)`);
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(await lockout.applyTwoStepOff('Owner@example.test, nobody@example.test')).toEqual(['owner@example.test']);
      expect((await q<{ on: boolean }>('select totp_enabled_at is not null as on from users where id = 1'))[0].on).toBe(false);
      // a restart with the same list changes nothing, even if they set it up again
      await q(`update users set totp_enabled_at = now(), totp_secret = 'JBSWY3DPEHPK3PXP' where id = 1`);
      expect(await lockout.applyTwoStepOff('owner@example.test,nobody@example.test')).toEqual([]);
      expect((await q<{ on: boolean }>('select totp_enabled_at is not null as on from users where id = 1'))[0].on).toBe(true);
      expect(await lockout.applyTwoStepOff('secure@example.test')).toEqual(['secure@example.test']);
      expect(await lockout.applyTwoStepOff('')).toEqual([]);
      expect((await q(`select via from audit_log where via = 'startup: TWO_STEP_OFF'`)).length).toBeGreaterThan(0);
    });
  });

  describe('the league’s data download', () => {
    it('zips the league’s own rows, without secrets or other leagues', async () => {
      const league = (await getLeagueById(1))!;
      const parts: Buffer[] = [];
      for await (const b of leagueExport(league, { by: 'Alpha Admin', platform: 'Sportnex', now: new Date('2026-12-13T12:00:00Z') })) parts.push(b);
      const files = unzip(Buffer.concat(parts));
      const text = (n: string) => files.get(n)!.toString('utf8');
      for (const f of ['league.json', 'seasons.csv', 'teams.csv', 'players.csv', 'games.csv', 'game_events.csv', 'cameras.csv', 'packages.csv', 'package_prices.csv', 'staff-accounts.csv', 'manifest.json', 'README.txt']) {
        expect(files.has(f), f).toBe(true);
      }
      expect(JSON.parse(text('league.json'))).toMatchObject({ id: 1, slug: 'aaa' });
      expect(text('teams.csv')).toContain('Aces');
      expect(text('teams.csv')).not.toContain('Others');
      expect(text('players.csv')).toContain('\'=cmd');
      expect(text('players.csv')).not.toContain('Secret');
      expect(text('games.csv').trim().split('\r\n')).toHaveLength(2);
      expect(text('game_events.csv').trim().split('\r\n')).toHaveLength(3);
      const cam = text('cameras.csv');
      expect(cam.split('\r\n')[0]).not.toMatch(/ingest|input_id/);
      expect(cam).not.toContain('sk_live_hidden');
      expect(text('package_prices.csv')).toContain('999');
      expect(text('staff-accounts.csv')).toContain('aadmin@example.test');
      expect(text('staff-accounts.csv')).not.toContain('badmin@example.test');
      const manifest = JSON.parse(text('manifest.json'));
      expect(manifest.files.find((f: { file: string }) => f.file === 'teams.csv').rows).toBe(2);
      expect(manifest.leftOut).toHaveProperty('purchases');
      expect(pool.totalCount - pool.idleCount).toBe(0);
    });

    it('gives its connection back when the download stops early', async () => {
      const it = leagueExport((await getLeagueById(1))!, { by: 'x', platform: 'y' });
      await it.next();
      await it.next();
      await it.return(undefined);
      expect(pool.totalCount - pool.idleCount).toBe(0);
    });

    it('has every table that keeps a league_id in the copy or left out on purpose', async () => {
      const tables = (await q<{ t: string }>(`
        select distinct c.table_name as t from information_schema.columns c join information_schema.tables x on x.table_name = c.table_name and x.table_schema = c.table_schema
        where c.table_schema = 'public' and c.column_name = 'league_id' and x.table_type = 'BASE TABLE'`)).map(r => r.t);
      const known = new Set([...EXPORT_PARTS.map(p => p.table), ...Object.keys(LEFT_OUT)]);
      expect(tables.filter(t => !known.has(t)), 'add the table to EXPORT_PARTS or LEFT_OUT in src/lib/office/league-export.ts').toEqual([]);
    });
  });
});
