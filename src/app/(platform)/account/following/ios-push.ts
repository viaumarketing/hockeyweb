// Alerts on an iPhone or iPad: Safari (and the other iOS browsers) show a website's alerts only once
// the site is on the Home Screen and opened from its icon, from iOS 16.4. What a browser says about
// itself tells which step a fan is at, so the page can show the next one instead of a button that
// can't work. Pure, for the tests.

export type IosPush =
  /** not an iPhone or iPad: the usual opt-in */
  | 'not-ios'
  /** this browser can ask for alerts (on iOS: opened from the Home Screen) */
  | 'ready'
  /** iOS before 16.4: no alerts from websites at all */
  | 'update'
  /** an app's own browser (Instagram, Facebook...), which can't add the site to the Home Screen */
  | 'in-app'
  /** Safari (or another browser) that can add the site to the Home Screen first */
  | 'home-screen'
  /** opened from the Home Screen, yet no alerts (restricted by the device's settings) */
  | 'unsupported';

/** An iPhone, iPod or iPad (iPads ask for the desktop site and say "Macintosh", but have a touch screen). */
export function isIos(ua: string, touchPoints = 0): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
}

/** The iOS version a browser reports: [16, 4] from "OS 16_4 like Mac OS X", or Safari's "Version/17.2"; null if neither. */
export function iosVersion(ua: string): [number, number] | null {
  const os = /\bOS (\d+)[_.](\d+)(?:[_.]\d+)? like Mac OS X/.exec(ua);
  if (os) return [Number(os[1]), Number(os[2])];
  const safari = /\bVersion\/(\d+)\.(\d+)/.exec(ua);
  return safari ? [Number(safari[1]), Number(safari[2])] : null;
}

/** An app's own browser: links opened inside Instagram, Facebook, TikTok, the Google app... */
export function inAppBrowser(ua: string): boolean {
  return /FBAN|FBAV|FB_IAB|Instagram|LinkedInApp|Snapchat|TikTok|musical_ly|BytedanceWebview|Pinterest|Twitter|\bLine\/|GSA\//.test(ua);
}

/** Where an iPhone or iPad stands with website alerts. */
export function iosPushState(o: { ua: string; touchPoints?: number; standalone: boolean; hasPush: boolean }): IosPush {
  if (!isIos(o.ua, o.touchPoints)) return 'not-ios';
  if (o.hasPush) return 'ready';
  const v = iosVersion(o.ua);
  if (v && (v[0] < 16 || (v[0] === 16 && v[1] < 4))) return 'update';
  if (o.standalone) return 'unsupported';
  if (inAppBrowser(o.ua)) return 'in-app';
  return 'home-screen';
}
