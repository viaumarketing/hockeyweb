// A page the league wrote for its website (or a team for its own): tickets, contact, code of
// conduct... in the visitor's language when it has a French version. A draft shows only to the
// league's office, as a preview.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Page } from '@/components/site/Section';
import { Notice } from '@/components/ui/Notice';
import { getViewer } from '@/lib/auth/viewer';
import { todayIn } from '@/lib/dates';
import { translator } from '@/lib/i18n';
import { siteDay } from '@/lib/i18n/format';
import { siteLocale } from '@/lib/i18n/server';
import type { Site } from '@/lib/leagues';
import { plainText, renderMarkdown } from '@/lib/markdown';
import { canManageContent } from '@/lib/people/context';
import { pageSlugProblem, pageText } from '@/lib/site/page-rules';
import { anyPage, publishedPage } from '@/lib/site/pages';
import { siteOr404 } from '@/lib/site/params';

async function load(site: Site, raw: string) {
  let slug = '';
  try {
    slug = decodeURIComponent(raw).toLowerCase();
  } catch {
    return null;
  }
  if (pageSlugProblem(slug)) return null;
  const page = await publishedPage(site.league.id, site.teamId, slug);
  if (page) return { page, preview: false };
  // not published: a preview for the league's office (custom domains don't share its sign-in)
  if (site.mode === 'domain') return null;
  if (!canManageContent(await getViewer(), site.league.id)) return null;
  const draft = await anyPage(site.league.id, site.teamId, slug);
  return draft ? { page: draft, preview: true } : null;
}

export async function generateMetadata({ params }: PageProps<'/[league]/p/[slug]'>): Promise<Metadata> {
  const { league: seg, slug } = await params;
  const site = await siteOr404(seg);
  const found = await load(site, slug);
  if (!found) return {};
  const t = pageText(found.page, await siteLocale(site.league));
  const description = plainText(t.body, 200);
  return {
    title: t.title,
    description: description || undefined,
    robots: found.preview ? { index: false, follow: false } : undefined,
    openGraph: { title: t.title, description: description || undefined },
  };
}

export default async function SitePagePage({ params }: PageProps<'/[league]/p/[slug]'>) {
  const { league: seg, slug } = await params;
  const site = await siteOr404(seg);
  const found = await load(site, slug);
  if (!found) notFound();
  const locale = await siteLocale(site.league);
  const t = pageText(found.page, locale);
  const tr = translator(locale);
  const html = renderMarkdown(t.body);
  const [before, after] = tr('Updated {date}').split('{date}');
  return (
    <Page narrow>
      <article lang={t.lang === locale ? undefined : t.lang}>
        {found.preview && (
          <Notice tone="warning" className="mb-6" title={tr('Draft|page')}>
            {tr('This page is not on the website yet. Only the league’s office sees this preview: publish it in the office, under Pages & menu.')}
          </Notice>
        )}
        <h1 className="font-display text-4xl leading-[1.05] font-extrabold tracking-tight text-slate-900 uppercase sm:text-5xl">{t.title}</h1>
        <div aria-hidden className="mt-4 h-1 w-16 bg-accent" />
        {html ? (
          <div className="prose-hw mt-8 max-w-none text-[1.0625rem]" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <p className="mt-8 text-slate-500">{tr('This page has no text yet.')}</p>
        )}
        <p className="mt-10 border-t border-line pt-4 text-sm text-slate-500">
          {before}<time dateTime={found.page.updatedAt.toISOString()}>{siteDay(locale, todayIn(site.league.timezone, found.page.updatedAt), 'long')}</time>{after}
        </p>
      </article>
    </Page>
  );
}
