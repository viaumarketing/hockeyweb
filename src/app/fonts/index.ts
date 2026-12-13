// Inter for text and Barlow Condensed for scores and headings on the platform pages, served from this site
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

// Archivo for the league and team sites: one variable family with weight (100-900) and width
// (62%-125%) axes, so headings and scores set condensed and body text sets at normal width.
export const archivo = localFont({
  src: [
    { path: './archivo-latin-wdth-normal.woff2', weight: '100 900', style: 'normal' },
    { path: './archivo-latin-ext-wdth-normal.woff2', weight: '100 900', style: 'normal' },
  ],
  declarations: [{ prop: 'font-stretch', value: '62% 125%' }],
  variable: '--font-archivo',
  display: 'swap',
});
