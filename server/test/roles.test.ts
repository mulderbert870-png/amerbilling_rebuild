import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { can, PERMISSIONS, ROLES, type Action, type Area, type Role } from '../src/auth/access.js'
import { hashPassword } from '../src/auth/passwords.js'
import { NO_ACCESS } from '../src/plugins/access.js'
import { id } from '../scripts/seed-data.js'
import { testConfig, TestMailer } from './helpers.js'

/**
 * Access tests for every role: one person per role calls every route on the server. People allowed
 * through get a real answer; everyone else gets "no access" and changes nothing. A route added
 * later fails these tests until it is listed below with who may use it.
 */

// ---------- The rules, written out by hand ----------

/** The column order of the grid below. */
const COLUMNS = [
  'super_admin',
  'admin',
  'view_only_admin',
  'billing_staff',
  'view_only_billing',
  'provider',
  'office_staff',
  'official_staff',
] as const satisfies readonly Role[]

/**
 * What each role may do in each area of Matrix: R reads, W reads and changes, - neither. The
 * server's own table (PERMISSIONS in src/auth/access.ts) must say the same, so a rule cannot change
 * by accident: changing one means changing it in both places.
 */
const GRID: Record<Area, string> = {
  //               SA AD VA BS VB PR OS OF
  accounts:       'W  -  -  -  -  -  -  -',
  users:          'W  W  -  -  -  -  -  -',
  clinics:        'W  W  R  R  R  R  R  R',
  clinic_admin:   'W  -  -  -  -  -  -  -',
  billing_codes:  'W  R  R  R  R  R  R  R',
  patients:       'W  W  R  W  R  -  W  R',
  sheets:         'W  W  R  W  R  W  W  W',
  todo:           'W  W  R  W  R  -  -  W',
  ar_and_pay:     'W  W  R  -  -  R  -  -',
  admin_tracking: 'W  -  -  -  -  -  -  -',
  column_locks:   'W  W  R  R  R  R  R  R',
  unlock:         'W  -  -  -  -  -  -  -',
  comments:       'W  R  R  R  R  R  W  R',
  own_timecard:   '-  W  W  W  W  W  W  W',
  timecards:      'W  W  -  -  -  -  -  -',
  invoices:       'W  -  -  -  -  -  -  -',
  reports:        'R  R  R  R  R  -  R  R',
  audit_logs:     'R  R  -  -  -  -  -  -',
  save_audit:     'W  -  -  -  -  -  -  -',
  exports:        'R  R  -  -  -  -  -  -',
  schedules:      'R  -  -  -  -  W  -  -',
}

const AREAS = Object.keys(GRID) as Area[]
const cellsOf = (area: Area) => GRID[area].trim().split(/\s+/)
const gridAllows = (role: Role, area: Area, action: Action) => {
  const cell = cellsOf(area)[COLUMNS.indexOf(role)]
  return action === 'write' ? cell === 'W' : cell === 'W' || cell === 'R'
}

// ---------- The people ----------

const C1 = id('clinic', 1)
const C2 = id('clinic', 2)
const C3 = id('clinic', 3)
const ALL_SEEDED_CLINICS = [C1, C2, C3]
const STRONG = 'Tall-Window-Orbit-42'
const OTHER_STRONG = 'Quiet-Harbor-Lantern-58'
/** A user id that belongs to nobody. */
const NOWHERE = '00000000-0000-4000-8000-0000000000ff'
const DOMAIN = '@roles.test'

/**
 * One person per role: the clinics on their account, and the clinics they must reach. A provider
 * reaches the clinics of their provider record, whatever their account says.
 */
const CAST: Record<Role, { clinics: string[]; providerClinics?: string[]; reaches: string[] | 'all' }> = {
  super_admin: { clinics: [], reaches: 'all' },
  admin: { clinics: [C1, C2], reaches: [C1, C2] },
  view_only_admin: { clinics: [C2, C3], reaches: [C2, C3] },
  billing_staff: { clinics: [C1, C2], reaches: [C1, C2] },
  view_only_billing: { clinics: [C3], reaches: [C3] },
  provider: { clinics: [C1], providerClinics: [C2], reaches: [C2] },
  office_staff: { clinics: [C2], reaches: [C2] },
  official_staff: { clinics: [C1], reaches: [C1] },
}

type Person = { id: string; email: string; token: string }

let app: FastifyInstance
let mailer: TestMailer
const routes: { method: string; url: string }[] = []
const cast = {} as Record<Role, Person>
/** People the change attempts aim at: staff and a provider in clinic 1, and staff in clinic 3. */
let staffTarget: Person
let providerTarget: Person
let farTarget: Person
let archived: Person

const send = (method: string, url: string, token?: string, payload?: object) =>
  app.inject({
    method: method as 'GET',
    url,
    payload,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })

async function signIn(email: string) {
  const start = await send('POST', '/api/auth/login', undefined, { email, password: STRONG })
  expect(start.statusCode, email).toBe(200)
  const done = await send('POST', '/api/auth/login/verify', undefined, {
    challenge_id: start.json().challenge_id,
    code: mailer.codeFor(email),
  })
  expect(done.statusCode, email).toBe(200)
  return done.json().session.access_token as string
}

let strongHash: string
async function addPerson(role: Role, clinics: string[], providerClinics = clinics, signedIn = true): Promise<Person> {
  const email = `${role.replaceAll('_', '-')}-${randomBytes(3).toString('hex')}${DOMAIN}`
  const { rows } = await app.db.query<{ id: string }>(
    `INSERT INTO users (email, full_name, role, clinic_ids, password, active)
     VALUES ($1, 'Role Test', $2, $3, $4, true) RETURNING id`,
    [email, role, clinics, strongHash],
  )
  // The database makes the provider record for a provider account.
  if (role === 'provider') await app.db.query('UPDATE providers SET clinic_ids = $2 WHERE email = $1', [email, providerClinics])
  return { id: rows[0]!.id, email, token: signedIn ? await signIn(email) : '' }
}

/** Everything about this file's people that a change could touch. */
const state = async () =>
  (
    await app.db.query<{ state: string }>(
      `SELECT json_build_object(
         'users', (SELECT json_agg(u ORDER BY u.email) FROM (
            SELECT id, email, full_name, role, clinic_ids, password, active, hourly_pay, highlight_color
            FROM users WHERE email LIKE $1) u),
         'providers', (SELECT json_agg(p ORDER BY p.email) FROM (
            SELECT id, email, clinic_ids, npi, level, provider_cut_percent, invoice_rate, active
            FROM providers WHERE email LIKE $1) p),
         'sheets', (SELECT count(*) FROM provider_sheets WHERE provider_id IN (SELECT id FROM providers WHERE email LIKE $1)),
         'invites', (SELECT count(*) FROM invite_tokens WHERE email LIKE $1)
       )::text AS state`,
      [`%${DOMAIN}`],
    )
  ).rows[0]!.state

beforeAll(async () => {
  mailer = new TestMailer()
  app = await buildApp(testConfig(), { mailer, onRoute: (route) => routes.push(route) })
  strongHash = await hashPassword(STRONG)
  for (const role of ROLES) cast[role] = await addPerson(role, CAST[role].clinics, CAST[role].providerClinics)
  staffTarget = await addPerson('office_staff', [C1], [C1], false)
  providerTarget = await addPerson('provider', [C1], [C1], false)
  farTarget = await addPerson('office_staff', [C3], [C3], false)
  archived = await addPerson('billing_staff', [C1])
  await app.db.query('UPDATE users SET active = false WHERE id = $1', [archived.id])
})

afterAll(async () => {
  await app.db.query(`DELETE FROM provider_sheets WHERE provider_id IN (SELECT id FROM providers WHERE email LIKE $1)`, [
    `%${DOMAIN}`,
  ])
  await app.db.query(`DELETE FROM invite_tokens WHERE email LIKE $1`, [`%${DOMAIN}`])
  await app.db.query(`DELETE FROM users WHERE email LIKE $1`, [`%${DOMAIN}`])
  await app.db.query(`DELETE FROM providers WHERE email LIKE $1`, [`%${DOMAIN}`])
  await app.close()
})

// ---------- Every route, and who may use it ----------

type Request = { url?: string; payload?: object }
type RouteCase = {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  /** The path as the server registers it. */
  path: string
  /** Public routes need no sign-in; signed-in routes need nothing more; the rest follow the grid. */
  who: 'public' | 'signed_in' | readonly [Area, Action]
  /** A request someone allowed through can send without changing anything, and the answers it may get. */
  probe?: Request & { ok: number[] }
  /** A real change, sent by everyone refused: it must change nothing. */
  change?: () => Request
}

const ROUTES: RouteCase[] = [
  // Sign-in itself, and health checks for the server's monitoring.
  { method: 'GET', path: '/health', who: 'public' },
  { method: 'GET', path: '/health/ready', who: 'public' },
  { method: 'POST', path: '/api/auth/login', who: 'public' },
  { method: 'POST', path: '/api/auth/login/verify', who: 'public' },
  { method: 'POST', path: '/api/auth/login/resend', who: 'public' },
  { method: 'POST', path: '/api/auth/login/change-password', who: 'public' },
  { method: 'POST', path: '/api/auth/refresh', who: 'public' },
  { method: 'GET', path: '/api/auth/session', who: 'public' },
  { method: 'POST', path: '/api/auth/logout', who: 'public' },
  // Choosing a password from an emailed link: the link is the proof.
  { method: 'POST', path: '/api/auth/invite/check', who: 'public' },
  { method: 'POST', path: '/api/auth/invite/accept', who: 'public' },

  // About the signed-in person only.
  { method: 'GET', path: '/api/auth/me', who: 'signed_in', probe: { ok: [200] } },
  { method: 'GET', path: '/api/me/access', who: 'signed_in', probe: { ok: [200] } },
  { method: 'POST', path: '/api/auth/password', who: 'signed_in', probe: { payload: {}, ok: [400] } },
  { method: 'POST', path: '/api/auth/verify-password', who: 'signed_in', probe: { payload: {}, ok: [400] } },
  { method: 'POST', path: '/api/auth/record-provider-login', who: 'signed_in', probe: { payload: {}, ok: [200] } },

  // Accounts: a super admin only.
  {
    method: 'POST',
    path: '/api/auth/admin-create-user',
    who: ['accounts', 'write'],
    probe: { payload: {}, ok: [400] },
    change: () => ({ payload: { email: `made-${randomBytes(3).toString('hex')}${DOMAIN}`, role: 'office_staff' } }),
  },
  {
    method: 'POST',
    path: '/api/auth/admin-send-invite',
    who: ['accounts', 'write'],
    probe: { payload: { userId: NOWHERE }, ok: [404] },
    change: () => ({ payload: { userId: staffTarget.id } }),
  },
  {
    method: 'POST',
    path: '/api/auth/admin-update-password',
    who: ['accounts', 'write'],
    probe: { payload: { userId: NOWHERE, newPassword: OTHER_STRONG }, ok: [404] },
    change: () => ({ payload: { userId: staffTarget.id, newPassword: OTHER_STRONG } }),
  },
  {
    method: 'POST',
    path: '/api/auth/admin-set-active',
    who: ['accounts', 'write'],
    probe: { payload: { userId: NOWHERE, active: false, password: STRONG }, ok: [404] },
    change: () => ({ payload: { userId: staffTarget.id, active: false, password: STRONG } }),
  },
  {
    method: 'POST',
    path: '/api/super-admin/delete-user',
    who: ['accounts', 'write'],
    probe: { payload: { userId: NOWHERE, password: STRONG }, ok: [404] },
    change: () => ({ payload: { userId: staffTarget.id, password: STRONG } }),
  },

  // People: super admins and admins.
  { method: 'GET', path: '/api/users', who: ['users', 'read'], probe: { ok: [200] } },
  {
    method: 'PATCH',
    path: '/api/users/:id',
    who: ['users', 'write'],
    probe: { url: `/api/users/${NOWHERE}`, payload: { full_name: 'Probe' }, ok: [404] },
    change: () => ({ url: `/api/users/${staffTarget.id}`, payload: { full_name: 'Changed By Someone Refused' } }),
  },
  {
    method: 'PUT',
    path: '/api/users/:id/clinics',
    who: ['users', 'write'],
    probe: { url: `/api/users/${NOWHERE}/clinics`, payload: { clinic_ids: [] }, ok: [404] },
    change: () => ({ url: `/api/users/${staffTarget.id}/clinics`, payload: { clinic_ids: [C1, C2] } }),
  },
  {
    method: 'PATCH',
    path: '/api/users/:id/provider',
    who: ['users', 'write'],
    probe: { url: `/api/users/${NOWHERE}/provider`, payload: { npi: '1' }, ok: [404] },
    change: () => ({ url: `/api/users/${providerTarget.id}/provider`, payload: { npi: '9999999999' } }),
  },

  // Clinics: everyone reads, within the clinics they reach.
  { method: 'GET', path: '/api/clinics', who: ['clinics', 'read'], probe: { ok: [200] } },
  { method: 'GET', path: '/api/clinics/:id', who: ['clinics', 'read'], probe: { url: `/api/clinics/${C1}`, ok: [200, 404] } },
]

const routeName = (r: { method: string; path?: string; url?: string }) => `${r.method} ${r.path ?? r.url}`

/** Sends a route's request: `request.url` if it gives one, else the route's own path. */
const call = (route: RouteCase, request: Request, token?: string) =>
  send(route.method, request.url ?? route.path, token, request.payload)

const errorOf = (res: { body: string }) => {
  try {
    return (JSON.parse(res.body) as { error?: unknown }).error
  } catch {
    return undefined
  }
}

// ---------- The tests ----------

describe('the rules grid', () => {
  it('has a column for every role and a row for every area', () => {
    expect([...COLUMNS]).toEqual([...ROLES])
    expect(AREAS.sort()).toEqual(Object.keys(PERMISSIONS).sort())
    for (const area of AREAS) {
      const cells = cellsOf(area)
      expect(cells, area).toHaveLength(ROLES.length)
      for (const cell of cells) expect(['R', 'W', '-'], area).toContain(cell)
    }
  })

  it("matches the server's rules for every role and area", () => {
    const differences: string[] = []
    for (const area of AREAS) {
      for (const role of ROLES) {
        for (const action of ['read', 'write'] as const) {
          if (can(role, area, action) !== gridAllows(role, area, action)) {
            differences.push(`${role} ${action} ${area}: server says ${can(role, area, action)}`)
          }
        }
      }
    }
    expect(differences).toEqual([])
  })

  it('is what the screens are told, for every role', async () => {
    for (const role of ROLES) {
      const res = await send('GET', '/api/me/access', cast[role].token)
      expect(res.statusCode, role).toBe(200)
      const expected = Object.fromEntries(
        AREAS.map((area) => [area, { read: gridAllows(role, area, 'read'), write: gridAllows(role, area, 'write') }]),
      )
      expect(res.json().role, role).toBe(role)
      expect(res.json().permissions, role).toEqual(expected)
    }
  })

  it('lets the view-only roles change nothing but their own timecard', () => {
    for (const role of ['view_only_admin', 'view_only_billing'] as const) {
      expect(AREAS.filter((area) => gridAllows(role, area, 'write')), role).toEqual(['own_timecard'])
    }
  })
})

describe('every route', () => {
  it('is listed in these tests with who may use it', () => {
    // HEAD routes are made by the server from GET routes and run the same checks.
    const onServer = routes.filter((r) => r.method !== 'HEAD').map(routeName).sort()
    const listed = ROUTES.map(routeName).sort()
    expect(onServer).toEqual(listed)
  })

  it('needs a sign-in, unless it is public', async () => {
    const wrong: string[] = []
    for (const route of ROUTES.filter((r) => r.who !== 'public')) {
      const request = route.probe ?? {}
      for (const token of [undefined, 'not-a-token', `${cast.super_admin.token.slice(0, -4)}AAAA`]) {
        const res = await call(route, request, token)
        if (res.statusCode !== 401) wrong.push(`${routeName(route)} with ${token ? 'a bad token' : 'no token'}: ${res.statusCode}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('refuses an archived account at once, on every route', async () => {
    const wrong: string[] = []
    for (const route of ROUTES.filter((r) => r.who !== 'public')) {
      const res = await call(route, route.probe ?? {}, archived.token)
      if (res.statusCode !== 401) wrong.push(`${routeName(route)}: ${res.statusCode}`)
    }
    expect(wrong).toEqual([])
  })

  it.each(ROLES)('lets %s through exactly the routes the grid allows, and refused changes change nothing', async (role) => {
    const person = cast[role]
    const wrong: string[] = []
    for (const route of ROUTES.filter((r) => r.who !== 'public')) {
      const rule = route.who
      const allowed = rule === 'signed_in' || (rule !== 'public' && gridAllows(role, rule[0], rule[1]))
      if (allowed) {
        const res = await call(route, route.probe!, person.token)
        if (!route.probe!.ok.includes(res.statusCode) || errorOf(res) === NO_ACCESS) {
          wrong.push(`${routeName(route)} should be allowed: ${res.statusCode} ${errorOf(res) ?? ''}`)
        }
        continue
      }
      const before = await state()
      const mailsBefore = mailer.sent.length
      const res = await call(route, route.change?.() ?? route.probe!, person.token)
      if (res.statusCode !== 403 || errorOf(res) !== NO_ACCESS) {
        wrong.push(`${routeName(route)} should be refused: ${res.statusCode} ${errorOf(res) ?? ''}`)
      }
      if ((await state()) !== before) wrong.push(`${routeName(route)} changed something while refused`)
      if (mailer.sent.length !== mailsBefore) wrong.push(`${routeName(route)} sent an email while refused`)
    }
    expect(wrong).toEqual([])
  })
})

describe('the clinics each role reaches', () => {
  it.each(ROLES)("keeps %s to their own clinics, and other clinics' records are not found", async (role) => {
    const { token } = cast[role]
    const reaches = CAST[role].reaches
    const expected = reaches === 'all' ? ALL_SEEDED_CLINICS : reaches

    const listed = ((await send('GET', '/api/clinics', token)).json().clinics as { id: string }[]).map((c) => c.id)
    if (reaches === 'all') expect(listed).toEqual(expect.arrayContaining(ALL_SEEDED_CLINICS))
    else expect(listed.sort()).toEqual([...reaches].sort())

    for (const clinic of ALL_SEEDED_CLINICS) {
      const res = await send('GET', `/api/clinics/${clinic}`, token)
      if (expected.includes(clinic)) expect(res.statusCode, clinic).toBe(200)
      else expect([res.statusCode, res.json().error], clinic).toEqual([404, 'Clinic not found.'])
    }

    const access = (await send('GET', '/api/me/access', token)).json()
    expect(access.all_clinics).toBe(reaches === 'all')
    expect([...access.clinic_ids].sort()).toEqual(reaches === 'all' ? [] : [...reaches].sort())
  })

  it('shows an admin only the people in their clinics, and a super admin everyone', async () => {
    const adminClinics = CAST.admin.clinics
    const seen = (await send('GET', '/api/users', cast.admin.token)).json().users as { id: string; role: string; clinic_ids: string[] }[]
    const ids = seen.map((u) => u.id)
    expect(ids).toContain(staffTarget.id)
    expect(ids).not.toContain(farTarget.id)
    for (const user of seen) {
      expect(user.role).not.toBe('super_admin')
      expect(user.clinic_ids.some((c) => adminClinics.includes(c)), user.id).toBe(true)
    }
    const all = ((await send('GET', '/api/users', cast.super_admin.token)).json().users as { id: string }[]).map((u) => u.id)
    expect(all).toEqual(expect.arrayContaining([staffTarget.id, providerTarget.id, farTarget.id]))
  })

  it("keeps an admin from changing anyone in another clinic: they are not found, and nothing changes", async () => {
    const before = await state()
    const attempts = [
      send('PATCH', `/api/users/${farTarget.id}`, cast.admin.token, { full_name: 'Changed From Afar' }),
      send('PUT', `/api/users/${farTarget.id}/clinics`, cast.admin.token, { clinic_ids: [C1] }),
      send('PATCH', `/api/users/${farTarget.id}/provider`, cast.admin.token, { npi: '1234567890' }),
    ]
    for (const res of await Promise.all(attempts)) expect([res.statusCode, res.json().error]).toEqual([404, 'User not found.'])
    expect(await state()).toBe(before)
  })
})
