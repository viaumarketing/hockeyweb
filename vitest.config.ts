import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const root = path.dirname(fileURLToPath(import.meta.url));
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/hockeyweb_test';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(root, 'src'),
      // React's server-only guard has nothing to guard in tests
      'server-only': path.resolve(root, 'tests/stubs/empty.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['tests/global-setup.ts'],
    setupFiles: ['tests/setup.ts'],
    env: {
      DATABASE_URL: TEST_DATABASE_URL,
      NODE_ENV: 'test',
      DATA_DIR: path.resolve(root, 'test-results/data'),
      RESEND_API_KEY: '',
      STRIPE_SECRET_KEY: '',
    },
    // integration tests share one test database
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
