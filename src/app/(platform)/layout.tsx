import type { Metadata } from 'next';
import { PlatformFooter } from '@/components/layout/PlatformFooter';
import { PlatformHeader } from '@/components/layout/PlatformHeader';

// The platform's pages can be installed as an app, and share as a wide card
// (opengraph-image.png in this folder: the logo on black).
export const metadata: Metadata = {
  manifest: '/manifest.webmanifest',
  // opened from an iPhone's Home Screen as an app (alerts on iOS need it)
  appleWebApp: { capable: true, title: 'Sportnex', statusBarStyle: 'default' },
  twitter: { card: 'summary_large_image' },
};

export default function PlatformLayout({ children }: LayoutProps<'/'>) {
  return (
    // a dark page (data-tone="dark", like /watch) runs into the black footer without a light gap
    <div className="flex min-h-dvh flex-col has-[[data-tone=dark]]:bg-brand">
      <PlatformHeader />
      <div className="flex-1">{children}</div>
      <PlatformFooter />
    </div>
  );
}
