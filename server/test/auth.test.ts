import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { SignJWT } from 'jose'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { hashPassword, passwordProblem } from '../src/auth/passwords.js'
import { readConfig } from '../src/config.js'
import { id, SEED_PASSWORD, seedUsers } from '../scripts/seed-data.js'
import { testConfig, TestClock, TestMailer } from './helpers.js'

const STRONG = 'Tall-Window-Orbit-42'
const STRONG_2 = 'Quiet-River-Lamp-77'
const WEAK = 'short1'
const MINUTE = 60_000

let app: FastifyInstance
let mailer: TestMailer
let clock: TestClock

beforeEach(async () => {
  mailer = new TestMailer()
  clock = new TestClock()
  app = await buildApp(testConfig(), { mailer, now: clock.now })
})
afterEach(() => app.close())

// Accounts made by these tests; seeded accounts are left as they are.
const hashes = new Map<string, Promise<string>>()
afterAll(async () => {
  const cleanup = await buildApp(testConfig(), { mailer: new TestMailer() })
  await cleanup.db.query(`DELETE FROM users WHERE email LIKE '%@auth.test'`)
  await cleanup.close()
})

async function makeUser({ password = STRONG, active = true } = {}) {
  const email = `u${randomBytes(4).toString('hex')}@auth.test`
  if (!hashes.has(password)) hashes.set(password, hashPassword(password))
  const { rows } = await app.db.query<{ id: string }>(
    `INSERT INTO users (email, full_name, role, clinic_ids, password, active)
     VALUES ($1, 'Test Person', 'billing_staff', $2, $3, $4) RETURNING id`,
    [email, [id('clinic', 1)], await hashes.get(password), active],
  )
  return { id: rows[0]!.id, email, password }
}

const post = (url: string, payload: object, token?: string) =>
  app.inject({ method: 'POST', url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} })
const get = (url: string, token?: string) =>
  app.inject({ method: 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {} })

const login = (email: string, password: string) => post('/api/auth/login', { email, password })

async function startSignIn(email: string, password: string): Promise<string> {
  const res = await login(email, password)
  expect(res.statusCode).toBe(200)
  return res.json().challenge_id
}

async function signIn(email: string, password: string) {
  const challenge_id = await startSignIn(email, password)
  const res = await post('/api/auth/login/verify', { challenge_id, code: mailer.codeFor(email) })
  expect(res.statusCode).toBe(200)
  return res.json().session as { access_token: string; refresh_token: string }
}

describe('sign-in with an emailed code', () => {
  it('signs in only after the password and the emailed code', async () => {
    const user = await makeUser()
    const res = await login(user.email.toUpperCase(), user.password)
    expect(res.statusCode).toBe(200)
    const body = res.json()
    expect(body).toMatchObject({ step: 'code', expires_in: 600, resend_after: 60 })
    expect(body.email_hint).toBe(`u***@auth.test`)
    expect(JSON.stringify(body)).not.toMatch(/access_token|refresh_token/)

    expect(mailer.sent).toHaveLength(1)
    expect(mailer.sent[0]!.to).toBe(user.email)
    expect(mailer.sent[0]!.text).not.toContain(user.password)

    const verified = await post('/api/auth/login/verify', { challenge_id: body.challenge_id, code: mailer.codeFor(user.email) })
    expect(verified.statusCode).toBe(200)
    const { session } = verified.json()
    expect(session).toMatchObject({
      token_type: 'bearer',
      expires_in: 3600,
      user: { id: user.id, email: user.email, user_metadata: { role: 'billing_staff', full_name: 'Test Person' } },
    })
    expect(session.refresh_token).toMatch(/^mx2_/)

    const me = await get('/api/auth/me', session.access_token)
    expect(me.statusCode).toBe(200)
    expect(me.json()).toMatchObject({ id: user.id, email: user.email, active: true, clinic_ids: [id('clinic', 1)] })
    expect(me.json()).not.toHaveProperty('password')
  })

  it('accepts the code with spaces, and only once', async () => {
    const user = await makeUser()
    const challenge_id = await startSignIn(user.email, user.password)
    const code = mailer.codeFor(user.email)
    expect((await post('/api/auth/login/verify', { challenge_id, code: `${code.slice(0, 3)} ${code.slice(3)}` })).statusCode).toBe(200)
    expect((await post('/api/auth/login/verify', { challenge_id, code })).json().code).toBe('restart')
  })

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const user = await makeUser()
    const wrong = await login(user.email, 'Wrong-Password-123')
    const unknown = await login('nobody@auth.test', 'Wrong-Password-123')
    expect(wrong.statusCode).toBe(401)
    expect(unknown.statusCode).toBe(401)
    expect(wrong.json()).toEqual(unknown.json())
    expect(mailer.sent).toHaveLength(0)
  })

  it('says when the code email could not be sent', async () => {
    const user = await makeUser()
    mailer.failNext = true
    const res = await login(user.email, user.password)
    expect(res.statusCode).toBe(503)
    expect(res.json()).not.toHaveProperty('challenge_id')
  })

  it('lets every seeded account sign in with the shared test password', async () => {
    for (const u of seedUsers.filter((s) => s.active !== false)) {
      const challenge_id = await startSignIn(u.email, SEED_PASSWORD)
      const res = await post('/api/auth/login/verify', { challenge_id, code: mailer.codeFor(u.email) })
      expect(res.json(), u.email).toHaveProperty('session')
    }
  })
})

describe('wrong codes', () => {
  it('allows 4 wrong codes, then still accepts the right one', async () => {
    const user = await makeUser()
    const challenge_id = await startSignIn(user.email, user.password)
    const code = mailer.codeFor(user.email)
    const wrong = code === '000000' ? '111111' : '000000'
    for (let left = 4; left >= 1; left--) {
      const res = await post('/api/auth/login/verify', { challenge_id, code: wrong })
      expect(res.statusCode).toBe(400)
      expect(res.json().attempts_left).toBe(left)
    }
    expect((await post('/api/auth/login/verify', { challenge_id, code })).statusCode).toBe(200)
  })

  it('locks the account at the 5th wrong code, and the sign-in must start over', async () => {
    const user = await makeUser()
    const challenge_id = await startSignIn(user.email, user.password)
    const code = mailer.codeFor(user.email)
    const wrong = code === '000000' ? '111111' : '000000'
    for (let i = 0; i < 4; i++) await post('/api/auth/login/verify', { challenge_id, code: wrong })
    expect((await post('/api/auth/login/verify', { challenge_id, code: wrong })).statusCode).toBe(429)
    expect((await post('/api/auth/login/verify', { challenge_id, code })).json().code).toBe('restart')
    expect((await login(user.email, user.password)).statusCode).toBe(429)
  })

  it('expires the code after 10 minutes', async () => {
    const user = await makeUser()
    const challenge_id = await startSignIn(user.email, user.password)
    clock.advance(10 * MINUTE + 1)
    const res = await post('/api/auth/login/verify', { challenge_id, code: mailer.codeFor(user.email) })
    expect(res.statusCode).toBe(400)
    expect(res.json().code).toBe('restart')
  })
})

describe('sending the code again', () => {
  it('waits a minute, replaces the code, and stops after 3 emails', async () => {
    const user = await makeUser()
    const challenge_id = await startSignIn(user.email, user.password)
    const first = mailer.codeFor(user.email)

    const early = await post('/api/auth/login/resend', { challenge_id })
    expect(early.statusCode).toBe(429)
    expect(early.json().retry_after).toBeGreaterThan(0)

    clock.advance(61_000)
    expect((await post('/api/auth/login/resend', { challenge_id })).statusCode).toBe(200)
    const second = mailer.codeFor(user.email)
    if (second !== first) {
      expect((await post('/api/auth/login/verify', { challenge_id, code: first })).statusCode).toBe(400)
    }

    clock.advance(61_000)
    expect((await post('/api/auth/login/resend', { challenge_id })).statusCode).toBe(200)
    clock.advance(61_000)
    expect((await post('/api/auth/login/resend', { challenge_id })).statusCode).toBe(429)
    expect(mailer.sent).toHaveLength(3)

    const res = await post('/api/auth/login/verify', { challenge_id, code: mailer.codeFor(user.email) })
    expect(res.statusCode).toBe(200)
  })

  it('limits codes per person across sign-ins', async () => {
    const user = await makeUser()
    for (let i = 0; i < 6; i++) await startSignIn(user.email, user.password)
    const res = await login(user.email, user.password)
    expect(res.statusCode).toBe(429)
    expect(mailer.sent).toHaveLength(6)
    clock.advance(15 * MINUTE)
    expect((await login(user.email, user.password)).statusCode).toBe(200)
  })
})

describe('lockout', () => {
  it('locks an email after 5 wrong passwords, even for the right one, for 15 minutes', async () => {
    const user = await makeUser()
    for (let i = 0; i < 4; i++) expect((await login(user.email, 'Wrong-Password-123')).statusCode).toBe(401)
    const fifth = await login(user.email, 'Wrong-Password-123')
    expect(fifth.statusCode).toBe(429)
    expect(fifth.json().error).toMatch(/15 minutes/)
    expect(fifth.headers['retry-after']).toBe('900')

    expect((await login(user.email, user.password)).statusCode).toBe(429)
    expect(mailer.sent).toHaveLength(0)
    clock.advance(15 * MINUTE)
    expect((await login(user.email, user.password)).statusCode).toBe(200)
  })

  it('locks unknown emails the same way', async () => {
    for (let i = 0; i < 4; i++) await login('ghost@auth.test', 'Wrong-Password-123')
    expect((await login('ghost@auth.test', 'Wrong-Password-123')).statusCode).toBe(429)
  })

  it('forgets old failures after 15 minutes', async () => {
    const user = await makeUser()
    for (let i = 0; i < 4; i++) await login(user.email, 'Wrong-Password-123')
    clock.advance(15 * MINUTE)
    expect((await login(user.email, 'Wrong-Password-123')).statusCode).toBe(401)
  })

  it('clears an email’s failures after a full sign-in', async () => {
    const user = await makeUser()
    for (let i = 0; i < 4; i++) await login(user.email, 'Wrong-Password-123')
    await signIn(user.email, user.password)
    expect((await login(user.email, 'Wrong-Password-123')).statusCode).toBe(401)
  })

  it('blocks an address after 20 failures across different emails', async () => {
    const user = await makeUser()
    for (let i = 0; i < 19; i++) expect((await login(`guess${i}@auth.test`, 'Wrong-Password-123')).statusCode).toBe(401)
    expect((await login('guess19@auth.test', 'Wrong-Password-123')).statusCode).toBe(429)
    expect((await login(user.email, user.password)).statusCode).toBe(429)
  })
})

describe('accounts', () => {
  it('refuses a deactivated account after the right password, without sending a code', async () => {
    const user = await makeUser({ active: false })
    const res = await login(user.email, user.password)
    expect(res.statusCode).toBe(403)
    expect(res.json().error).toMatch(/deactivated/)
    expect(mailer.sent).toHaveLength(0)
  })

  it('ends sessions at once when an account is deactivated', async () => {
    const user = await makeUser()
    const session = await signIn(user.email, user.password)
    await app.db.query('UPDATE users SET active = false WHERE id = $1', [user.id])
    expect((await get('/api/auth/me', session.access_token)).statusCode).toBe(401)
    expect((await post('/api/auth/refresh', { refresh_token: session.refresh_token })).statusCode).toBe(401)
    expect((await get('/api/auth/session', session.access_token)).json()).toEqual({ session: null })
  })

  it('applies a role change at once', async () => {
    const user = await makeUser()
    const session = await signIn(user.email, user.password)
    await app.db.query(`UPDATE users SET role = 'view_only_billing' WHERE id = $1`, [user.id])
    const res = await get('/api/auth/session', session.access_token)
    expect(res.json().session.user.user_metadata.role).toBe('view_only_billing')
  })
})

describe('passwords that do not meet the rules', () => {
  it('asks for a new password after the code, then signs in', async () => {
    const user = await makeUser({ password: WEAK })
    const challenge_id = await startSignIn(user.email, user.password)

    // Not before the code is entered.
    const early = await post('/api/auth/login/change-password', { challenge_id, new_password: STRONG })
    expect(early.json().code).toBe('restart')

    const verified = await post('/api/auth/login/verify', { challenge_id, code: mailer.codeFor(user.email) })
    expect(verified.json()).toMatchObject({ step: 'change_password', challenge_id, reason: expect.stringMatching(/12/) })
    expect(verified.json()).not.toHaveProperty('session')

    const tooWeak = await post('/api/auth/login/change-password', { challenge_id, new_password: 'Password2026!' })
    expect(tooWeak.statusCode).toBe(400)
    expect(tooWeak.json().error).toMatch(/common/)

    const done = await post('/api/auth/login/change-password', { challenge_id, new_password: STRONG })
    expect(done.statusCode).toBe(200)
    expect(done.json().session.access_token).toBeTruthy()

    expect((await login(user.email, WEAK)).statusCode).toBe(401)
    await signIn(user.email, STRONG)
  })
})

describe('sessions', () => {
  it('refreshes, and the old refresh token stops working', async () => {
    const user = await makeUser()
    const session = await signIn(user.email, user.password)
    const res = await post('/api/auth/refresh', { refresh_token: session.refresh_token })
    expect(res.statusCode).toBe(200)
    const next = res.json().session
    expect(next.refresh_token).not.toBe(session.refresh_token)
    expect((await get('/api/auth/me', next.access_token)).statusCode).toBe(200)
    expect((await post('/api/auth/refresh', { refresh_token: session.refresh_token })).statusCode).toBe(401)
  })

  it('refuses the current app’s refresh tokens, which skip the emailed code', async () => {
    const user = await makeUser()
    const oldToken = randomBytes(48).toString('hex')
    await app.db.query(
      `INSERT INTO server_refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
      [user.id, createHash('sha256').update(oldToken).digest('hex')],
    )
    expect((await post('/api/auth/refresh', { refresh_token: oldToken })).statusCode).toBe(401)
  })

  it('refuses access tokens that are forged, expired or for another session', async () => {
    const user = await makeUser()
    const session = await signIn(user.email, user.password)
    const forged = await new SignJWT({ sid: randomUUID(), typ: 'access' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuer('matrix')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('test-secret-0123456789-0123456789-0123456789'))
    expect((await get('/api/auth/me', forged)).statusCode).toBe(401)

    const otherKey = await new SignJWT({ sid: randomUUID(), typ: 'access' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user.id)
      .setIssuer('matrix')
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode('some-other-secret-0123456789-0123456789'))
    expect((await get('/api/auth/me', otherKey)).statusCode).toBe(401)
    expect((await get('/api/auth/me', 'not-a-token')).statusCode).toBe(401)
    expect((await get('/api/auth/me')).statusCode).toBe(401)

    clock.advance(61 * MINUTE)
    expect((await get('/api/auth/me', session.access_token)).statusCode).toBe(401)
  })

  it('reports the session, or none', async () => {
    const user = await makeUser()
    const session = await signIn(user.email, user.password)
    expect((await get('/api/auth/session')).json()).toEqual({ session: null })
    const res = (await get('/api/auth/session', session.access_token)).json()
    expect(res.session).toMatchObject({ access_token: session.access_token, user: { id: user.id } })
    expect(res.session.expires_at).toBeGreaterThan(clock.now() / 1000)
  })

  it('signs out', async () => {
    const user = await makeUser()
    const session = await signIn(user.email, user.password)
    const res = await post('/api/auth/logout', { refresh_token: session.refresh_token }, session.access_token)
    expect(res.statusCode).toBe(204)
    expect((await get('/api/auth/me', session.access_token)).statusCode).toBe(401)
    expect((await post('/api/auth/refresh', { refresh_token: session.refresh_token })).statusCode).toBe(401)
  })
})

describe('changing a password while signed in', () => {
  it('signs out every other session, the current app’s too, and keeps this one', async () => {
    const user = await makeUser()
    const mine = await signIn(user.email, user.password)
    const other = await signIn(user.email, user.password)
    const { rows } = await app.db.query<{ id: string }>(
      `INSERT INTO server_refresh_tokens (user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '1 day') RETURNING id`,
      [user.id, randomBytes(32).toString('hex')],
    )

    const wrong = await post('/api/auth/password', { current_password: 'Wrong-Password-123', new_password: STRONG_2 }, mine.access_token)
    expect(wrong.statusCode).toBe(401)
    const weak = await post('/api/auth/password', { current_password: STRONG, new_password: 'short' }, mine.access_token)
    expect(weak.statusCode).toBe(400)
    const same = await post('/api/auth/password', { current_password: STRONG, new_password: STRONG }, mine.access_token)
    expect(same.json().error).toMatch(/different/)

    const ok = await post('/api/auth/password', { current_password: STRONG, new_password: STRONG_2 }, mine.access_token)
    expect(ok.statusCode).toBe(204)
    expect((await get('/api/auth/me', mine.access_token)).statusCode).toBe(200)
    expect((await get('/api/auth/me', other.access_token)).statusCode).toBe(401)
    expect((await post('/api/auth/refresh', { refresh_token: other.refresh_token })).statusCode).toBe(401)
    const oldApp = await app.db.query('SELECT revoked_at FROM server_refresh_tokens WHERE id = $1', [rows[0]!.id])
    expect(oldApp.rows[0].revoked_at).not.toBeNull()

    expect((await login(user.email, STRONG)).statusCode).toBe(401)
    await signIn(user.email, STRONG_2)
  })

  it('locks after 5 wrong current passwords', async () => {
    const user = await makeUser()
    const session = await signIn(user.email, user.password)
    const attempt = () =>
      post('/api/auth/password', { current_password: 'Wrong-Password-123', new_password: STRONG_2 }, session.access_token)
    for (let i = 0; i < 4; i++) expect((await attempt()).statusCode).toBe(401)
    expect((await attempt()).statusCode).toBe(429)
  })
})

describe('confirming a password before a sensitive action', () => {
  it('checks the password without a new sign-in or email', async () => {
    const user = await makeUser()
    const session = await signIn(user.email, user.password)
    const sentBefore = mailer.sent.length
    expect((await post('/api/auth/verify-password', { password: user.password }, session.access_token)).statusCode).toBe(204)
    expect((await post('/api/auth/verify-password', { password: 'nope' }, session.access_token)).statusCode).toBe(401)
    expect((await post('/api/auth/verify-password', { password: user.password })).statusCode).toBe(401)
    expect(mailer.sent.length).toBe(sentBefore)
  })
})

describe('provider visits', () => {
  it('records a visit when a provider signs in', async () => {
    const count = async () =>
      (await app.db.query<{ n: number }>('SELECT count(*)::int AS n FROM provider_logins WHERE provider_id = $1', [id('provider', 1)]))
        .rows[0]!.n
    const before = await count()
    const session = await signIn('provider@matrix.test', SEED_PASSWORD)
    expect((await post('/api/auth/record-provider-login', {}, session.access_token)).json()).toEqual({ ok: true })
    expect(await count()).toBe(before + 1)
  })
})

describe('password rules', () => {
  it.each([
    ['short1', /12/],
    ['aaaaaaaaaaaaaaaa', /different characters/],
    ['1234567890123', /letters/],
    ['Password2026!', /common/],
    ['Summer-2025!!', /common/],
    ['Qwertyuiop123', /common/],
    ['jenna.smith-2026', /name or email/],
  ])('refuses %s', (password, reason) => {
    expect(passwordProblem(password, { email: 'jenna.smith@clinic.test', fullName: 'Jenna Smith' })).toMatch(reason)
  })

  it.each([STRONG, 'correct horse battery staple', SEED_PASSWORD])('accepts %s', (password) => {
    expect(passwordProblem(password, { email: 'jenna.smith@clinic.test', fullName: 'Jenna Smith' })).toBeNull()
  })

  it('refuses passwords bcrypt would cut short', () => {
    expect(passwordProblem('Ab1-'.repeat(19))).toMatch(/72/)
  })
})

describe('settings', () => {
  const base = { DATABASE_URL: 'postgresql://x', JWT_SECRET: 'x'.repeat(32) }

  it('refuses printed emails in production', () => {
    expect(() => readConfig({ ...base, NODE_ENV: 'production' })).toThrow(/EMAIL_MODE/)
  })

  it('names the missing email settings for SMTP', () => {
    expect(() => readConfig({ ...base, EMAIL_MODE: 'smtp', SMTP_HOST: 'smtp.test' })).toThrow(/SMTP_USER/)
  })

  it('needs a long sign-in secret', () => {
    expect(() => readConfig({ ...base, JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/)
  })
})
