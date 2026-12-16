import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['tests/unit/**/*.test.ts'], environment: 'node' } },
      {
        test: {
          name: 'integration', include: ['tests/integration/**/*.test.ts'], environment: 'node',
          globalSetup: ['tests/integration/global-setup.ts'], setupFiles: ['tests/integration/setup.ts'],
          fileParallelism: false, testTimeout: 60000, hookTimeout: 120000,
        },
      },
    ],
  },
});
