import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { INVITE_TTL_MS } from '../src/auth/invites.js'
import { hashPassword } from '../src/auth/passwords.js'
import { mondayOf } from '../src/routes/accounts.js'
import { id } from '../scripts/seed-data.js'
import { testConfig, TestClock, TestMailer } from './helpers.js'

const STRONG = 'Tall-Window-Orbit-42'
const STRONG_2 = 'Quiet-River-Lamp-77'
const STRONG_3 = 'Brave-Copper-Kite-19'
const HOUR = 60 * 60_000

let app: FastifyInstance
let mailer: TestMailer
let clock: TestClock

beforeEach(async () => {
  mailer = new TestMailer()
  clock = new TestClock()
  app = await buildApp(testConfig(), { mailer, now: clock.now })
})
afterEach(() => app.close())

// Everything these tests make uses this domain and is removed at the end.
afterAll(async () => {
  const cleanup = await buildApp(testConfig(), { mailer: new TestMailer() })
  await cleanup.db.query(`DELETE FROM invite_tokens WHERE email LIKE '%@accounts.test'`)
  await cleanup.db.query(`DELETE FROM users WHERE email LIKE '%@accounts.test'`)
  await cleanup.db.query(`DELETE FROM providers WHERE email LIKE '%@accounts.test'`)
  await cleanup.close()
})

const newEmail = (prefix = 'u') => `${prefix}${randomBytes(4).toString('hex')}@accounts.test`
let strongHash: Promise<string> | undefined

async function makeUser(role = 'billing_staff', { password = STRONG as string | null, active = true } = {}) {
  const email = newEmail()
  strongHash ??= hashPassword(STRONG)
  const hash = password === null ? null : password === STRONG ? await strongHash : await hashPassword(password)
  const { rows } = await app.db.query<{ id: string }>(
    `INSERT INTO users (email, full_name, role, clinic_ids, password, active)
     VALUES ($1, 'Test Person', $2, $3, $4, $5) RETURNING id`,
    [email, role, [id('clinic', 1)], hash, active],
  )
  return { id: rows[0]!.id, email, password: password ?? '' }
}

const post = (url: string, payload: object, token?: string) =>
  app.inject({ method: 'POST', url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} })
const get = (url: string, token?: string) =>
  app.inject({ method: 'GET', url, headers: token ? { authorization: `Bearer ${token}` } : {} })

async function signIn(email: string, password: string) {
  const start = await post('/api/auth/login', { email, password })
  expect(start.statusCode).toBe(200)
  const res = await post('/api/auth/login/verify', { challenge_id: start.json().challenge_id, code: mailer.codeFor(email) })
  expect(res.statusCode).toBe(200)
  return res.json().session as { access_token: string; refresh_token: string }
}

async function superAdmin() {
  const user = await makeUser('super_admin')
  return { ...user, token: (await signIn(user.email, user.password)).access_token }
}

const create = (token: string, body: object) => post('/api/auth/admin-create-user', body, token)

describe('who can manage accounts', () => {
  it('has no public sign-up and no open invite routes', async () => {
    const signup = await post('/api/auth/signup', { email: newEmail(), password: STRONG, role: 'provider' })
    expect(signup.statusCode).toBe(404)
    const sendInvite = await post('/api/send-invite-email', { email: newEmail(), tempPassword: STRONG, appOrigin: 'http://x' })
    expect(sendInvite.statusCode).toBe(404)
    expect((await get('/api/get-invite-credentials?token=00000000-0000-0000-0000-000000000000')).statusCode).toBe(404)
    expect(mailer.sent).toHaveLength(0)
  })

  it('refuses every account route without a sign-in', async () => {
    const routes = [
      '/api/auth/admin-create-user',
      '/api/auth/admin-send-invite',
      '/api/auth/admin-update-password',
      '/api/auth/admin-set-active',
      '/api/super-admin/delete-user',
    ]
    for (const url of routes) {
      const res = await post(url, { email: newEmail(), role: 'admin', userId: id('user', 4), password: 'x', newPassword: STRONG })
      expect(res.statusCode, url).toBe(401)
    }
  })

  it('refuses every account route for anyone but a super admin', async () => {
    const target = await makeUser()
    for (const role of ['admin', 'view_only_admin', 'billing_staff', 'provider', 'office_staff']) {
      const user = await makeUser(role)
      const { access_token } = await signIn(user.email, user.password)
      const calls = [
        create(access_token, { email: newEmail(), role: 'admin' }),
        post('/api/auth/admin-send-invite', { userId: target.id }, access_token),
        post('/api/auth/admin-update-password', { userId: target.id, newPassword: STRONG_2 }, access_token),
        post('/api/auth/admin-set-active', { userId: target.id, active: false, password: user.password }, access_token),
        post('/api/super-admin/delete-user', { userId: target.id, password: user.password }, access_token),
      ]
      for (const res of await Promise.all(calls)) expect(res.statusCode, role).toBe(403)
    }
    const { rows } = await app.db.query('SELECT active, password FROM users WHERE id = $1', [target.id])
    expect(rows[0].active).toBe(true)
    expect(rows[0].password).toBeTruthy()
  })

  it('stops a super admin whose role was just taken away', async () => {
    const admin = await superAdmin()
    await app.db.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [admin.id])
    expect((await create(admin.token, { email: newEmail(), role: 'admin' })).statusCode).toBe(403)
  })
})

describe('creating an account', () => {
  it('creates the account without a password and emails a one-time link', async () => {
    const admin = await superAdmin()
    const email = newEmail('New.')
    const res = await create(admin.token, { email: `  ${email.toUpperCase()} `, full_name: 'Nora New', role: 'billing_staff' })
    expect(res.statusCode).toBe(201)
    expect(res.json()).toMatchObject({ invite_sent: true, user: { email: email.toLowerCase() } })
    expect(res.json().user.user_metadata).toMatchObject({ role: 'billing_staff', full_name: 'Nora New', clinic_ids: [] })

    const { rows } = await app.db.query('SELECT password, active, highlight_color FROM users WHERE email = $1', [
      email.toLowerCase(),
    ])
    expect(rows[0]).toEqual({ password: null, active: true, highlight_color: '#eab308' })

    const sent = mailer.sent.at(-1)!
    expect(sent.to).toBe(email.toLowerCase())
    expect(sent.subject).toBe('Your Matrix account')
    const secret = mailer.inviteFor(email.toLowerCase())
    expect(sent.text).toContain(`http://app.test/accept-invite#token=${secret}`)

    // The link's secret is not stored, only its hash.
    const stored = await app.db.query('SELECT temp_password FROM invite_tokens WHERE email = $1', [email.toLowerCase()])
    expect(stored.rows).toHaveLength(1)
    expect(stored.rows[0].temp_password).toMatch(/^mx2_invite:[0-9a-f]{64}$/)
    expect(stored.rows[0].temp_password).not.toContain(secret)

    // No password yet, so no sign-in.
    expect((await post('/api/auth/login', { email, password: '' })).statusCode).toBe(400)
    expect((await post('/api/auth/login', { email, password: 'anything-at-all' })).statusCode).toBe(401)
  })

  it('sets up a provider and their pay in the same step', async () => {
    const admin = await superAdmin()
    const email = newEmail('p')
    const res = await create(admin.token, {
      email,
      full_name: 'Paula Pro Vider',
      role: 'provider',
      hourly_pay: 31.5,
      provider: { level: 2, provider_cut_percent: 0.65, invoice_rate: 0.05, npi: '1234567890', show_visit_type_column: true },
    })
    expect(res.statusCode).toBe(201)
    const userId = res.json().user.id
    const provider = await app.db.query(
      `SELECT first_name, last_name, level, provider_cut_percent::float AS cut, invoice_rate::float AS rate, npi,
              show_visit_type_column, active
       FROM providers WHERE email = $1`,
      [email],
    )
    expect(provider.rows).toEqual([
      { first_name: 'Paula', last_name: 'Pro Vider', level: 2, cut: 0.65, rate: 0.05, npi: '1234567890', show_visit_type_column: true, active: true },
    ])
    const card = await app.db.query(
      `SELECT hours::float, hourly_pay::float, to_char(week_start_date, 'YYYY-MM-DD') AS week FROM timecards WHERE user_id = $1`,
      [userId],
    )
    expect(card.rows).toEqual([{ hours: 0, hourly_pay: 31.5, week: mondayOf(new Date(clock.time)) }])
    const user = await app.db.query('SELECT hourly_pay::float FROM users WHERE id = $1', [userId])
    expect(user.rows[0].hourly_pay).toBe(31.5)
  })

  it('uses the default provider settings when none are given', async () => {
    const admin = await superAdmin()
    const email = newEmail('p')
    expect((await create(admin.token, { email, role: 'provider' })).statusCode).toBe(201)
    const { rows } = await app.db.query(
      'SELECT level, provider_cut_percent::float AS cut, invoice_rate FROM providers WHERE email = $1',
      [email],
    )
    expect(rows).toEqual([{ level: 1, cut: 0.7, invoice_rate: null }])
  })

  it('refuses a taken email, a super admin role and bad details', async () => {
    const admin = await superAdmin()
    const existing = await makeUser()
    const dup = await create(admin.token, { email: existing.email.toUpperCase(), role: 'admin' })
    expect(dup.statusCode).toBe(409)
    expect((await create(admin.token, { email: newEmail(), role: 'super_admin' })).json().error).toBe('Choose a role.')
    expect((await create(admin.token, { email: 'not-an-email', role: 'admin' })).json().error).toBe(
      'Enter a valid email address.',
    )
    expect((await create(admin.token, { email: newEmail(), role: 'admin', hourly_pay: -1 })).statusCode).toBe(400)
    const badProvider = await create(admin.token, { email: newEmail(), role: 'provider', provider: { level: 3 } })
    expect(badProvider.statusCode).toBe(400)
    expect(mailer.sent.filter((e) => e.subject === 'Your Matrix account')).toHaveLength(0)
  })

  it('keeps the account when the email fails, and a new link can be sent', async () => {
    const admin = await superAdmin()
    const email = newEmail()
    mailer.failNext = true
    const res = await create(admin.token, { email, role: 'office_staff' })
    expect(res.statusCode).toBe(201)
    expect(res.json().invite_sent).toBe(false)

    const again = await post('/api/auth/admin-send-invite', { userId: res.json().user.id }, admin.token)
    expect(again.statusCode).toBe(200)
    expect(mailer.inviteFor(email)).toBeTruthy()
  })

  it('saves nothing when a later part of the account cannot be saved', async () => {
    const admin = await superAdmin()
    const email = newEmail('p')
    // The database refuses this NPI when the provider details are saved, after the account row was added.
    const res = await create(admin.token, { email, role: 'provider', provider: { npi: 'bad\u0000npi' } })
    expect(res.statusCode).toBe(500)
    expect(res.json()).not.toHaveProperty('user')
    for (const table of ['users', 'providers', 'invite_tokens']) {
      const { rowCount } = await app.db.query(`SELECT 1 FROM ${table} WHERE email = $1`, [email])
      expect(rowCount, table).toBe(0)
    }
    expect(mailer.sent.filter((e) => e.to === email)).toHaveLength(0)
  })
})

describe('choosing a password from the link', () => {
  async function invited(role = 'billing_staff') {
    const admin = await superAdmin()
    const email = newEmail()
    const res = await create(admin.token, { email, full_name: 'Ivy Invited', role })
    expect(res.statusCode).toBe(201)
    return { admin, email, userId: res.json().user.id as string, token: mailer.inviteFor(email) }
  }

  it('shows who the link is for without using it up', async () => {
    const { email, token } = await invited()
    for (let i = 0; i < 2; i++) {
      const res = await post('/api/auth/invite/check', { token })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual({ email, full_name: 'Ivy Invited', has_password: false })
    }
  })

  it('sets the password, signs the person in, and works only once', async () => {
    const { email, token } = await invited()
    const res = await post('/api/auth/invite/accept', { token, new_password: STRONG_2 })
    expect(res.statusCode).toBe(200)
    const session = res.json().session
    expect(session.user).toMatchObject({ email, user_metadata: { role: 'billing_staff' } })
    expect((await get('/api/auth/me', session.access_token)).json().email).toBe(email)

    const second = await post('/api/auth/invite/accept', { token, new_password: STRONG_3 })
    expect(second.statusCode).toBe(400)
    expect(second.json().code).toBe('invalid_link')
    expect((await post('/api/auth/invite/check', { token })).statusCode).toBe(404)

    // From now on they sign in like everyone else: password, then the emailed code.
    expect((await signIn(email, STRONG_2)).access_token).toBeTruthy()
  })

  it('lets only one of two people using the same link at once through', async () => {
    const { token } = await invited()
    const results = await Promise.all([
      post('/api/auth/invite/accept', { token, new_password: STRONG_2 }),
      post('/api/auth/invite/accept', { token, new_password: STRONG_3 }),
    ])
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 400])
  })

  it('holds the password to the rules and keeps the link usable after a refusal', async () => {
    const { email, token } = await invited()
    const weak = await post('/api/auth/invite/accept', { token, new_password: 'short1' })
    expect(weak.statusCode).toBe(400)
    expect(weak.json().error).toMatch(/at least 12/)
    const named = await post('/api/auth/invite/accept', { token, new_password: `${email.split('@')[0]}-Lamp-77` })
    expect(named.statusCode).toBe(400)
    expect((await post('/api/auth/invite/accept', { token, new_password: STRONG_2 })).statusCode).toBe(200)
  })

  it('expires the link after three days', async () => {
    const { token } = await invited()
    clock.advance(INVITE_TTL_MS - HOUR)
    expect((await post('/api/auth/invite/check', { token })).statusCode).toBe(200)
    clock.advance(2 * HOUR)
    expect((await post('/api/auth/invite/check', { token })).statusCode).toBe(404)
    expect((await post('/api/auth/invite/accept', { token, new_password: STRONG_2 })).statusCode).toBe(400)
  })

  it('refuses made-up links and the current app’s invite rows', async () => {
    const email = newEmail()
    const { rows } = await app.db.query<{ token: string }>(
      `INSERT INTO invite_tokens (email, temp_password) VALUES ($1, 'Plain-Temp-Pass-1') RETURNING token::text`,
      [email],
    )
    await app.db.query(`INSERT INTO users (email, role, password) VALUES ($1, 'billing_staff', NULL)`, [email])
    for (const token of [rows[0]!.token, 'Plain-Temp-Pass-1', 'x'.repeat(43), '', 'a'.repeat(200)]) {
      expect((await post('/api/auth/invite/check', { token })).statusCode, token).toBe(404)
      expect((await post('/api/auth/invite/accept', { token, new_password: STRONG_2 })).statusCode, token).toBe(400)
    }
    // The current app's row is left alone.
    expect((await app.db.query('SELECT 1 FROM invite_tokens WHERE email = $1', [email])).rowCount).toBe(1)
  })

  it('makes earlier links stop working when a new one is sent', async () => {
    const { admin, email, userId, token: first } = await invited()
    clock.advance(61_000)
    expect((await post('/api/auth/admin-send-invite', { userId }, admin.token)).statusCode).toBe(200)
    const second = mailer.inviteFor(email)
    expect(second).not.toBe(first)
    expect((await post('/api/auth/invite/check', { token: first })).statusCode).toBe(404)
    expect((await post('/api/auth/invite/accept', { token: second, new_password: STRONG_2 })).statusCode).toBe(200)
  })

  it('does not let a super admin flood someone with links', async () => {
    const { admin, userId } = await invited()
    const res = await post('/api/auth/admin-send-invite', { userId }, admin.token)
    expect(res.statusCode).toBe(429)
    clock.advance(61_000)
    expect((await post('/api/auth/admin-send-invite', { userId }, admin.token)).statusCode).toBe(200)
  })

  it('works as a password reset and signs out the old sessions', async () => {
    const admin = await superAdmin()
    const user = await makeUser()
    const old = await signIn(user.email, user.password)
    expect((await post('/api/auth/admin-send-invite', { userId: user.id }, admin.token)).statusCode).toBe(200)
    expect(mailer.sent.at(-1)!.subject).toBe('Choose a new Matrix password')
    const token = mailer.inviteFor(user.email)
    expect((await post('/api/auth/invite/check', { token })).json().has_password).toBe(true)

    const same = await post('/api/auth/invite/accept', { token, new_password: user.password })
    expect(same.json().error).toMatch(/different/)
    expect((await post('/api/auth/invite/accept', { token, new_password: STRONG_2 })).statusCode).toBe(200)
    expect((await get('/api/auth/me', old.access_token)).statusCode).toBe(401)
    expect((await post('/api/auth/refresh', { refresh_token: old.refresh_token })).statusCode).toBe(401)
    expect((await post('/api/auth/login', { email: user.email, password: user.password })).statusCode).toBe(401)
  })

  it('refuses links for archived accounts', async () => {
    const { admin, userId, token } = await invited()
    const archive = await post('/api/auth/admin-set-active', { userId, active: false, password: STRONG }, admin.token)
    expect(archive.statusCode).toBe(200)
    expect((await post('/api/auth/invite/check', { token })).statusCode).toBe(404)
    clock.advance(61_000)
    const send = await post('/api/auth/admin-send-invite', { userId }, admin.token)
    expect(send.statusCode).toBe(400)
    // Restoring does not bring the old link back.
    await post('/api/auth/admin-set-active', { userId, active: true, password: STRONG }, admin.token)
    expect((await post('/api/auth/invite/check', { token })).statusCode).toBe(404)
  })
})

describe('setting a password for someone', () => {
  it('holds it to the rules, then signs that person out everywhere', async () => {
    const admin = await superAdmin()
    const user = await makeUser()
    const old = await signIn(user.email, user.password)
    const weak = await post('/api/auth/admin-update-password', { userId: user.id, newPassword: 'abc123' }, admin.token)
    expect(weak.statusCode).toBe(400)
    const res = await post('/api/auth/admin-update-password', { userId: user.id, newPassword: STRONG_2 }, admin.token)
    expect(res.statusCode).toBe(200)
    expect((await get('/api/auth/me', old.access_token)).statusCode).toBe(401)
    expect((await signIn(user.email, STRONG_2)).access_token).toBeTruthy()
  })

  it("cannot change another super admin's password, but can change its own and stay signed in", async () => {
    const admin = await superAdmin()
    const other = await makeUser('super_admin')
    const refused = await post('/api/auth/admin-update-password', { userId: other.id, newPassword: STRONG_2 }, admin.token)
    expect(refused.statusCode).toBe(403)
    const own = await post('/api/auth/admin-update-password', { userId: admin.id, newPassword: STRONG_2 }, admin.token)
    expect(own.statusCode).toBe(200)
    expect((await get('/api/auth/me', admin.token)).statusCode).toBe(200)
  })

  it('answers 404 for someone who does not exist', async () => {
    const admin = await superAdmin()
    const res = await post(
      '/api/auth/admin-update-password',
      { userId: '00000000-0000-4000-8000-000000000000', newPassword: STRONG_2 },
      admin.token,
    )
    expect(res.statusCode).toBe(404)
  })
})

describe('archiving and deleting', () => {
  it("checks the super admin's own password on the server", async () => {
    const admin = await superAdmin()
    const user = await makeUser()
    const wrong = await post('/api/auth/admin-set-active', { userId: user.id, active: false, password: 'wrong-password' }, admin.token)
    expect(wrong.statusCode).toBe(401)
    const del = await post('/api/super-admin/delete-user', { userId: user.id, password: 'wrong-password' }, admin.token)
    expect(del.statusCode).toBe(401)
    const { rows } = await app.db.query('SELECT active FROM users WHERE id = $1', [user.id])
    expect(rows[0].active).toBe(true)
  })

  it('locks the super admin out after too many wrong passwords', async () => {
    const admin = await superAdmin()
    const user = await makeUser()
    const statuses: number[] = []
    for (let i = 0; i < 5; i++) {
      const res = await post('/api/super-admin/delete-user', { userId: user.id, password: `wrong-${i}` }, admin.token)
      statuses.push(res.statusCode)
    }
    expect(statuses).toEqual([401, 401, 401, 401, 429])
    const right = await post('/api/super-admin/delete-user', { userId: user.id, password: STRONG }, admin.token)
    expect(right.statusCode).toBe(429)
  })

  it('archives at once, ends their sessions, and restores', async () => {
    const admin = await superAdmin()
    const providerEmail = newEmail('p')
    const created = await create(admin.token, { email: providerEmail, role: 'provider' })
    const userId = created.json().user.id
    await post('/api/auth/invite/accept', { token: mailer.inviteFor(providerEmail), new_password: STRONG_2 })
    const session = await signIn(providerEmail, STRONG_2)

    const off = await post('/api/auth/admin-set-active', { userId, active: false, password: STRONG }, admin.token)
    expect(off.statusCode).toBe(200)
    expect((await get('/api/auth/me', session.access_token)).statusCode).toBe(401)
    const revoked = await app.db.query('SELECT count(*)::int AS n FROM server_refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL', [userId])
    expect(revoked.rows[0].n).toBe(0)
    const provider = await app.db.query('SELECT active FROM providers WHERE email = $1', [providerEmail])
    expect(provider.rows[0].active).toBe(false)

    const on = await post('/api/auth/admin-set-active', { userId, active: true, password: STRONG }, admin.token)
    expect(on.statusCode).toBe(200)
    const back = await app.db.query('SELECT u.active AS u, p.active AS p FROM users u, providers p WHERE u.id = $1 AND p.email = u.email', [userId])
    expect(back.rows[0]).toEqual({ u: true, p: true })
  })

  it('deletes a user, keeps their provider row as inactive, and clears what pointed at them', async () => {
    const admin = await superAdmin()
    const email = newEmail('p')
    const userId = (await create(admin.token, { email, role: 'provider' })).json().user.id
    await post('/api/auth/invite/accept', { token: mailer.inviteFor(email), new_password: STRONG_2 })
    await app.db.query(
      `INSERT INTO column_locks (clinic_id, column_name, locked_by) VALUES ($1, $2, $3)`,
      [id('clinic', 1), `accounts-test-${randomBytes(3).toString('hex')}`, userId],
    )

    const res = await post('/api/super-admin/delete-user', { userId, password: STRONG }, admin.token)
    expect(res.statusCode).toBe(200)
    expect((await app.db.query('SELECT 1 FROM users WHERE id = $1', [userId])).rowCount).toBe(0)
    expect((await app.db.query('SELECT 1 FROM server_refresh_tokens WHERE user_id = $1', [userId])).rowCount).toBe(0)
    expect((await app.db.query('SELECT 1 FROM column_locks WHERE locked_by = $1', [userId])).rowCount).toBe(0)
    const provider = await app.db.query('SELECT active FROM providers WHERE email = $1', [email])
    expect(provider.rows).toEqual([{ active: false }])
    await app.db.query(`DELETE FROM column_locks WHERE column_name LIKE 'accounts-test-%'`)
  })

  it('cannot archive or delete its own account', async () => {
    const admin = await superAdmin()
    const off = await post('/api/auth/admin-set-active', { userId: admin.id, active: false, password: STRONG }, admin.token)
    expect(off.statusCode).toBe(400)
    const del = await post('/api/super-admin/delete-user', { userId: admin.id, password: STRONG }, admin.token)
    expect(del.statusCode).toBe(400)
  })
})

describe('mondayOf', () => {
  it('gives the Monday of the week', () => {
    expect(mondayOf(new Date('2026-12-23T12:00:00Z'))).toBe('2026-12-21')
    expect(mondayOf(new Date('2026-12-21T00:00:00Z'))).toBe('2026-12-21')
    expect(mondayOf(new Date('2026-12-27T23:59:00Z'))).toBe('2026-12-21')
    expect(mondayOf(new Date('2027-01-01T08:00:00Z'))).toBe('2026-12-28')
  })
})
