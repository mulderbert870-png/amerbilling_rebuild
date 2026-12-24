import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { can, clinicsOfRecord, PERMISSIONS, ROLES, type Area, type Role } from '../src/auth/access.js'
import { hashPassword } from '../src/auth/passwords.js'
import { splitName } from '../src/routes/users.js'
import { id } from '../scripts/seed-data.js'
import { testConfig, TestClock, TestMailer } from './helpers.js'

const STRONG = 'Tall-Window-Orbit-42'
const C1 = id('clinic', 1)
const C2 = id('clinic', 2)
const C3 = id('clinic', 3)
// A month the seed data never uses, so the sheets made here are easy to find and remove.
const SHEET_DAY = Date.UTC(2031, 2, 10)

let app: FastifyInstance
let mailer: TestMailer

beforeEach(async () => {
  mailer = new TestMailer()
  app = await buildApp(testConfig(), { mailer, now: new TestClock(SHEET_DAY).now })
})
afterEach(() => app.close())

// Everything these tests make uses this domain and is removed at the end.
afterAll(async () => {
  const cleanup = await buildApp(testConfig(), { mailer: new TestMailer() })
  await cleanup.db.query(
    `DELETE FROM provider_sheets WHERE provider_id IN (SELECT id FROM providers WHERE email LIKE '%@access.test')`,
  )
  await cleanup.db.query(`DELETE FROM users WHERE email LIKE '%@access.test'`)
  await cleanup.db.query(`DELETE FROM providers WHERE email LIKE '%@access.test'`)
  await cleanup.close()
})

const newEmail = (prefix = 'u') => `${prefix}${randomBytes(4).toString('hex')}@access.test`
let strongHash: Promise<string> | undefined

type Person = { id: string; email: string; token: string }

/** A user in the given clinics. A provider also gets a provider record in `providerClinics`. */
async function makeUser(role: Role, clinics: string[], { providerClinics = clinics, signIn = true } = {}): Promise<Person> {
  const email = newEmail(role.slice(0, 4))
  strongHash ??= hashPassword(STRONG)
  // The database makes the provider record for a provider account; it starts with no clinics.
  const { rows } = await app.db.query<{ id: string }>(
    `INSERT INTO users (email, full_name, role, clinic_ids, password, active)
     VALUES ($1, 'Test Person', $2, $3, $4, true) RETURNING id`,
    [email, role, clinics, await strongHash],
  )
  if (role === 'provider') await app.db.query('UPDATE providers SET clinic_ids = $2 WHERE email = $1', [email, providerClinics])
  return { id: rows[0]!.id, email, token: signIn ? await tokenFor(email) : '' }
}

const send = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, token?: string, payload?: object) =>
  app.inject({ method, url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} })

async function tokenFor(email: string) {
  const start = await send('POST', '/api/auth/login', undefined, { email, password: STRONG })
  expect(start.statusCode).toBe(200)
  const res = await send('POST', '/api/auth/login/verify', undefined, {
    challenge_id: start.json().challenge_id,
    code: mailer.codeFor(email),
  })
  expect(res.statusCode).toBe(200)
  return res.json().session.access_token as string
}

const clinicIdsSeenBy = async (token: string) =>
  ((await send('GET', '/api/clinics', token)).json().clinics as { id: string }[]).map((c) => c.id)

const userRow = async (userId: string) =>
  (await app.db.query('SELECT email, full_name, role, clinic_ids, hourly_pay::float8 AS hourly_pay FROM users WHERE id = $1', [userId])).rows[0]

describe('the rules table', () => {
  const areas = Object.keys(PERMISSIONS) as Area[]

  it('names only real roles', () => {
    for (const area of areas) {
      for (const role of [...PERMISSIONS[area].read, ...PERMISSIONS[area].write]) expect(ROLES, area).toContain(role)
    }
  })

  it('lets the view-only roles change nothing but their own timecard', () => {
    for (const role of ['view_only_admin', 'view_only_billing'] as const) {
      const writes = areas.filter((a) => can(role, a, 'write'))
      expect(writes, role).toEqual(['own_timecard'])
    }
  })

  it('lets anyone who may change an area also read it', () => {
    for (const area of areas) for (const role of ROLES) if (can(role, area, 'write')) expect(can(role, area, 'read')).toBe(true)
  })

  it('keeps accounts, invoices and unlocking for a super admin only', () => {
    for (const area of ['accounts', 'invoices', 'unlock', 'clinic_admin', 'save_audit', 'admin_tracking'] as const) {
      expect(ROLES.filter((r) => can(r, area, 'read')), area).toEqual(['super_admin'])
    }
  })

  it('keeps providers out of the user list, patient database and reports', () => {
    for (const area of ['users', 'patients', 'reports', 'todo'] as const) expect(can('provider', area, 'read'), area).toBe(false)
    expect(can('provider', 'sheets', 'write')).toBe(true)
  })
})

describe('finding the clinic of a record', () => {
  it('follows sheets, rows and provider records to their clinic', async () => {
    const sheet = (await app.db.query<{ id: string; clinic_id: string }>('SELECT id, clinic_id FROM provider_sheets LIMIT 1')).rows[0]!
    expect(await clinicsOfRecord(app.db, 'provider_sheets', sheet.id)).toEqual([sheet.clinic_id])
    const row = (await app.db.query<{ id: string }>('SELECT id FROM provider_sheet_rows WHERE sheet_id = $1 LIMIT 1', [sheet.id])).rows[0]
    if (row) expect(await clinicsOfRecord(app.db, 'provider_sheet_rows', row.id)).toEqual([sheet.clinic_id])
    expect(await clinicsOfRecord(app.db, 'clinics', C2)).toEqual([C2])
    expect(await clinicsOfRecord(app.db, 'patients', '00000000-0000-4000-8000-000000000000')).toBeNull()
  })
})

describe('which clinics each person reaches', () => {
  it('needs a sign-in', async () => {
    expect((await send('GET', '/api/clinics')).statusCode).toBe(401)
    expect((await send('GET', `/api/clinics/${C1}`)).statusCode).toBe(401)
    expect((await send('GET', '/api/me/access')).statusCode).toBe(401)
  })

  it("keeps a person from one clinic out of another clinic's record", async () => {
    const office = await makeUser('office_staff', [C1])
    expect(await clinicIdsSeenBy(office.token)).toEqual([C1])
    expect((await send('GET', `/api/clinics/${C1}`, office.token)).statusCode).toBe(200)
    const other = await send('GET', `/api/clinics/${C2}`, office.token)
    expect(other.statusCode).toBe(404)
    expect(other.json().error).toBe('Clinic not found.')
  })

  it('limits admins and every staff role to their own clinics', async () => {
    for (const role of ['admin', 'view_only_admin', 'billing_staff', 'view_only_billing', 'official_staff'] as const) {
      const person = await makeUser(role, [C1, C2])
      expect((await clinicIdsSeenBy(person.token)).sort(), role).toEqual([C1, C2].sort())
      expect((await send('GET', `/api/clinics/${C3}`, person.token)).statusCode, role).toBe(404)
    }
  })

  it('gives a person with no clinics none, and a super admin all', async () => {
    const none = await makeUser('billing_staff', [])
    expect(await clinicIdsSeenBy(none.token)).toEqual([])
    const boss = await makeUser('super_admin', [])
    expect(await clinicIdsSeenBy(boss.token)).toEqual(expect.arrayContaining([C1, C2, C3]))
    expect((await send('GET', `/api/clinics/${C3}`, boss.token)).statusCode).toBe(200)
  })

  it("uses a provider's provider record for their clinics", async () => {
    const provider = await makeUser('provider', [], { providerClinics: [C2] })
    expect(await clinicIdsSeenBy(provider.token)).toEqual([C2])
    const access = (await send('GET', '/api/me/access', provider.token)).json()
    expect(access.provider_ids).toHaveLength(1)
    expect(access.permissions.users).toEqual({ read: false, write: false })
    expect(access.permissions.sheets).toEqual({ read: true, write: true })
  })

  it('applies a change of clinics to the very next request', async () => {
    const office = await makeUser('office_staff', [C1])
    const boss = await makeUser('super_admin', [])
    expect((await send('PUT', `/api/users/${office.id}/clinics`, boss.token, { clinic_ids: [C2] })).statusCode).toBe(200)
    expect((await send('GET', `/api/clinics/${C1}`, office.token)).statusCode).toBe(404)
    expect(await clinicIdsSeenBy(office.token)).toEqual([C2])
  })

  it('reports what the person may do', async () => {
    const viewer = await makeUser('view_only_admin', [C1])
    const access = (await send('GET', '/api/me/access', viewer.token)).json()
    expect(access).toMatchObject({ role: 'view_only_admin', all_clinics: false, clinic_ids: [C1] })
    const writable = Object.entries(access.permissions as Record<string, { write: boolean }>).filter(([, p]) => p.write)
    expect(writable.map(([area]) => area)).toEqual(['own_timecard'])
  })
})

describe('the user list', () => {
  it('is for super admins and admins only', async () => {
    for (const role of ['view_only_admin', 'billing_staff', 'view_only_billing', 'provider', 'office_staff', 'official_staff'] as const) {
      const person = await makeUser(role, [C1])
      expect((await send('GET', '/api/users', person.token)).statusCode, role).toBe(403)
    }
  })

  it("shows an admin only the people in their clinics, never a password or a provider's pay", async () => {
    const admin = await makeUser('admin', [C1])
    const inMine = await makeUser('provider', [C1], { signIn: false })
    const elsewhere = await makeUser('billing_staff', [C3], { signIn: false })
    const res = await send('GET', '/api/users', admin.token)
    expect(res.statusCode).toBe(200)
    const users = res.json().users as Record<string, unknown>[]
    const ids = users.map((u) => u.id)
    expect(ids).toContain(inMine.id)
    expect(ids).not.toContain(elsewhere.id)
    expect(users.every((u) => u.role !== 'super_admin' && !('password' in u))).toBe(true)
    const provider = users.find((u) => u.id === inMine.id)!.provider as Record<string, unknown>
    expect(Object.keys(provider).sort()).toEqual(['active', 'id', 'npi'])
  })

  it("shows a super admin everyone, with providers' settings", async () => {
    const boss = await makeUser('super_admin', [])
    const provider = await makeUser('provider', [C3], { signIn: false })
    const users = (await send('GET', '/api/users', boss.token)).json().users as Record<string, unknown>[]
    expect(users.every((u) => !('password' in u))).toBe(true)
    expect(users.find((u) => u.id === provider.id)!.provider).toMatchObject({ level: 1, provider_cut_percent: 0.7, show_visit_type_column: false })
  })
})

describe('changing a person', () => {
  it("is refused to anyone who can't manage users", async () => {
    const target = await makeUser('billing_staff', [C1], { signIn: false })
    for (const role of ['view_only_admin', 'billing_staff', 'provider', 'office_staff'] as const) {
      const person = await makeUser(role, [C1])
      const calls = await Promise.all([
        send('PATCH', `/api/users/${target.id}`, person.token, { full_name: 'Changed' }),
        send('PUT', `/api/users/${target.id}/clinics`, person.token, { clinic_ids: [C1, C2] }),
        send('PATCH', `/api/users/${target.id}/provider`, person.token, { npi: '1' }),
      ])
      for (const res of calls) expect(res.statusCode, role).toBe(403)
    }
    expect(await userRow(target.id)).toMatchObject({ full_name: 'Test Person', clinic_ids: [C1] })
  })

  it('never lets anyone raise their own role or reach more clinics through their own record', async () => {
    const billing = await makeUser('billing_staff', [C1])
    const self = await Promise.all([
      send('PATCH', `/api/users/${billing.id}`, billing.token, { role: 'admin' }),
      send('PUT', `/api/users/${billing.id}/clinics`, billing.token, { clinic_ids: [C1, C2, C3] }),
    ])
    for (const res of self) expect(res.statusCode).toBe(403)
    const admin = await makeUser('admin', [C1])
    expect((await send('PATCH', `/api/users/${admin.id}`, admin.token, { role: 'admin' })).statusCode).toBe(403)
    expect((await send('PUT', `/api/users/${admin.id}/clinics`, admin.token, { clinic_ids: [C1] })).statusCode).toBe(403)
    expect(await userRow(billing.id)).toMatchObject({ role: 'billing_staff', clinic_ids: [C1] })
  })

  it('refuses fields the route does not take, such as a password or clinics', async () => {
    const boss = await makeUser('super_admin', [])
    const target = await makeUser('billing_staff', [C1], { signIn: false })
    for (const body of [{ password: 'x' }, { clinic_ids: [C2] }, { role: 'super_admin' }, { active: false }]) {
      expect((await send('PATCH', `/api/users/${target.id}`, boss.token, body)).statusCode, JSON.stringify(body)).toBe(400)
    }
    expect(await userRow(target.id)).toMatchObject({ role: 'billing_staff', clinic_ids: [C1] })
  })

  it("lets an admin change the name and pay of staff in their clinics, and nothing else", async () => {
    const admin = await makeUser('admin', [C1])
    const staff = await makeUser('office_staff', [C1], { signIn: false })
    const res = await send('PATCH', `/api/users/${staff.id}`, admin.token, { full_name: 'New Name', hourly_pay: 31.5 })
    expect(res.statusCode).toBe(200)
    expect(res.json().user).toMatchObject({ full_name: 'New Name', hourly_pay: 31.5 })
    for (const body of [{ role: 'billing_staff' }, { email: newEmail() }, { highlight_color: '#000000' }]) {
      expect((await send('PATCH', `/api/users/${staff.id}`, admin.token, body)).statusCode, JSON.stringify(body)).toBe(403)
    }
    expect(await userRow(staff.id)).toMatchObject({ role: 'office_staff', full_name: 'New Name' })
  })

  it("keeps an admin away from people in other clinics, other admins and super admins", async () => {
    const admin = await makeUser('admin', [C1])
    const elsewhere = await makeUser('billing_staff', [C2], { signIn: false })
    const otherAdmin = await makeUser('admin', [C1], { signIn: false })
    const boss = await makeUser('super_admin', [C1], { signIn: false })
    expect((await send('PATCH', `/api/users/${elsewhere.id}`, admin.token, { full_name: 'X' })).statusCode).toBe(404)
    expect((await send('PATCH', `/api/users/${otherAdmin.id}`, admin.token, { full_name: 'X' })).statusCode).toBe(403)
    expect((await send('PATCH', `/api/users/${boss.id}`, admin.token, { full_name: 'X' })).statusCode).toBe(404)
    expect((await send('PATCH', '/api/users/not-a-uuid', admin.token, { full_name: 'X' })).statusCode).toBe(404)
  })

  it("lets a super admin change a role and email, with the provider record following", async () => {
    const boss = await makeUser('super_admin', [])
    const person = await makeUser('billing_staff', [C2], { signIn: false })
    const becameProvider = await send('PATCH', `/api/users/${person.id}`, boss.token, { role: 'provider', full_name: 'Robin Lee Park' })
    expect(becameProvider.statusCode).toBe(200)
    const provider = await app.db.query('SELECT first_name, last_name, clinic_ids FROM providers WHERE email = $1', [person.email])
    expect(provider.rows).toEqual([{ first_name: 'Robin', last_name: 'Lee Park', clinic_ids: [C2] }])

    const newAddress = newEmail('moved')
    expect((await send('PATCH', `/api/users/${person.id}`, boss.token, { email: newAddress.toUpperCase() })).statusCode).toBe(200)
    expect((await userRow(person.id)).email).toBe(newAddress)
    expect((await app.db.query('SELECT 1 FROM providers WHERE email = $1', [newAddress])).rowCount).toBe(1)
  })

  it('refuses an email someone else has, and protects super admins', async () => {
    const boss = await makeUser('super_admin', [])
    const other = await makeUser('billing_staff', [C1], { signIn: false })
    const target = await makeUser('billing_staff', [C1], { signIn: false })
    expect((await send('PATCH', `/api/users/${target.id}`, boss.token, { email: other.email })).statusCode).toBe(409)
    const otherBoss = await makeUser('super_admin', [], { signIn: false })
    expect((await send('PATCH', `/api/users/${otherBoss.id}`, boss.token, { full_name: 'X' })).statusCode).toBe(403)
    expect((await send('PATCH', `/api/users/${boss.id}`, boss.token, { role: 'admin' })).statusCode).toBe(403)
    expect((await send('PATCH', `/api/users/${boss.id}`, boss.token, { full_name: 'Me Myself' })).statusCode).toBe(200)
  })
})

describe('assigning clinics', () => {
  it("lets an admin assign only their own clinics, keeping the person's others", async () => {
    const admin = await makeUser('admin', [C1, C2])
    const staff = await makeUser('billing_staff', [C1, C3], { signIn: false })
    expect((await send('PUT', `/api/users/${staff.id}/clinics`, admin.token, { clinic_ids: [C3] })).statusCode).toBe(403)
    const res = await send('PUT', `/api/users/${staff.id}/clinics`, admin.token, { clinic_ids: [C2] })
    expect(res.statusCode).toBe(200)
    expect((res.json().user.clinic_ids as string[]).sort()).toEqual([C2, C3].sort())
  })

  it('gives office staff one clinic at most, and refuses clinics that do not exist', async () => {
    const boss = await makeUser('super_admin', [])
    const office = await makeUser('office_staff', [C1], { signIn: false })
    expect((await send('PUT', `/api/users/${office.id}/clinics`, boss.token, { clinic_ids: [C1, C2] })).statusCode).toBe(400)
    const unknown = '00000000-0000-4000-8000-0000000000aa'
    expect((await send('PUT', `/api/users/${office.id}/clinics`, boss.token, { clinic_ids: [unknown] })).statusCode).toBe(400)
    expect((await userRow(office.id)).clinic_ids).toEqual([C1])
  })

  it("moves a provider's record too and starts this month's sheet in a new clinic", async () => {
    const boss = await makeUser('super_admin', [])
    const provider = await makeUser('provider', [C1], { signIn: false })
    expect((await send('PUT', `/api/users/${provider.id}/clinics`, boss.token, { clinic_ids: [C1, C2] })).statusCode).toBe(200)
    const record = await app.db.query<{ id: string; clinic_ids: string[] }>('SELECT id, clinic_ids FROM providers WHERE email = $1', [provider.email])
    expect(record.rows[0]!.clinic_ids.sort()).toEqual([C1, C2].sort())
    const sheets = await app.db.query('SELECT clinic_id, month, year, payroll FROM provider_sheets WHERE provider_id = $1', [record.rows[0]!.id])
    // Only the clinic that was added gets a sheet; Beta pays twice a month.
    expect(sheets.rows).toEqual([{ clinic_id: C2, month: 3, year: 2031, payroll: 2 }])
  })
})

describe("a provider's settings", () => {
  it('lets an admin set the NPI only, and a super admin the rest', async () => {
    const admin = await makeUser('admin', [C1])
    const boss = await makeUser('super_admin', [])
    const provider = await makeUser('provider', [C1], { signIn: false })
    expect((await send('PATCH', `/api/users/${provider.id}/provider`, admin.token, { npi: '1234567890' })).statusCode).toBe(200)
    expect((await send('PATCH', `/api/users/${provider.id}/provider`, admin.token, { level: 2 })).statusCode).toBe(403)
    const res = await send('PATCH', `/api/users/${provider.id}/provider`, boss.token, {
      level: 2,
      provider_cut_percent: 0.65,
      invoice_rate: 0.045,
      show_visit_type_column: true,
    })
    expect(res.statusCode).toBe(200)
    expect(res.json().user.provider).toMatchObject({ level: 2, provider_cut_percent: 0.65, invoice_rate: 0.045, show_visit_type_column: true, npi: '1234567890' })
    const cleared = await send('PATCH', `/api/users/${provider.id}/provider`, boss.token, { invoice_rate: null })
    expect(cleared.json().user.provider.invoice_rate).toBeNull()
  })

  it('is refused for someone who is not a provider, or out of range', async () => {
    const boss = await makeUser('super_admin', [])
    const staff = await makeUser('billing_staff', [C1], { signIn: false })
    expect((await send('PATCH', `/api/users/${staff.id}/provider`, boss.token, { level: 2 })).statusCode).toBe(400)
    const provider = await makeUser('provider', [C1], { signIn: false })
    expect((await send('PATCH', `/api/users/${provider.id}/provider`, boss.token, { provider_cut_percent: 70 })).statusCode).toBe(400)
  })
})

describe('splitName', () => {
  it('splits like the database does', () => {
    expect(splitName('Ada Lovelace King')).toEqual({ first: 'Ada', last: 'Lovelace King' })
    expect(splitName('Cher')).toEqual({ first: 'Cher', last: '-' })
    expect(splitName('  ')).toEqual({ first: 'User', last: '-' })
  })
})
