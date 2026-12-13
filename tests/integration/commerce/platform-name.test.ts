// The platform's name from Platform console → Settings reaches every place it is shown: pages
// (through platformName()), emails (platformBrand) and the account emails' wording. While the
// name is Sportnex, platform emails carry the logo; a renamed platform shows its name as text.
import { beforeEach, describe, expect, it } from 'vitest';
import { isSportnex } from '@/lib/brand';
import { DEFAULT_GENERAL, platformName, saveGeneralSettings } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { compose, platformBrand } from '@/lib/mail';
import { dbAvailable, truncateAll } from '../../helpers/db';

const available = await dbAvailable();

describe.skipIf(!available)('the platform name setting', () => {
  beforeEach(async () => {
    await truncateAll();
  });

  it('falls back to PLATFORM_NAME until the console sets one', async () => {
    expect(await platformName()).toBe(env.platformName);
    expect((await platformBrand()).name).toBe(env.platformName);
  });

  it('shows the console name on pages and emails, and goes back when cleared', async () => {
    await saveGeneralSettings({ ...DEFAULT_GENERAL, name: 'Rink Network' });
    expect(await platformName()).toBe('Rink Network');
    expect((await platformBrand()).name).toBe('Rink Network');

    await saveGeneralSettings({ ...DEFAULT_GENERAL, name: '' });
    expect(await platformName()).toBe(env.platformName);
  });

  it('puts the Sportnex logo at the top of platform emails, and the name after a rename', async () => {
    await saveGeneralSettings({ ...DEFAULT_GENERAL, name: 'Sportnex' });
    const brand = await platformBrand();
    expect(brand.logo).toBe(`${env.appUrl}/brand/sportnex-logo.png`);
    const html = compose(brand, { heading: 'Welcome' }).html;
    expect(html).toContain(`<img src="${brand.logo}"`);
    expect(html).toContain('alt="Sportnex"');

    await saveGeneralSettings({ ...DEFAULT_GENERAL, name: 'Rink Network' });
    const renamed = await platformBrand();
    expect(renamed.logo).toBeNull();
    const plain = compose(renamed, { heading: 'Welcome' }).html;
    expect(plain).not.toContain('<img');
    expect(plain).toContain('Rink Network');
  });
});

describe('isSportnex', () => {
  it('matches the name however it is written, and nothing else', () => {
    expect(isSportnex('Sportnex')).toBe(true);
    expect(isSportnex(' SPORTNEX ')).toBe(true);
    expect(isSportnex('Sportnex Hockey')).toBe(false);
    expect(isSportnex('Rink Network')).toBe(false);
  });
});
