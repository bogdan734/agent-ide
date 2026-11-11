import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The page's tests sit beside its components and choose jsdom with a docblock; the rest run in Node.
    include: ['test/**/*.test.ts', 'src/app/renderer/**/*.test.tsx'],
    testTimeout: 15_000,
  },
});
