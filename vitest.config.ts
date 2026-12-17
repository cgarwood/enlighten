import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{packages,drivers}/*/{src,test}/**/*.test.ts'],
    passWithNoTests: true,
  },
});
