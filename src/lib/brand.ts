// Sportnex's look: its colours and the logo files in public/brand (cut from the masters in
// assets/brand). League sites and league emails use the league's own colours instead.

export const BRAND = {
  /** headers, footers and primary buttons */
  black: '#0b0b0d',
  /** buttons and links: a shade deeper than the logo, so white on it (and it on white) reads at 4.5:1 or better */
  red: '#e00a0d',
  /** the logo's own red, for highlights on black */
  logoRed: '#fc0c0e',
  /** the wordmark, white and red: for dark backgrounds only */
  logo: { src: '/brand/sportnex-logo.png', width: 720, height: 215 },
  /** the app icon: a black tile, fine on any background */
  icon: '/brand/icon-96.png',
} as const;

/** The logo files spell out "Sportnex": a platform renamed in the console shows its name as text instead. */
export function isSportnex(name: string): boolean {
  return name.trim().toLowerCase() === 'sportnex';
}
