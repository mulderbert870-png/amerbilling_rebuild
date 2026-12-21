import type { Config } from '../src/config.js'
import { loadEnvFile } from '../src/config.js'

/** A fixed date keeps the seeded months the same on every run. */
export const TEST_TODAY = new Date(2026, 5, 15)

export function testDatabaseUrl(): string {
  loadEnvFile()
  const url = process.env.TEST_DATABASE_URL
  if (!url) throw new Error('TEST_DATABASE_URL is not set. Run "npm run db:start" first.')
  return url
}

export const testConfig = (overrides: Partial<Config> = {}): Config => ({
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: 0,
  LOG_LEVEL: 'silent',
  DATABASE_URL: testDatabaseUrl(),
  ...overrides,
})
