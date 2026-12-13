// The platform's name from Platform console → Settings reaches every place it is shown: pages
// (through platformName()), emails (platformBrand) and the account emails' wording.
import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_GENERAL, platformName, saveGeneralSettings } from '@/lib/commerce/settings';
import { env } from '@/lib/env';
import { platformBrand } from '@/lib/mail';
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
});
