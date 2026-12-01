import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['core/src/**/*.test.ts', 'server/src/**/*.test.ts'],
    environment: 'node',
    // Real scrypt checks allocate 128 MiB each. Bound simultaneous test files on development Macs.
    maxWorkers: 2,
  },
})
