// Overlays: pages made to be a browser source in OBS or vMix (1920×1080) over a league's live
// stream. Nothing but the overlay: no header or footer, and a transparent page, so only the bar
// shows over the video. They live on the platform's own address (src/components/video/score-bar).
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { overlayLeague } from '@/components/video/score-bar/data';

export const metadata: Metadata = { title: 'Score bar', robots: { index: false, follow: false } };

export default async function OverlayLayout({ children, params }: LayoutProps<'/overlay/[league]'>) {
  if (!(await overlayLeague((await params).league))) notFound();
  return (
    <>
      <style>{'html,body{background:transparent!important;overflow:hidden}'}</style>
      {children}
    </>
  );
}
