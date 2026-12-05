import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // Core's conformance suites import vitest from ../core; they must share this runner.
    dedupe: ['vitest'],
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
})
