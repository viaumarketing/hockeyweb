// The platform's terms of service or privacy policy, as written in Platform console → Settings.
import { notFound } from 'next/navigation';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { renderMarkdown } from '@/lib/markdown';

export async function PolicyPage({ kind }: { kind: 'terms' | 'privacy' }) {
  const g = await getGeneralSettings();
  const text = (kind === 'terms' ? g.termsText : g.privacyText)?.trim();
  if (!text) notFound();
  return (
    <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
      <p className="eyebrow">{g.name || env.platformName}</p>
      <h1 className="mt-1 font-display text-4xl font-extrabold uppercase tracking-tight text-brand sm:text-5xl">
        {kind === 'terms' ? 'Terms of service' : 'Privacy policy'}
      </h1>
      <article className="prose-hw mt-8" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
    </main>
  );
}
