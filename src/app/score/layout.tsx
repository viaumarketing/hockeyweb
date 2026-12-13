// The scoring console's own full-screen frame, outside the office: dark and high-contrast for a
// tablet at the rink.
import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: { default: 'Scoring', template: '%s · Scoring' },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: '#020617',
  colorScheme: 'dark',
};

export default function ScoreLayout({ children }: LayoutProps<'/score'>) {
  return <div className="min-h-dvh bg-slate-950 text-white [color-scheme:dark]">{children}</div>;
}
