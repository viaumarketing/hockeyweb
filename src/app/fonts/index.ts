// Inter for text and Barlow Condensed for scores and headings, served from this site
// (SIL Open Font License: see OFL-*.txt).
import localFont from 'next/font/local';

export const inter = localFont({
  src: [
    { path: './inter-latin-wght-normal.woff2', weight: '100 900', style: 'normal' },
    { path: './inter-latin-ext-wght-normal.woff2', weight: '100 900', style: 'normal' },
  ],
  variable: '--font-inter',
  display: 'swap',
});

export const barlow = localFont({
  src: [
    { path: './barlow-condensed-latin-600-normal.woff2', weight: '600', style: 'normal' },
    { path: './barlow-condensed-latin-700-normal.woff2', weight: '700', style: 'normal' },
    { path: './barlow-condensed-latin-800-normal.woff2', weight: '800', style: 'normal' },
  ],
  variable: '--font-barlow',
  display: 'swap',
});
