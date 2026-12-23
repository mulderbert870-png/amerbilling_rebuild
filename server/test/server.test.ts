import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../src/app.js'
import { readConfig } from '../src/config.js'
import { id, seedUsers } from '../scripts/seed-data.js'
import { testConfig } from './helpers.js'

let app: FastifyInstance
beforeAll(async () => {
  app = await buildApp(testConfig())
  app.get('/boom', async () => {
    throw new Error('secret detail about patient T1000')
  })
  await app.listen({ host: '127.0.0.1', port: 0 })
})
afterAll(() => app.close())

const count = async (sql: string, params: unknown[] = []) =>
  (await app.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, params)).rows[0]!.n

describe('server', () => {
  it('starts and answers over the network', async () => {
    const { port } = app.server.address() as { port: number }
    const res = await fetch(`http://127.0.0.1:${port}/health/ready`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
  })

  it('hides internal error details', async () => {
    const res = await app.inject('/boom')
    expect(res.statusCode).toBe(500)
    expect(res.body).not.toContain('T1000')
    expect(res.json().requestId).toBeTruthy()
  })

  it('answers unknown addresses with 404', async () => {
    expect((await app.inject('/nope')).json()).toEqual({ error: 'Not found' })
  })

  it('reports not ready, without details, when the database is unreachable', async () => {
    const broken = await buildApp(testConfig({ DATABASE_URL: 'postgresql://u:hunter2@127.0.0.1:1/matrix_test' }))
    const res = await broken.inject('/health/ready')
    await broken.close()
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual({ ok: false })
  })

  it('names a missing setting without printing values', () => {
    expect(() => readConfig({ PORT: 'hunter2' })).toThrow(/DATABASE_URL/)
    expect(() => readConfig({ PORT: 'hunter2' })).not.toThrow(/hunter2/)
  })
})

describe('test data', () => {
  it('has a login for every role', async () => {
    // Only the seeded accounts: other test files add their own while this runs.
    const { rows } = await app.db.query<{ role: string }>(`SELECT DISTINCT role FROM users WHERE email LIKE '%@matrix.test'`)
    expect(rows.map((r) => r.role).sort()).toEqual([...new Set(seedUsers.map((u) => u.role))].sort())
    expect(rows).toHaveLength(8)
  })

  it('has clinics, providers, patients and sheets', async () => {
    expect(await count('clinics')).toBe(3)
    expect(await count(`providers WHERE email LIKE '%@matrix.test'`)).toBe(5)
    expect(await count('patients')).toBe(120)
    expect(await count('provider_sheets')).toBe(12)
  })

  it('has a large sheet for speed tests', async () => {
    expect(
      await count(
        `provider_sheet_rows r JOIN provider_sheets s ON s.id = r.sheet_id
         WHERE s.provider_id = $1 AND s.month = 6 AND s.year = 2026`,
        [id('provider', 2)],
      ),
    ).toBe(250)
  })

  it('has two visits by one patient on the same day', async () => {
    expect(
      await count(`(SELECT 1 FROM provider_sheet_rows GROUP BY sheet_id, patient_id, appointment_date
                    HAVING count(DISTINCT cpt_code) > 1) t`),
    ).toBeGreaterThan(0)
  })

  it('links every sheet row to a patient of the same clinic', async () => {
    expect(
      await count(`provider_sheet_rows r JOIN provider_sheets s ON s.id = r.sheet_id
        LEFT JOIN patients p ON p.clinic_id = s.clinic_id AND p.patient_id = r.patient_id WHERE p.id IS NULL`),
    ).toBe(0)
  })
})
