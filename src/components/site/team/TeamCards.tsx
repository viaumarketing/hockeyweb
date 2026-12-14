// Cards a team's page and its own site share: tickets, contact details and the team's sponsors.
import { Globe, Mail, Phone, Ticket } from 'lucide-react';
import { Card, CardHeader } from '@/components/ui/Card';
import { cx } from '@/lib/cx';
import type { TeamRow } from '@/lib/hockey/queries';
import type { Translator } from '@/lib/i18n';
import { siteText } from '@/lib/site/language';
import type { SponsorRow } from '@/lib/site/teamsite';
import { mediaUrl } from '@/lib/storage-url';
import { cleanUrl } from '@/lib/text';

type TicketTeam = Pick<TeamRow, 'name' | 'ticketsInfo' | 'ticketsUrl'>;

export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}

/** The "Buy tickets" button: the team's ticket page, in a new tab. */
export async function BuyTickets({ team, className, t: given }: { team: TicketTeam; className?: string; t?: Translator }) {
  const url = cleanUrl(team.ticketsUrl);
  if (!url) return null;
  const t = await siteText(given);
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className={cx('inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-semibold text-accent-contrast shadow-sm hover:brightness-110', className)}
    >
      <Ticket className="size-4" aria-hidden /> {t('Buy tickets')}
    </a>
  );
}

/** Ticket prices and where to buy them, with the button. Nothing when the team gave neither. */
export async function TicketsCard({ team, title, id, t: given }: { team: TicketTeam; title?: string; id?: string; t?: Translator }) {
  const info = team.ticketsInfo?.trim();
  if (!info && !cleanUrl(team.ticketsUrl)) return null;
  const t = await siteText(given);
  return (
    <section id={id} className="card scroll-mt-24 overflow-hidden">
      <CardHeader title={<span className="flex items-center gap-2"><Ticket className="size-4 text-accent" aria-hidden />{title ?? t('Tickets')}</span>} />
      <div className="space-y-3 p-5">
        {info && <p className="whitespace-pre-line text-sm text-slate-700">{info}</p>}
        <BuyTickets team={team} t={t} />
      </div>
    </section>
  );
}

/** The team's email, phone and website. Nothing when it has none. */
export async function ContactCard({ team, id, showWebsite = true, t: given }: { team: Pick<TeamRow, 'email' | 'phone' | 'website'>; id?: string; showWebsite?: boolean; t?: Translator }) {
  const website = showWebsite ? cleanUrl(team.website) : null;
  if (!team.email && !team.phone && !website) return null;
  const t = await siteText(given);
  const row = 'flex items-center gap-3 py-2.5 text-sm';
  return (
    <section id={id} className="card scroll-mt-24 overflow-hidden">
      <CardHeader title={t('Contact')} />
      <ul className="divide-y divide-slate-100 px-5">
        {team.email && (
          <li className={row}>
            <Mail className="size-4 shrink-0 text-slate-400" aria-hidden />
            <a href={`mailto:${team.email}`} className="link min-w-0 truncate">{team.email}</a>
          </li>
        )}
        {team.phone && (
          <li className={row}>
            <Phone className="size-4 shrink-0 text-slate-400" aria-hidden />
            <a href={telHref(team.phone)} className="link">{team.phone}</a>
          </li>
        )}
        {website && (
          <li className={row}>
            <Globe className="size-4 shrink-0 text-slate-400" aria-hidden />
            <a href={website} target="_blank" rel="noopener noreferrer" className="link min-w-0 truncate">{website.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}</a>
          </li>
        )}
      </ul>
    </section>
  );
}

function SponsorLogo({ s, className }: { s: SponsorRow; className?: string }) {
  const logo = mediaUrl(s.logoKey);
  const inner = logo
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={logo} alt={s.name} className={cx('w-auto object-contain', className)} loading="lazy" />
    : <span className="text-sm font-semibold text-slate-600">{s.name}</span>;
  const url = cleanUrl(s.url);
  return url
    ? <a href={url} target="_blank" rel="noopener noreferrer sponsored" title={s.name} className="flex items-center justify-center">{inner}</a>
    : <span title={s.name} className="flex items-center justify-center">{inner}</span>;
}

/** The team's sponsors, in a card on its page. */
export async function SponsorsCard({ sponsors, title, t: given }: { sponsors: SponsorRow[]; title?: string; t?: Translator }) {
  if (!sponsors.length) return null;
  const t = await siteText(given);
  return (
    <Card>
      <CardHeader title={title ?? t('Our partners')} />
      <ul className="grid grid-cols-2 gap-4 p-5">
        {sponsors.map(s => (
          <li key={s.id} className="flex min-h-14 items-center justify-center rounded-lg bg-slate-50 p-3">
            <SponsorLogo s={s} className="max-h-12" />
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** The band of sponsors above a team site's footer. */
export async function SponsorBand({ sponsors, t: given }: { sponsors: SponsorRow[]; t?: Translator }) {
  if (!sponsors.length) return null;
  const t = await siteText(given);
  return (
    <section aria-labelledby="partners-title" className="border-t border-slate-200 bg-white">
      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
        <h2 id="partners-title" className="eyebrow text-center">{t('Thank you to our partners')}</h2>
        <ul className="mt-5 flex flex-wrap items-center justify-center gap-x-10 gap-y-5">
          {sponsors.map(s => (
            <li key={s.id}>
              <SponsorLogo s={s} className="h-12 opacity-90 transition hover:opacity-100" />
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
