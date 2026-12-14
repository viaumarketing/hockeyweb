'use server';
// League settings: the profile, visibility, logo and colours, and the league's own domains.
import { and, eq, ne, sql } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { leagueDomains, leagues, teams } from '@/db/schema';
import type { SocialLinks } from '@/db/schema/types';
import { isPlatformAdmin } from '@/lib/auth/permissions';
import { invalidate, invalidateLeague, scopes } from '@/lib/cache';
import { env } from '@/lib/env';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { adminOffice, audited, idOf } from '@/lib/people/context';
import { domainProblem, normalizeDomain } from '@/lib/people/domains';
import { multiline, refuse } from '@/lib/people/forms';
import { storeImage } from '@/lib/people/media';
import { isZone } from '@/lib/people/timezones';
import { UploadError } from '@/lib/storage';
import { cleanUrl, isEmail } from '@/lib/text';
import { leaguePlanState, notInPlan } from '@/lib/billing/standing';

const SOCIAL = ['facebook', 'instagram', 'x', 'youtube', 'tiktok'] as const;

const profileSchema = z.object({
  name: f.required('The league name', 120),
  shortName: f.optional(40),
  abbreviation: z.string().trim().min(1, 'The abbreviation is required').max(8, 'At most 8 letters')
    .regex(/^[A-Za-z0-9.&-]+$/, 'Letters and digits only').transform(v => v.toUpperCase()),
  level: f.optional(60),
  region: f.optional(80),
  country: f.optional(60),
  timezone: f.required('The time zone', 64),
  tagline: f.optional(160),
  about: f.optional(20_000).transform(multiline),
  contactEmail: f.optional(254),
  contactPhone: f.optional(40),
  mailingAddress: f.optional(300).transform(multiline),
  websiteUrl: f.optional(300),
  historyComplete: f.bool(),
  status: z.enum(['active', 'hidden', 'archived']),
  listed: f.bool(),
  ...Object.fromEntries(SOCIAL.map(k => [`social_${k}`, f.optional(300)])) as Record<`social_${(typeof SOCIAL)[number]}`, ReturnType<typeof f.optional>>,
});

export async function saveProfile(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const parsed = parseForm(profileSchema, fd);
  if (!parsed.ok) return parsed.state;
  const d = parsed.data;
  const fieldErrors: Record<string, string> = {};
  if (!isZone(d.timezone)) fieldErrors.timezone = 'Choose a time zone from the list';
  if (d.contactEmail && !isEmail(d.contactEmail.toLowerCase())) fieldErrors.contactEmail = 'Enter a valid email address';
  const website = d.websiteUrl ? cleanUrl(d.websiteUrl) : null;
  if (d.websiteUrl && !website) fieldErrors.websiteUrl = 'Enter a web address, like https://www.yourleague.ca';
  const social: SocialLinks = {};
  for (const k of SOCIAL) {
    const raw = d[`social_${k}`];
    if (!raw) continue;
    const u = cleanUrl(raw);
    if (!u) fieldErrors[`social_${k}`] = 'Enter the whole address, starting with https://';
    else social[k] = u;
  }
  // archiving takes a league off the platform: the platform's admins do that
  const admin = isPlatformAdmin(o.viewer);
  if (d.status === 'archived' && !admin && o.league.status !== 'archived') fieldErrors.status = 'Only the platform can archive a league';
  if (Object.keys(fieldErrors).length) {
    return refuse(fd, 'Check the highlighted fields.', fieldErrors);
  }
  const status = !admin && o.league.status === 'archived' ? 'archived' : d.status;
  const tzChanged = d.timezone !== o.league.timezone;

  await audited(o, 'settings', async tx => {
    await tx.update(leagues).set({
      name: d.name, shortName: d.shortName, abbreviation: d.abbreviation, level: d.level, region: d.region, country: d.country,
      timezone: d.timezone, tagline: d.tagline, about: d.about, contactEmail: d.contactEmail?.toLowerCase() ?? null,
      websiteUrl: website, social, status, listed: d.listed, contactPhone: d.contactPhone, mailingAddress: d.mailingAddress,
      settings: d.historyComplete ? sql`${leagues.settings} || '{"historyComplete":true}'::jsonb` : sql`${leagues.settings} - 'historyComplete'`,
    }).where(eq(leagues.id, o.league.id));
    if (tzChanged) {
      // Games keep the date and time typed for them, on the league's new clock. Their moments
      // follow; that is part of this one change, not a change to every game in the history.
      await tx.execute(sql`select set_config('hw.actor_id', '', true)`);
      await tx.execute(sql`update games set starts_at = (date + coalesce(time, '00:00'::time)) at time zone ${d.timezone}
        where league_id = ${o.league.id}`);
    }
  });
  invalidateLeague(o.league.id);
  invalidate(scopes.platform());
  refresh();
  return {
    ok: true,
    message: tzChanged
      ? 'Saved. Game times stay as entered and now count in the new time zone.'
      : 'Saved. The league site shows the changes now.',
  };
}

const brandingSchema = z.object({
  primaryColor: f.color(),
  secondaryColor: f.color(),
  removeLogo: f.bool(),
});

export async function saveBranding(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const parsed = parseForm(brandingSchema, fd);
  if (!parsed.ok) return parsed.state;
  const d = parsed.data;
  try {
    await audited(o, 'settings/branding', async tx => {
      const logo = await storeImage(o.league.id, o.viewer.id, fd.get('logo'), 'logo', tx);
      await tx.update(leagues).set({
        primaryColor: d.primaryColor.toLowerCase(),
        secondaryColor: d.secondaryColor.toLowerCase(),
        ...(logo ? { logoKey: logo.key } : d.removeLogo ? { logoKey: null } : {}),
      }).where(eq(leagues.id, o.league.id));
    });
  } catch (err) {
    if (err instanceof UploadError) return refuse(fd, err.message, 'logo');
    throw err;
  }
  invalidateLeague(o.league.id);
  invalidate(scopes.platform());
  refresh();
  return { ok: true, message: 'Saved. The league site, its emails and the office use the new look.' };
}

// ---- website language ----

const languagesSchema = z.object({
  language: z.enum(['en', 'fr'], { message: 'Choose English or French' }),
  switcher: f.bool(),
});

/** The public site's language (settings.languages.default) and whether visitors may switch (…switcher). */
export async function saveLanguages(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const parsed = parseForm(languagesSchema, fd);
  if (!parsed.ok) return parsed.state;
  const languages = { default: parsed.data.language, switcher: parsed.data.switcher };
  await audited(o, 'settings/branding', async tx => {
    // merged into the settings: every other key stays as it is
    await tx.update(leagues).set({
      settings: sql`coalesce(${leagues.settings}, '{}'::jsonb) || jsonb_build_object('languages', ${JSON.stringify(languages)}::jsonb)`,
    }).where(eq(leagues.id, o.league.id));
  });
  invalidateLeague(o.league.id);
  refresh();
  const name = languages.default === 'fr' ? 'French' : 'English';
  return {
    ok: true,
    message: languages.switcher
      ? `Saved. The league site is in ${name}, and visitors can switch between English and French.`
      : `Saved. The league site is in ${name}.`,
  };
}

// ---- domains ----

function platformHosts(): string[] {
  const out: string[] = [];
  try {
    out.push(new URL(env.appUrl).hostname);
  } catch { /* no app URL */ }
  if (process.env.RAILWAY_PUBLIC_DOMAIN) out.push(process.env.RAILWAY_PUBLIC_DOMAIN);
  for (const h of String(process.env.PLATFORM_HOSTS || '').split(',')) if (h.trim()) out.push(h.trim());
  return out;
}

const domainSchema = z.object({
  domain: f.required('The domain', 300),
  team: f.optional(12),
  primary: f.bool(),
});

export async function addDomain(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const plan = await leaguePlanState(o.league.id);
  if (!plan.has('domains')) return refuse(fd, notInPlan('A web address of its own', plan.plan?.name), 'domain');
  const parsed = parseForm(domainSchema, fd);
  if (!parsed.ok) return parsed.state;
  const domain = normalizeDomain(parsed.data.domain);
  const problem = domainProblem(domain, { platformHosts: platformHosts(), baseDomain: env.baseDomain });
  if (problem) return refuse(fd, problem, 'domain');
  let teamId: number | null = null;
  if (parsed.data.team) {
    teamId = idOf(parsed.data.team);
    const [t] = teamId ? await dbTeam(o.league.id, teamId) : [];
    if (!t) return refuse(fd, 'Choose one of the league\'s teams.', 'team');
  }
  const primary = !teamId && parsed.data.primary;
  const added = await audited(o, 'settings/domains', async tx => {
    const rows = await tx.insert(leagueDomains).values({ domain, leagueId: o.league.id, teamId, isPrimary: false })
      .onConflictDoNothing().returning({ domain: leagueDomains.domain });
    if (!rows.length) return false;
    if (primary) await makePrimary(tx, o.league.id, domain);
    return true;
  });
  if (!added) {
    return refuse(fd, 'That domain is already connected to a league on the platform.', 'domain');
  }
  invalidate(scopes.platform());
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: `${domain} added. Follow the steps below to point it at the platform.` };
}

type Tx = Parameters<Parameters<typeof audited>[2]>[0];

async function makePrimary(tx: Tx, leagueId: number, domain: string) {
  await tx.update(leagueDomains).set({ isPrimary: false })
    .where(and(eq(leagueDomains.leagueId, leagueId), eq(leagueDomains.isPrimary, true), ne(leagueDomains.domain, domain)));
  await tx.update(leagueDomains).set({ isPrimary: true })
    .where(and(eq(leagueDomains.leagueId, leagueId), eq(leagueDomains.domain, domain)));
}

async function dbTeam(leagueId: number, teamId: number) {
  return db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, leagueId))).limit(1);
}

async function ownDomain(leagueId: number, domain: string) {
  const [row] = await db.select().from(leagueDomains)
    .where(and(eq(leagueDomains.domain, normalizeDomain(domain)), eq(leagueDomains.leagueId, leagueId))).limit(1);
  return row ?? null;
}

export async function setPrimaryDomain(slug: string, domain: string): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/settings/domains`;
  const row = await ownDomain(o.league.id, domain);
  if (!row) redirect(withFlash(back, { err: 'That domain is not connected to this league.' }));
  if (row.teamId) redirect(withFlash(back, { err: 'A team\'s domain shows that team. Choose one of the league\'s own domains.' }));
  await audited(o, 'settings/domains', tx => makePrimary(tx, o.league.id, row.domain));
  invalidate(scopes.platform());
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `${row.domain} is now the league's main address.` }));
}

export async function removeDomain(slug: string, domain: string): Promise<void> {
  const o = await adminOffice(slug);
  const back = `${o.base}/settings/domains`;
  const row = await ownDomain(o.league.id, domain);
  if (!row) redirect(withFlash(back, { err: 'That domain is not connected to this league.' }));
  await audited(o, 'settings/domains', tx => tx.delete(leagueDomains)
    .where(and(eq(leagueDomains.domain, row.domain), eq(leagueDomains.leagueId, o.league.id))));
  invalidate(scopes.platform());
  invalidateLeague(o.league.id);
  redirect(withFlash(back, { ok: `${row.domain} removed. It no longer shows the league's site.` }));
}
