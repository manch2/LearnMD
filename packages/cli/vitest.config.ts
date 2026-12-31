import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // These tests write projects to disk; shared runners can be several times slower
    testTimeout: 30_000,
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
    },
  },
});
