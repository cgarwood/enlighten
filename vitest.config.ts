import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{packages,drivers,apps}/*/{src,test}/**/*.test.ts'],
    testTimeout: 15_000,
    passWithNoTests: true,
  },
});
