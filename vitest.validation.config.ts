import { defineConfig } from 'vitest/config';

// Simulation suite (npm run validate). Kept out of `npm test` because it runs
// thousands of simulated analyses; it also writes docs/validation-frontend.md.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/validation/**/*.validation.ts'],
    testTimeout: 120_000,
  },
});
