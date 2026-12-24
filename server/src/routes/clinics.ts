import type { FastifyInstance } from 'fastify'
import fp from 'fastify-plugin'
import { z } from 'zod'
import { clinicCondition, reachesClinic } from '../auth/access.js'

/**
 * Reading clinics: each person sees only the clinics they reach (a super admin sees all).
 * Adding and changing clinics arrives with phase 2.1.
 */

const COLUMNS = `id, name, phone, fax, npi, ein, payroll, invoice_rate::float8 AS invoice_rate, invoice_per_provider,
  show_copay_coinsurance_columns, paystub_logo_url, paystub_accent_color, created_at, updated_at`

const IdParams = z.object({ id: z.string().uuid() })
const NOT_FOUND = { error: 'Clinic not found.' }

export const clinicRoutes = fp(
  async (app: FastifyInstance) => {
    app.get('/api/clinics', { preHandler: app.guard('clinics', 'read') }, async (request) => {
      const where = clinicCondition(request.access!, 'id', 1)
      const { rows } = await app.db.query(`SELECT ${COLUMNS} FROM clinics WHERE ${where.sql} ORDER BY name`, where.params)
      return { clinics: rows }
    })

    // Another clinic's record is "not found": the reply does not reveal that it exists.
    app.get('/api/clinics/:id', { preHandler: app.guard('clinics', 'read') }, async (request, reply) => {
      const params = IdParams.safeParse(request.params)
      if (!params.success || !reachesClinic(request.access!, params.data.id)) return reply.code(404).send(NOT_FOUND)
      const { rows } = await app.db.query(`SELECT ${COLUMNS} FROM clinics WHERE id = $1`, [params.data.id])
      return rows[0] ? { clinic: rows[0] } : reply.code(404).send(NOT_FOUND)
    })
  },
  { name: 'clinics', dependencies: ['db', 'auth', 'access'] },
)
