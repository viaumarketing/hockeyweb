// V1's alert subscriptions come over with V1's push keys when the platform can take them (no keys
// yet, the same keys, or no devices on its own), and are left behind (with a warning) otherwise.
import { createECDH } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFixture, type Fixture } from '../fixtures/import-v1/build';
import { dbAvailable, truncateAll } from '../helpers/db';

const ok = await dbAvailable();
const KEYS = { publicKey: `B${'q'.repeat(86)}`, privateKey: 'r'.repeat(43) };

describe.skipIf(!ok)('importing V1 alert subscriptions', () => {
  let fx: Fixture;
  beforeAll(async () => {
    await truncateAll();
    fs.rmSync(path.resolve(process.env.DATA_DIR || './data', 'media', 'leagues'), { recursive: true, force: true });
    fx = await buildFixture();
    const { DatabaseSync } = await import('node:sqlite');
    const v1 = new DatabaseSync(fx.dbPath);
    v1.prepare('insert into secrets (key, value, updated_at) values (?, ?, ?)').run('push.vapid', JSON.stringify({ publicKey: KEYS.publicKey, privateJwk: { d: KEYS.privateKey } }), Date.now());
    v1.prepare('update push_subs set endpoint = ?, p256dh = ?, auth = ? where id = 1')
      .run('https://fcm.googleapis.com/fcm/send/v1-phone', createECDH('prime256v1').generateKeys().toString('base64url'), Buffer.alloc(16, 1).toString('base64url'));
    v1.close();
  });
  afterAll(async () => {
    if (fx) fs.rmSync(fx.dir, { recursive: true, force: true });
    const { pool } = await import('@/db');
    await pool.end();
  });

  it('brings the devices and the keys onto a platform without its own', async () => {
    const { importV1 } = await import('@/lib/import-v1/importer');
    const { pool } = await import('@/db');
    const r = await importV1({ dbPath: fx.dbPath, uploadsDir: fx.uploadsDir, slug: 'fvhl' });
    expect(r.report.warnings.map(w => w.code)).not.toContain('skip-push_subs');
    const { rows } = await pool.query(`select s.endpoint, u.email from push_subscriptions s join users u on u.id = s.user_id`);
    expect(rows).toHaveLength(1);
    expect(rows[0].endpoint).toBe('https://fcm.googleapis.com/fcm/send/v1-phone');
    const { getSecret } = await import('@/lib/commerce/settings');
    expect(await getSecret('push.vapid')).toEqual(KEYS);
  });

  it('leaves them behind when the platform sends with other keys', async () => {
    const { importV1 } = await import('@/lib/import-v1/importer');
    const { setSecret } = await import('@/lib/commerce/settings');
    await setSecret('push.vapid', { publicKey: `B${'z'.repeat(86)}`, privateKey: 'z'.repeat(43) });
    const r = await importV1({ dbPath: fx.dbPath, uploadsDir: fx.uploadsDir, slug: 'fvhl2' });
    expect(r.report.warnings.map(w => w.code)).toContain('skip-push_subs');
  });
});
