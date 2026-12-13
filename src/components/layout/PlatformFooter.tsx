import Link from 'next/link';
import { getGeneralSettings, platformName } from '@/lib/commerce/settings';
import { BrandLogo } from './BrandLogo';

export async function PlatformFooter() {
  const g = await getGeneralSettings();
  const name = await platformName();
  return (
    <footer className="mt-16 border-t border-white/10 bg-brand text-white/60">
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-10 text-sm sm:flex-row sm:items-end sm:justify-between sm:px-6">
        <div className="flex flex-col gap-3">
          <Link href="/" className="w-fit text-white"><BrandLogo name={name} height={30} /></Link>
          <p>© {new Date().getFullYear()} {name}. Scores, stats and video for hockey leagues.</p>
        </div>
        <nav className="flex flex-wrap gap-x-5 gap-y-2">
          <Link href="/leagues" className="hover:text-white">Leagues</Link>
          <Link href="/packages" className="hover:text-white">Packages</Link>
          <Link href="/pricing" className="hover:text-white">For leagues</Link>
          <Link href="/account" className="hover:text-white">Account</Link>
          <Link href="/api/v2" className="hover:text-white">API</Link>
          {g.termsText?.trim() && <Link href="/terms" className="hover:text-white">Terms</Link>}
          {g.privacyText?.trim() && <Link href="/privacy" className="hover:text-white">Privacy</Link>}
          {g.supportEmail && <a href={`mailto:${g.supportEmail}`} className="hover:text-white">Help</a>}
        </nav>
      </div>
    </footer>
  );
}
