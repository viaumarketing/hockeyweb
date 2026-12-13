// Colour checks for a league's branding (WCAG 2.1 contrast), shared by the server and the
// branding page's live preview.
import { contrastText, safeColor } from '@/lib/text';

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function rgb(hex: string): [number, number, number] {
  const c = safeColor(hex, '#000000').slice(1);
  const full = c.length === 3 ? c.split('').map(x => x + x).join('') : c;
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}

/** Relative luminance, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Contrast ratio between two colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

export interface ColorCheck {
  label: string;
  ratio: number;
  /** what the ratio has to reach */
  needs: number;
  ok: boolean;
  advice: string;
}

/** What a league's two colours are used for, and whether each stays readable. */
export function brandChecks(primary: string, secondary: string): ColorCheck[] {
  const p = safeColor(primary);
  const s = safeColor(secondary);
  const headerText = contrastText(p);
  const checks: Omit<ColorCheck, 'ok'>[] = [
    {
      label: 'Text on the header bar',
      ratio: contrastRatio(p, headerText),
      needs: 4.5,
      advice: 'Pick a darker or a lighter main colour: the league name and menu sit on it.',
    },
    {
      label: 'Main colour as text and links on white',
      ratio: contrastRatio(p, '#ffffff'),
      needs: 3,
      advice: 'Links, tabs and buttons use the main colour on white pages: a very light colour fades out.',
    },
    {
      label: 'Text on buttons in the second colour',
      ratio: contrastRatio(s, contrastText(s)),
      needs: 4.5,
      advice: 'Buttons and highlights use the second colour: pick one that is clearly darker or lighter.',
    },
  ];
  return checks.map(c => ({ ...c, ok: c.ratio >= c.needs }));
}
