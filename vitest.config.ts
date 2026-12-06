import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [
      'core/src/**/*.test.ts',
      'server/src/**/*.test.ts',
      'scripts/**/*.test.ts',
      'mcp/src/**/*.test.ts',
    ],
    environment: 'node',
    // Password suites use the real 128 MiB scrypt profile. Run files serially to avoid contention.
    maxWorkers: 1,
  },
})
