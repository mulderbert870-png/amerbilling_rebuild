import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import fp from 'fastify-plugin'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { can, clinicCondition, loadAccess, PERMISSIONS, reachesClinic, type Access, type Area } from '../auth/access.js'
import { NEW_ACCOUNT_ROLES } from './accounts.js'

/**
 * Viewing and changing people: the user list, editing a person, the clinics they work at and a
 * provider's billing settings. Accounts themselves (create, sign-in links, archive, delete) are in
 * accounts.ts.
 *
 * A super admin manages everyone except other super admins. An admin manages only the staff and
 * providers who share one of their clinics, and only their name, pay, NPI and clinics among their
 * own. Role, email and pay settings are a super admin's alone.
 */

export type UsersOptions = { now?: () => number }

/** Roles an admin may manage, in the admin's own clinics. */
const ADMIN_MANAGES = ['billing_staff', 'view_only_billing', 'provider', 'office_staff', 'official_staff']

const Uuid = z.string().uuid()
const IdParams = z.object({ id: z.string() })

const UpdateBody = z
  .object({
    email: z.string().trim().toLowerCase().email().max(320),
    full_name: z.string().trim().max(200).nullable(),
    role: z.enum(NEW_ACCOUNT_ROLES),
    hourly_pay: z.number().min(0).max(100_000).nullable(),
    highlight_color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  })
  .partial()
  .strict()
const ClinicsBody = z.object({ clinic_ids: z.array(Uuid).max(500) }).strict()
const ProviderBody = z
  .object({
    level: z.union([z.literal(1), z.literal(2)]),
    provider_cut_percent: z.number().min(0).max(1),
    invoice_rate: z.number().min(0).max(1).nullable(),
    npi: z.string().trim().max(20).nullable(),
    show_visit_type_column: z.boolean(),
  })
  .partial()
  .strict()

/** What a super admin alone may change, per request body. */
const SUPER_ONLY_FIELDS = {
  update: ['email', 'role', 'highlight_color'],
  provider: ['level', 'provider_cut_percent', 'invoice_rate', 'show_visit_type_column'],
} as const

type TargetRow = { id: string; email: string; full_name: string | null; role: string; clinic_ids: string[] }

type Verdict = { ok: true; target: TargetRow } | { ok: false; status: 403 | 404; error: string }

const NOT_FOUND = 'User not found.'

export const userRoutes = fp<UsersOptions>(
  async (app: FastifyInstance, { now = Date.now }) => {
    /**
     * Whether `access` may change `target`. Someone an admin cannot see at all is "not found",
     * so the reply does not reveal who exists in other clinics.
     */
    const judge = (access: Access, target: TargetRow | undefined): Verdict => {
      if (!target) return { ok: false, status: 404, error: NOT_FOUND }
      if (access.role === 'super_admin') {
        if (target.role === 'super_admin' && target.id !== access.userId) {
          return { ok: false, status: 403, error: "Another super admin's account can't be changed here." }
        }
        return { ok: true, target }
      }
      const shares = (target.clinic_ids ?? []).some((c) => reachesClinic(access, c))
      if (!shares || target.role === 'super_admin') return { ok: false, status: 404, error: NOT_FOUND }
      if (!ADMIN_MANAGES.includes(target.role)) {
        return { ok: false, status: 403, error: 'Only a super admin can change this person.' }
      }
      return { ok: true, target }
    }

    const lockTarget = async (client: PoolClient, id: string) =>
      (
        await client.query<TargetRow>(
          `SELECT id, email, full_name, role, coalesce(clinic_ids, '{}') AS clinic_ids FROM users WHERE id = $1 FOR UPDATE`,
          [id],
        )
      ).rows[0]

    /** Replies 403 naming the first field only a super admin may set, if the body has one. */
    const superOnly = (reply: FastifyReply, access: Access, body: object, fields: readonly string[]) => {
      if (access.role === 'super_admin') return false
      const field = fields.find((f) => f in body)
      if (!field) return false
      reply.code(403).send({ error: `Only a super admin can change ${field.replaceAll('_', ' ')}.` })
      return true
    }

    const idOf = (request: FastifyRequest) => {
      const id = IdParams.parse(request.params).id
      return Uuid.safeParse(id).success ? id : null
    }

    /** A user as the screens read it. Pay settings are shown to a super admin only. */
    const listUsers = async (access: Access, onlyId?: string) => {
      const where = clinicCondition(access, 'u.clinic_ids', 1, { array: true })
      const params: unknown[] = [...where.params]
      let filter = where.sql
      if (access.role !== 'super_admin') filter += ` AND u.role <> 'super_admin'`
      if (onlyId) {
        params.push(onlyId)
        filter += ` AND u.id = $${params.length}`
      }
      const providerFields =
        access.role === 'super_admin'
          ? `'level', p.level, 'provider_cut_percent', p.provider_cut_percent::float8,
             'invoice_rate', p.invoice_rate::float8, 'show_visit_type_column', p.show_visit_type_column,`
          : ''
      const { rows } = await app.db.query(
        `SELECT u.id, u.email, u.full_name, u.role, coalesce(u.clinic_ids, '{}') AS clinic_ids, u.highlight_color,
                u.hourly_pay::float8 AS hourly_pay, u.active, u.created_at, u.updated_at,
                CASE WHEN u.role = 'provider' THEN (
                  SELECT json_build_object('id', p.id, ${providerFields} 'npi', p.npi, 'active', p.active)
                  FROM providers p WHERE lower(trim(p.email)) = lower(trim(u.email))
                  ORDER BY p.active DESC, p.created_at LIMIT 1
                ) END AS provider
         FROM users u WHERE ${filter}
         ORDER BY lower(coalesce(nullif(trim(u.full_name), ''), u.email))`,
        params,
      )
      return rows
    }

    // What the signed-in person may do, so the screens can show only what will work.
    app.get('/api/me/access', { preHandler: app.requireUser }, async (request, reply) => {
      const access = await loadAccess(app.db, request.user!)
      if (!access) return reply.code(403).send({ error: 'Your account has no valid role.' })
      const permissions = Object.fromEntries(
        (Object.keys(PERMISSIONS) as Area[]).map((area) => [
          area,
          { read: can(access.role, area, 'read'), write: can(access.role, area, 'write') },
        ]),
      )
      return {
        role: access.role,
        all_clinics: access.allClinics,
        clinic_ids: access.clinicIds,
        provider_ids: access.providerIds,
        permissions,
      }
    })

    // Super admin: everyone. Admin: the people who share one of their clinics.
    app.get('/api/users', { preHandler: app.guard('users', 'read') }, async (request) => ({
      users: await listUsers(request.access!),
    }))

    app.patch('/api/users/:id', { preHandler: app.guard('users', 'write') }, async (request, reply) => {
      const id = idOf(request)
      if (!id) return reply.code(404).send({ error: NOT_FOUND })
      const parsed = UpdateBody.safeParse(request.body)
      if (!parsed.success) return reply.code(400).send({ error: 'Some details are not valid.' })
      const b = parsed.data
      const access = request.access!
      if (superOnly(reply, access, b, SUPER_ONLY_FIELDS.update)) return reply

      try {
        const result = await app.transaction(async (client) => {
          const verdict = judge(access, await lockTarget(client, id))
          if (!verdict.ok) return verdict
          const t = verdict.target
          if (b.role !== undefined && t.id === access.userId) {
            return { ok: false, status: 403, error: "You can't change your own role." } as const
          }
          if (b.role !== undefined && t.role === 'super_admin') {
            return { ok: false, status: 403, error: "A super admin's role can't be changed here." } as const
          }
          await client.query(
            `UPDATE users SET
               email = coalesce($2, email),
               full_name = CASE WHEN $3::boolean THEN $4 ELSE full_name END,
               role = coalesce($5, role),
               hourly_pay = CASE WHEN $6::boolean THEN $7::numeric ELSE hourly_pay END,
               highlight_color = coalesce($8, highlight_color),
               updated_at = now()
             WHERE id = $1`,
            [id, b.email ?? null, b.full_name !== undefined, b.full_name || null, b.role ?? null,
              b.hourly_pay !== undefined, b.hourly_pay ?? null, b.highlight_color ?? null],
          )
          const role = b.role ?? t.role
          const email = b.email ?? t.email
          // The provider record follows the person: it is matched on email, as the screens do.
          if (b.email && b.email !== t.email.trim().toLowerCase()) {
            await client.query('UPDATE providers SET email = $2, updated_at = now() WHERE lower(trim(email)) = lower(trim($1))', [t.email, b.email])
          }
          if (role === 'provider') {
            const name = splitName(b.full_name !== undefined ? b.full_name : t.full_name)
            const updated = await client.query(
              `UPDATE providers SET first_name = $2, last_name = $3, updated_at = now()
               WHERE lower(trim(email)) = lower(trim($1))`,
              [email, name.first, name.last],
            )
            if (!updated.rowCount) {
              // Someone who becomes a provider gets a provider record, as a new provider account does.
              await client.query(
                `INSERT INTO providers (email, first_name, last_name, clinic_ids) VALUES ($1, $2, $3, $4)`,
                [email, name.first, name.last, t.clinic_ids],
              )
            }
          }
          return { ok: true } as const
        })
        if (!result.ok) return reply.code(result.status).send({ error: result.error })
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          return reply.code(409).send({ error: 'A user with this email already exists.' })
        }
        throw err
      }
      request.log.info({ event: 'user_updated', userId: id, fields: Object.keys(b), by: request.user!.email }, 'user updated')
      return { user: (await listUsers(access, id))[0] ?? null }
    })

    // The clinics a person works at. An admin adds or removes only their own clinics; the person's
    // other clinics stay as they are.
    app.put('/api/users/:id/clinics', { preHandler: app.guard('users', 'write') }, async (request, reply) => {
      const id = idOf(request)
      if (!id) return reply.code(404).send({ error: NOT_FOUND })
      const parsed = ClinicsBody.safeParse(request.body)
      if (!parsed.success) return reply.code(400).send({ error: 'Choose clinics from the list.' })
      const access = request.access!
      const wanted = [...new Set(parsed.data.clinic_ids)]
      if (wanted.some((c) => !reachesClinic(access, c))) {
        return reply.code(403).send({ error: 'You can only assign your own clinics.' })
      }

      const result = await app.transaction(async (client) => {
        const verdict = judge(access, await lockTarget(client, id))
        if (!verdict.ok) return verdict
        const t = verdict.target
        if (t.role === 'super_admin') {
          return { ok: false, status: 400, error: 'A super admin already reaches every clinic.' } as const
        }
        const known = await client.query<{ id: string; payroll: number }>('SELECT id, payroll FROM clinics WHERE id = ANY($1::uuid[])', [wanted])
        if (known.rowCount !== wanted.length) return { ok: false, status: 400, error: 'One of these clinics no longer exists.' } as const
        const kept = access.allClinics ? [] : (t.clinic_ids ?? []).filter((c) => !reachesClinic(access, c))
        const next = [...new Set([...kept, ...wanted])]
        if (t.role === 'office_staff' && next.length > 1) {
          return { ok: false, status: 400, error: 'Office staff can have only one clinic.' } as const
        }
        await client.query('UPDATE users SET clinic_ids = $2, updated_at = now() WHERE id = $1', [id, next])

        if (t.role === 'provider') {
          const name = splitName(t.full_name)
          const { rows } = await client.query<{ id: string }>(
            `UPDATE providers SET clinic_ids = $2, updated_at = now() WHERE lower(trim(email)) = lower(trim($1)) RETURNING id`,
            [t.email, next],
          )
          const providerIds = rows.length
            ? rows.map((r) => r.id)
            : (
                await client.query<{ id: string }>(
                  'INSERT INTO providers (email, first_name, last_name, clinic_ids) VALUES ($1, $2, $3, $4) RETURNING id',
                  [t.email, name.first, name.last, next],
                )
              ).rows.map((r) => r.id)
          // As today: a newly added clinic gets this month's sheet for the provider, on the clinic's payroll.
          const added = next.filter((c) => !(t.clinic_ids ?? []).includes(c))
          const today = new Date(now())
          for (const clinic of known.rows.filter((c) => added.includes(c.id))) {
            await client.query(
              `INSERT INTO provider_sheets (clinic_id, provider_id, month, year, payroll, locked, locked_columns)
               VALUES ($1, $2, $3, $4, $5, false, '{}')
               ON CONFLICT (clinic_id, provider_id, month, year, payroll) DO NOTHING`,
              [clinic.id, providerIds[0], today.getUTCMonth() + 1, today.getUTCFullYear(), clinic.payroll],
            )
          }
        }
        return { ok: true } as const
      })
      if (!result.ok) return reply.code(result.status).send({ error: result.error })
      request.log.info({ event: 'user_clinics_set', userId: id, by: request.user!.email }, 'clinics assigned')
      return { user: (await listUsers(access, id))[0] ?? null }
    })

    // A provider's billing settings. An admin may set the NPI only.
    app.patch('/api/users/:id/provider', { preHandler: app.guard('users', 'write') }, async (request, reply) => {
      const id = idOf(request)
      if (!id) return reply.code(404).send({ error: NOT_FOUND })
      const parsed = ProviderBody.safeParse(request.body)
      if (!parsed.success) return reply.code(400).send({ error: 'Some details are not valid.' })
      const b = parsed.data
      const access = request.access!
      if (superOnly(reply, access, b, SUPER_ONLY_FIELDS.provider)) return reply

      const result = await app.transaction(async (client) => {
        const verdict = judge(access, await lockTarget(client, id))
        if (!verdict.ok) return verdict
        if (verdict.target.role !== 'provider') return { ok: false, status: 400, error: 'This person is not a provider.' } as const
        const updated = await client.query(
          `UPDATE providers SET
             level = coalesce($2, level),
             provider_cut_percent = coalesce($3, provider_cut_percent),
             invoice_rate = CASE WHEN $4::boolean THEN $5::numeric ELSE invoice_rate END,
             npi = CASE WHEN $6::boolean THEN $7 ELSE npi END,
             show_visit_type_column = coalesce($8, show_visit_type_column),
             updated_at = now()
           WHERE lower(trim(email)) = lower(trim($1))`,
          [verdict.target.email, b.level ?? null, b.provider_cut_percent ?? null, b.invoice_rate !== undefined,
            b.invoice_rate ?? null, b.npi !== undefined, b.npi || null, b.show_visit_type_column ?? null],
        )
        if (!updated.rowCount) return { ok: false, status: 404, error: 'This provider has no provider record.' } as const
        return { ok: true } as const
      })
      if (!result.ok) return reply.code(result.status).send({ error: result.error })
      request.log.info({ event: 'provider_updated', userId: id, fields: Object.keys(b), by: request.user!.email }, 'provider updated')
      return { user: (await listUsers(access, id))[0] ?? null }
    })
  },
  { name: 'users', dependencies: ['db', 'auth', 'access'] },
)

/** "Ada Lovelace King" → first "Ada", last "Lovelace King", as the database and screens split names. */
export function splitName(fullName: string | null | undefined): { first: string; last: string } {
  const trimmed = (fullName ?? '').trim()
  if (!trimmed) return { first: 'User', last: '-' }
  const space = trimmed.indexOf(' ')
  if (space < 0) return { first: trimmed, last: '-' }
  return { first: trimmed.slice(0, space), last: trimmed.slice(space + 1).trim() || '-' }
}
