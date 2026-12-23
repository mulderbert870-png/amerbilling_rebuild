import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globalSetup: './test/global-setup.ts',
    // Files run side by side on one test database. Each file adds only its own accounts, under its own
    // email domain, and reads the seeded data without changing it; migrate.test uses a database of its own.
    fileParallelism: true,
    maxWorkers: 4,
  },
})
