import type { Metadata, Viewport } from 'next';
import { Suspense } from 'react';
import { Flash } from '@/components/ui/Flash';
import { BRAND } from '@/lib/brand';
import { platformName } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { archivo, barlow, inter } from './fonts';
import './globals.css';

// Every page reads live data (scores, sign-in): nothing is pre-rendered at build time.
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const name = await platformName();
  return {
    metadataBase: new URL(env.appUrl),
    title: { default: name, template: `%s · ${name}` },
    description: 'Live scores, stats, standings and video for hockey leagues.',
    applicationName: name,
    // The Sportnex icon (public/brand). A league with a logo uses its own ([league]/layout.tsx).
    icons: {
      icon: [
        { url: '/favicon.ico', sizes: '48x48' },
        { url: '/brand/icon-192.png', type: 'image/png', sizes: '192x192' },
      ],
      apple: [{ url: '/brand/apple-touch-icon.png', sizes: '180x180' }],
    },
  };
}

export const viewport: Viewport = {
  themeColor: BRAND.black,
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={`${inter.variable} ${barlow.variable} ${archivo.variable}`}>
      <body className="min-h-dvh font-sans">
        {children}
        <Suspense>
          <Flash />
        </Suspense>
      </body>
    </html>
  );
}
