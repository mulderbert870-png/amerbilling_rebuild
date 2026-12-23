import type { Config } from '../src/config.js'
import { loadEnvFile } from '../src/config.js'
import type { Email, Mailer } from '../src/email/mailer.js'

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
  JWT_SECRET: 'test-secret-0123456789-0123456789-0123456789',
  TRUST_PROXY: false,
  EMAIL_MODE: 'console',
  SMTP_PORT: 465,
  SMTP_SECURE: true,
  APP_ORIGIN: 'http://app.test',
  ...overrides,
})

/** Keeps emails instead of sending them, so tests can read sign-in codes. */
export class TestMailer implements Mailer {
  readonly sent: Email[] = []
  failNext = false

  async send(email: Email) {
    if (this.failNext) {
      this.failNext = false
      throw new Error('SMTP down')
    }
    this.sent.push(email)
  }

  /** The secret in the latest invite link sent to `to`. */
  inviteFor(to: string): string {
    const email = this.sent.findLast((e) => e.to === to)
    const token = email?.text.match(/\/accept-invite#token=([A-Za-z0-9_-]+)/)?.[1]
    if (!token) throw new Error(`No invite link was sent to ${to}`)
    return token
  }

  /** The code in the latest email to `to`. */
  codeFor(to: string): string {
    const email = this.sent.findLast((e) => e.to === to)
    const code = email?.text.match(/code is (\d{6})/)?.[1]
    if (!code) throw new Error(`No sign-in code was sent to ${to}`)
    return code
  }
}

/** A clock the tests move forward by hand. */
export class TestClock {
  constructor(public time = Date.now()) {}
  readonly now = () => this.time
  advance(ms: number) {
    this.time += ms
  }
}
