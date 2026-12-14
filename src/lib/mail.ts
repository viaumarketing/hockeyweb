// Email. With RESEND_API_KEY set, mail goes out through Resend from MAIL_FROM, by a background job
// (retried if Resend is down). Without it nothing is sent: each message waits in the outbox
// (platform console → Email), so sign-ups and resets can be tried before mail is set up.
import { eq, lt } from 'drizzle-orm';
import { db } from '@/db';
import { emailLog, leagues } from '@/db/schema';
import { BRAND, isSportnex } from '@/lib/brand';
import { platformName } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { translator, type Locale } from '@/lib/i18n';
import { defineJob, enqueue } from '@/lib/jobs';
import { waitMailTurn } from '@/lib/mail-pace';
import { escapeHtml as esc, isEmail, safeColor } from '@/lib/text';

const KEEP_DAYS = 90;

export interface Brand {
  name: string;
  primary: string;
  accent: string;
  contact?: string | null;
  /** an image for the top band (absolute address; drawn on `primary`), instead of the name */
  logo?: string | null;
}

export async function platformBrand(): Promise<Brand> {
  const name = await platformName();
  return {
    name, primary: BRAND.black, accent: BRAND.red, contact: null,
    logo: isSportnex(name) ? `${env.appUrl}${BRAND.logo.src}` : null,
  };
}

export async function leagueBrand(leagueId: number | null | undefined): Promise<Brand> {
  if (!leagueId) return platformBrand();
  const [l] = await db.select({ name: leagues.name, primary: leagues.primaryColor, accent: leagues.secondaryColor, contact: leagues.contactEmail })
    .from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  if (!l) return platformBrand();
  return { name: l.name, primary: safeColor(l.primary, '#0b1f3a'), accent: safeColor(l.accent, '#c8102e'), contact: l.contact };
}

export interface MessageParts {
  heading: string;
  lines?: string[];
  sections?: { title: string; items: string[] }[];
  button?: { label: string; url: string };
  /** a picture under the heading (a game's score picture): an absolute address */
  image?: { url: string; alt: string; width: number; height: number } | null;
  after?: string[];
  /** the page that turns this kind of email off (alerts), linked at the bottom */
  unsubscribe?: string | null;
  /** the language of the layout's own words (fans' emails); English when not given */
  locale?: Locale | null;
}

/** The logo in the top band: 40 pixels tall. */
const LOGO_H = 40;
const LOGO_W = Math.round((LOGO_H * BRAND.logo.width) / BRAND.logo.height);

/** One plain layout for every message. Values are escaped here; pass plain text. */
export function compose(brand: Brand, m: MessageParts): { html: string; text: string } {
  const { heading, lines = [], sections = [], button, image, after = [], unsubscribe } = m;
  const tr = translator(m.locale ?? 'en');
  const p = (t: string) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#1e293b">${esc(t)}</p>`;
  const sec = (x: { title: string; items: string[] }) =>
    `<h2 style="margin:22px 0 8px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:${brand.primary}">${esc(x.title)}</h2>`
    + `<ul style="margin:0 0 6px;padding:0 0 0 20px">${x.items.map(i => `<li style="margin:0 0 8px;font-size:15px;line-height:1.5;color:#1e293b">${esc(i)}</li>`).join('')}</ul>`;
  const html = `<!doctype html><html${m.locale ? ` lang="${m.locale}"` : ''}><body style="margin:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:${brand.primary};color:#ffffff;padding:${brand.logo ? '14px 24px' : '16px 24px'};font-size:16px;font-weight:bold">${brand.logo
    ? `<img src="${esc(brand.logo)}" width="${LOGO_W}" height="${LOGO_H}" alt="${esc(brand.name)}" style="display:block;border:0;width:${LOGO_W}px;height:${LOGO_H}px;color:#ffffff">`
    : esc(brand.name)}</td></tr>
<tr><td style="padding:26px 24px 10px">
<h1 style="margin:0 0 16px;font-size:22px;color:#0f172a">${esc(heading)}</h1>
${image ? `<p style="margin:0 0 16px"><img src="${esc(image.url)}" width="472" height="${Math.round((472 * image.height) / image.width)}" alt="${esc(image.alt)}" style="display:block;border:0;width:100%;max-width:472px;height:auto;border-radius:8px"></p>` : ''}
${lines.map(p).join('\n')}
${sections.map(sec).join('\n')}
${button ? `<p style="margin:22px 0"><a href="${esc(button.url)}" style="display:inline-block;background:${brand.accent};color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:8px">${esc(button.label)}</a></p>
<p style="margin:0 0 14px;font-size:12px;line-height:1.5;color:#64748b">${esc(tr("If the button doesn't work, copy this address into your browser:"))}<br><span style="word-break:break-all">${esc(button.url)}</span></p>` : ''}
${after.map(p).join('\n')}
</td></tr>
<tr><td style="padding:14px 24px 22px;font-size:12px;color:#94a3b8">${esc(brand.name)}${brand.contact ? ` · ${esc(brand.contact)}` : ''}${unsubscribe ? `<br>${esc(tr('You get these emails because you turned them on in your account.'))} <a href="${esc(unsubscribe)}" style="color:#64748b">${esc(tr('Stop these emails'))}</a>` : ''}</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    heading, '',
    ...lines.flatMap(l => [l, '']),
    ...sections.flatMap(x => [x.title.toUpperCase(), ...x.items.map(i => `- ${i}`), '']),
    ...(button ? [`${button.label}: ${button.url}`, ''] : []),
    ...after.flatMap(l => [l, '']),
    `— ${brand.name}`,
    ...(unsubscribe ? ['', `${tr('You get these emails because you turned them on in your account.')} ${tr('Stop them: {url}', { url: unsubscribe })}`] : []),
  ].join('\n');
  return { html, text };
}

/** "League <office@league.ca>": MAIL_FROM may be a whole From line or just the address. */
export function fromLine(name: string): string {
  const display = String(name || '').replace(/["<>\r\n\\]/g, '').trim().slice(0, 80) || env.platformName;
  const v = env.mailFrom || '';
  if (/<[^<>\s@]+@[^<>\s@]+>$/.test(v)) return v;
  if (/^[^<>\s@]+@[^<>\s@]+$/.test(v)) return `"${display}" <${v}>`;
  return `"${display}" <onboarding@resend.dev>`;
}

export const mailConfigured = () => !!env.resendApiKey;

export interface SendMail extends MessageParts {
  to: string;
  subject: string;
  leagueId?: number | null;
  userId?: number | null;
  /** what this is: verify, reset, magic, invite, alert, report, receipt... */
  kind?: string;
}

/** Send a message (or keep it in the outbox). Returns the email log id, or null for a bad address. */
export async function sendMail(m: SendMail): Promise<number | null> {
  const to = String(m.to || '').trim();
  if (!isEmail(to)) return null;
  const brand = await leagueBrand(m.leagueId);
  const { html, text } = compose(brand, m);
  const status = mailConfigured() ? 'queued' : 'outbox';
  const [row] = await db.insert(emailLog).values({
    leagueId: m.leagueId ?? null, toAddr: to, subject: m.subject, kind: m.kind ?? null, status,
    bodyText: text, bodyHtml: html, userId: m.userId ?? null,
  }).returning({ id: emailLog.id });
  if (status === 'outbox') {
    if (!env.isTest) console.log(`[mail] (outbox) to ${to}: ${m.subject}`);
    return row.id;
  }
  await enqueue('mail.send', {
    id: row.id, from: fromLine(brand.name), replyTo: brand.contact && isEmail(brand.contact) ? brand.contact : null,
    unsubscribe: m.unsubscribe ?? null,
  });
  return row.id;
}

interface DeliverJob {
  id: number;
  from: string;
  replyTo: string | null;
  unsubscribe: string | null;
}

defineJob<DeliverJob>({
  name: 'mail.send',
  concurrency: 1,
  retryLimit: 4,
  retryDelaySec: 60,
  async run({ id, from, replyTo, unsubscribe }) {
    const [m] = await db.select().from(emailLog).where(eq(emailLog.id, id)).limit(1);
    if (!m || m.status === 'sent') return;
    await db.update(emailLog).set({ status: 'sending' }).where(eq(emailLog.id, id));
    // a mail app's own "unsubscribe" button uses these (one click, RFC 8058)
    const headers = unsubscribe ? { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined;
    let why = '';
    try {
      await waitMailTurn(); // spaced out: Resend takes two a second
      const r = await fetch(env.resendApiUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.resendApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from, to: [m.toAddr], subject: m.subject, html: m.bodyHtml, text: m.bodyText,
          ...(replyTo ? { reply_to: replyTo } : {}), ...(headers ? { headers } : {}),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (r.ok) {
        // the body is kept only while a message waits; once sent, the log keeps the text alone
        await db.update(emailLog).set({ status: 'sent', error: null, bodyHtml: null }).where(eq(emailLog.id, id));
        return;
      }
      why = `HTTP ${r.status}`;
      try {
        const j = (await r.json()) as { message?: string };
        if (j?.message) why += `: ${String(j.message).slice(0, 300)}`;
      } catch {
        /* no details */
      }
      // a refused address won't work on a second try
      if (r.status >= 400 && r.status < 500 && r.status !== 429) {
        await db.update(emailLog).set({ status: 'failed', error: why }).where(eq(emailLog.id, id));
        return;
      }
    } catch (err) {
      why = String((err as Error)?.message || err).slice(0, 300);
    }
    await db.update(emailLog).set({ status: 'failed', error: why }).where(eq(emailLog.id, id));
    throw new Error(why); // retried by the job runner
  },
});

export async function pruneEmailLog(): Promise<void> {
  await db.delete(emailLog).where(lt(emailLog.createdAt, new Date(Date.now() - KEEP_DAYS * 86_400_000)));
}
