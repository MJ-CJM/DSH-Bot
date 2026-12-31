import { defineConfig } from 'vitest/config';
import shared from './vitest.config.js';

// Explicit, opt-in Docker tests. Keep them out of the normal offline checks.
export default defineConfig({
  ...shared,
  test: { ...shared.test, include: ['tests/**/*.docker.mjs'], maxWorkers: 1 },
});
