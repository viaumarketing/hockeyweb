import type { Metadata, Viewport } from 'next';
import { Suspense } from 'react';
import { Flash } from '@/components/ui/Flash';
import { env } from '@/lib/env';
import { barlow, inter } from './fonts';
import './globals.css';

// Every page reads live data (scores, sign-in): nothing is pre-rendered at build time.
export const dynamic = 'force-dynamic';

export function generateMetadata(): Metadata {
  return {
    metadataBase: new URL(env.appUrl),
    title: { default: env.platformName, template: `%s · ${env.platformName}` },
    description: 'Live scores, stats, standings and video for hockey leagues.',
    applicationName: env.platformName,
  };
}

export const viewport: Viewport = {
  themeColor: '#0b1f3a',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={`${inter.variable} ${barlow.variable}`}>
      <body className="min-h-dvh font-sans">
        {children}
        <Suspense>
          <Flash />
        </Suspense>
      </body>
    </html>
  );
}
