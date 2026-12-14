// Phone alerts on an iPhone or iPad: what the browser says about itself tells whether a fan can turn
// alerts on now, needs to put the site on the Home Screen first, update iOS, or leave an app's own
// browser for Safari.
import { describe, expect, it } from 'vitest';
import { inAppBrowser, iosPushState, iosVersion, isIos } from '@/app/(platform)/account/following/ios-push';

const IPHONE_17 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1';
const IPHONE_16_3 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1';
const IPHONE_16_4 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.4 Mobile/15E148 Safari/604.1';
const IPHONE_15 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1';
const IPAD_OLD = 'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
// an iPad asks for the desktop site and says "Macintosh"; a Mac says the same, without a touch screen
const DESKTOP_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const CHROME_IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1';
const INSTAGRAM = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 334.0.4.32.98 (iPhone15,2; iOS 17_5; en_US; en; scale=3.00; 1179x2556)';
const FACEBOOK = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.43.109;FBBV/600000000;FBDV/iPhone15,2]';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

describe('iPhones and iPads', () => {
  it('knows an iPhone or iPad, including an iPad asking for the desktop site', () => {
    expect(isIos(IPHONE_17)).toBe(true);
    expect(isIos(IPAD_OLD)).toBe(true);
    expect(isIos(DESKTOP_SAFARI, 5)).toBe(true);
    expect(isIos(DESKTOP_SAFARI, 0)).toBe(false);
    expect(isIos(ANDROID, 5)).toBe(false);
  });

  it('reads the iOS version', () => {
    expect(iosVersion(IPHONE_17)).toEqual([17, 2]);
    expect(iosVersion(IPHONE_16_3)).toEqual([16, 3]);
    expect(iosVersion(IPAD_OLD)).toEqual([16, 6]);
    expect(iosVersion(DESKTOP_SAFARI)).toEqual([17, 4]);
    expect(iosVersion('Mozilla/5.0 (iPhone)')).toBeNull();
  });

  it('knows an app’s own browser', () => {
    expect(inAppBrowser(INSTAGRAM)).toBe(true);
    expect(inAppBrowser(FACEBOOK)).toBe(true);
    expect(inAppBrowser(IPHONE_17)).toBe(false);
    expect(inAppBrowser(CHROME_IOS)).toBe(false);
  });
});

describe('what the alerts card shows', () => {
  const state = (ua: string, o: { touchPoints?: number; standalone?: boolean; hasPush?: boolean } = {}) =>
    iosPushState({ ua, touchPoints: o.touchPoints ?? 0, standalone: o.standalone ?? false, hasPush: o.hasPush ?? false });

  it('leaves other phones and computers to the usual button', () => {
    expect(state(ANDROID, { hasPush: true })).toBe('not-ios');
    expect(state(ANDROID)).toBe('not-ios');
    expect(state(DESKTOP_SAFARI, { hasPush: true })).toBe('not-ios');
  });

  it('shows the Home Screen steps in Safari or another browser on iOS 16.4 or later', () => {
    expect(state(IPHONE_17)).toBe('home-screen');
    expect(state(IPHONE_16_4)).toBe('home-screen');
    expect(state(IPAD_OLD)).toBe('home-screen');
    expect(state(DESKTOP_SAFARI, { touchPoints: 5 })).toBe('home-screen');
    expect(state(CHROME_IOS)).toBe('home-screen');
    // a version it can't read: the steps, which say what they need
    expect(state('Mozilla/5.0 (iPhone)')).toBe('home-screen');
  });

  it('shows the button once the site is opened from the Home Screen', () => {
    expect(state(IPHONE_17, { standalone: true, hasPush: true })).toBe('ready');
  });

  it('asks for an update before iOS 16.4', () => {
    expect(state(IPHONE_16_3)).toBe('update');
    expect(state(IPHONE_15)).toBe('update');
    expect(state(IPHONE_16_3, { standalone: true })).toBe('update');
  });

  it('sends a fan from an app’s own browser to Safari', () => {
    expect(state(INSTAGRAM)).toBe('in-app');
    expect(state(FACEBOOK)).toBe('in-app');
  });

  it('says alerts can’t work when the Home Screen app still has none', () => {
    expect(state(IPHONE_17, { standalone: true })).toBe('unsupported');
  });
});
