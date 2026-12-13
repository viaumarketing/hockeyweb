import Link from 'next/link';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { env } from '@/lib/env';

export async function PlatformFooter() {
  const g = await getGeneralSettings();
  return (
    <footer className="mt-16 border-t border-slate-200 bg-white">
      <div className="mx-auto flex max-w-7xl flex-col gap-4 px-4 py-8 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <p>© {new Date().getFullYear()} {env.platformName}. Scores, stats and video for hockey leagues.</p>
        <nav className="flex flex-wrap gap-4">
          <Link href="/leagues" className="hover:text-slate-800">Leagues</Link>
          <Link href="/packages" className="hover:text-slate-800">Packages</Link>
          <Link href="/account" className="hover:text-slate-800">Account</Link>
          <Link href="/api/v2" className="hover:text-slate-800">API</Link>
          {g.termsText?.trim() && <Link href="/terms" className="hover:text-slate-800">Terms</Link>}
          {g.privacyText?.trim() && <Link href="/privacy" className="hover:text-slate-800">Privacy</Link>}
          {g.supportEmail && <a href={`mailto:${g.supportEmail}`} className="hover:text-slate-800">Help</a>}
        </nav>
      </div>
    </footer>
  );
}
