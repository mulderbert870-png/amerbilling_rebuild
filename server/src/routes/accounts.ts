import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import fp from 'fastify-plugin'
import { z } from 'zod'
import { INVITE_TTL_MS, Invites } from '../auth/invites.js'
import type { SessionUser } from '../auth/sessions.js'
import type { Mailer } from '../email/mailer.js'
import { publicUser } from './auth.js'

/**
 * Accounts and invites. Only a super admin creates accounts, sends sign-in links, sets passwords,
 * archives or deletes users. There is no public sign-up, and no invite route works without a
 * signed-in super admin, except opening a link that was emailed.
 */

export type AccountOptions = { mailer: Mailer; appOrigin: string; now?: () => number }

/** Roles a super admin can give a new account. A new super admin is not made from the screens. */
const NEW_ACCOUNT_ROLES = [
  'admin',
  'view_only_admin',
  'billing_staff',
  'view_only_billing',
  'provider',
  'office_staff',
  'official_staff',
] as const

const Uuid = z.string().uuid()
const Password = z.string().min(1).max(1000)

const CreateBody = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  full_name: z.string().trim().max(200).nullish(),
  role: z.enum(NEW_ACCOUNT_ROLES),
  hourly_pay: z.number().min(0).max(100_000).nullish(),
  highlight_color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  provider: z
    .object({
      level: z.union([z.literal(1), z.literal(2)]).default(1),
      provider_cut_percent: z.number().min(0).max(1).default(0.7),
      invoice_rate: z.number().min(0).max(1).nullable().default(null),
      npi: z.string().trim().max(20).nullish(),
      show_visit_type_column: z.boolean().optional(),
    })
    .optional(),
})
const UserIdBody = z.object({ userId: Uuid })
const SetPasswordBody = z.object({ userId: Uuid, newPassword: Password })
const SetActiveBody = z.object({ userId: Uuid, active: z.boolean(), password: Password })
const DeleteBody = z.object({ userId: Uuid, password: Password })
const TokenBody = z.object({ token: z.string().max(200) })
const AcceptBody = z.object({ token: z.string().max(200), new_password: Password })

const INVALID_LINK = {
  error: 'This link has expired or was already used. Ask your administrator to send a new one.',
  code: 'invalid_link',
}
const RESEND_AFTER_MS = 60_000

export const accountRoutes = fp<AccountOptions>(
  async (app: FastifyInstance, { mailer, appOrigin, now = Date.now }) => {
    const kit = app.authKit
    const invites = new Invites(app.db, now)
    const lastInviteAt = new Map<string, number>()

    // Signed in, and a super admin now: the role is read from the database on every request.
    const superAdminOnly = async (request: FastifyRequest, reply: FastifyReply) => {
      await app.requireUser(request, reply)
      if (reply.sent) return reply
      if (request.user?.role !== 'super_admin') return reply.code(403).send({ error: 'Only a super admin can do this.' })
    }
    const superAdmin = { preHandler: superAdminOnly }

    /** Emails a link to choose a password. False if the email could not be sent. */
    const sendInvite = async (request: FastifyRequest, to: string, secret: string, isNew: boolean) => {
      try {
        await mailer.send(inviteEmail(to, `${appOrigin}/accept-invite#token=${secret}`, isNew))
        lastInviteAt.set(to, now())
        return true
      } catch (err) {
        request.log.error({ err, event: 'invite_not_sent', email: to }, 'could not send invite')
        return false
      }
    }

    // A new account has no password. The person chooses one from the emailed link.
    app.post('/api/auth/admin-create-user', superAdmin, async (request, reply) => {
      const parsed = CreateBody.safeParse(request.body)
      if (!parsed.success) return reply.code(400).send({ error: createProblem(parsed.error) })
      const b = parsed.data
      const taken = await app.db.query('SELECT 1 FROM users WHERE lower(trim(email)) = $1 LIMIT 1', [b.email])
      if (taken.rowCount) return reply.code(409).send({ error: 'A user with this email already exists.' })

      let created: { user: SessionUser; secret: string }
      try {
        created = await app.transaction(async (client) => {
          const { rows } = await client.query<SessionUser>(
            `INSERT INTO users (email, full_name, role, clinic_ids, password, active, highlight_color, hourly_pay)
             VALUES ($1, $2, $3, '{}', NULL, true, $4, $5)
             RETURNING id, email, full_name, role, clinic_ids`,
            [b.email, b.full_name || null, b.role, b.highlight_color ?? '#eab308', b.hourly_pay ?? null],
          )
          const user = rows[0]!
          if (b.role === 'provider') {
            // The database makes the providers row when a provider account is added; this sets its details.
            const p = b.provider ?? { level: 1, provider_cut_percent: 0.7, invoice_rate: null }
            await client.query(
              `UPDATE providers SET level = $2, provider_cut_percent = $3, invoice_rate = $4, npi = $5,
                 show_visit_type_column = coalesce($6, show_visit_type_column), active = true, updated_at = now()
               WHERE email = $1`,
              [b.email, p.level, p.provider_cut_percent, p.invoice_rate, p.npi || null, p.show_visit_type_column ?? null],
            )
          }
          if (b.hourly_pay && b.hourly_pay > 0) {
            // As today: the pay rate also goes on an empty timecard for this week, which the timecard screens read.
            const today = new Date(now())
            await client.query(
              `INSERT INTO timecards (user_id, clock_in, clock_out, hours, hourly_pay, week_start_date)
               VALUES ($1, $2, $2, 0, $3, $4)`,
              [user.id, today, b.hourly_pay, mondayOf(today)],
            )
          }
          return { user, secret: await invites.create(user.email, client) }
        })
      } catch (err) {
        if ((err as { code?: string }).code === '23505') {
          return reply.code(409).send({ error: 'A user with this email already exists.' })
        }
        throw err
      }
      const sent = await sendInvite(request, created.user.email, created.secret, true)
      request.log.info(
        { event: 'account_created', email: created.user.email, role: b.role, by: request.user!.email },
        'account created',
      )
      return reply.code(201).send({ user: publicUser(created.user), invite_sent: sent })
    })

    // Emails a new link: for an account still waiting for its first password, or as a password reset.
    app.post('/api/auth/admin-send-invite', superAdmin, async (request, reply) => {
      const parsed = UserIdBody.safeParse(request.body)
      if (!parsed.success) return reply.code(400).send({ error: 'Choose a user.' })
      const user = await kit.findUser('id', parsed.data.userId)
      if (!user) return reply.code(404).send({ error: 'User not found.' })
      if (!user.active) return reply.code(400).send({ error: 'This user is archived. Restore them first.' })
      const last = lastInviteAt.get(user.email)
      if (last && now() - last < RESEND_AFTER_MS) {
        const seconds = Math.ceil((RESEND_AFTER_MS - (now() - last)) / 1000)
        return reply.code(429).send({ error: `A link was just sent. Wait ${seconds} seconds.`, retry_after: seconds })
      }
      const secret = await invites.create(user.email)
      if (!(await sendInvite(request, user.email, secret, !user.password))) {
        return reply.code(503).send({ error: "We couldn't send the email. Try again in a few minutes." })
      }
      request.log.info({ event: 'invite_sent', email: user.email, by: request.user!.email }, 'invite sent')
      return { success: true }
    })

    // Opening an emailed link: who it is for. Does not use the link up.
    app.post('/api/auth/invite/check', async (request, reply) => {
      const parsed = TokenBody.safeParse(request.body)
      const user = parsed.success ? await userForLink(parsed.data.token) : null
      if (!user) return reply.code(404).send(INVALID_LINK)
      return { email: user.email, full_name: user.full_name, has_password: Boolean(user.password) }
    })

    // Choosing a password from an emailed link. The link works once; the person is then signed in.
    app.post('/api/auth/invite/accept', async (request, reply) => {
      const parsed = AcceptBody.safeParse(request.body)
      if (!parsed.success) return reply.code(400).send({ error: 'Enter a new password.' })
      const { token, new_password } = parsed.data
      const user = await userForLink(token)
      if (!user) return reply.code(400).send(INVALID_LINK)
      const problem = await kit.newPasswordProblem(new_password, user)
      if (problem) return reply.code(400).send({ error: problem })

      const session = await app.transaction(async (client) => {
        const still = await client.query('SELECT 1 FROM users WHERE id = $1 AND active FOR UPDATE', [user.id])
        if (!still.rowCount || !(await invites.consume(token, client))) return null
        await invites.deleteFor(user.email, client)
        // Ends every earlier session, so a reset also signs out anyone who had the old password.
        await kit.writePassword(client, user.id, new_password, null)
        return kit.startSession(request, user.id, client)
      })
      if (!session) return reply.code(400).send(INVALID_LINK)
      request.log.info({ event: 'invite_accepted', email: user.email, ip: request.ip }, 'password set from link')
      return session
    })

    async function userForLink(token: string) {
      const email = await invites.find(token)
      const user = email ? await kit.findUser('email', email.trim().toLowerCase()) : undefined
      return user?.active ? user : null
    }

    // A super admin sets someone's password. Sending a link is better: then nobody else knows it.
    app.post('/api/auth/admin-update-password', superAdmin, async (request, reply) => {
      const parsed = SetPasswordBody.safeParse(request.body)
      if (!parsed.success) return reply.code(400).send({ error: 'Choose a user and enter a new password.' })
      const me = request.user!
      const target = await kit.findUser('id', parsed.data.userId)
      if (!target) return reply.code(404).send({ error: 'User not found.' })
      if (target.role === 'super_admin' && target.id !== me.id) {
        return reply.code(403).send({ error: "You cannot change another super admin's password." })
      }
      const problem = await kit.newPasswordProblem(parsed.data.newPassword, target)
      if (problem) return reply.code(400).send({ error: problem })
      const keep = target.id === me.id ? me.sessionId : null
      await app.transaction((client) => kit.writePassword(client, target.id, parsed.data.newPassword, keep))
      request.log.info({ event: 'password_set_by_admin', email: target.email, by: me.email }, 'password set by admin')
      return { success: true }
    })

    // Archive or restore. The super admin's own password is checked here, not only on the screen.
    app.post('/api/auth/admin-set-active', superAdmin, async (request, reply) => {
      const parsed = SetActiveBody.safeParse(request.body)
      if (!parsed.success) return reply.code(400).send({ error: 'Enter your password.' })
      const { userId, active, password } = parsed.data
      if (userId === request.user!.id) return reply.code(400).send({ error: 'You cannot archive your own account.' })
      if (!(await kit.confirmPassword(request, reply, password, 'Incorrect password.'))) return reply
      const target = await kit.findUser('id', userId)
      if (!target) return reply.code(404).send({ error: 'User not found.' })
      await app.transaction(async (client) => {
        await client.query('UPDATE users SET active = $2, updated_at = now() WHERE id = $1', [userId, active])
        await client.query('UPDATE providers SET active = $2, updated_at = now() WHERE lower(email) = lower($1)', [
          target.email,
          active,
        ])
        if (!active) {
          await app.sessions.endAllFor(userId, null, client)
          await invites.deleteFor(target.email, client)
        }
      })
      request.log.info(
        { event: active ? 'user_restored' : 'user_archived', email: target.email, by: request.user!.email },
        active ? 'user restored' : 'user archived',
      )
      return { ok: true }
    })

    // Permanent delete. Billing sheets stay; a provider's row is kept and marked inactive, as today.
    app.post('/api/super-admin/delete-user', superAdmin, async (request, reply) => {
      const parsed = DeleteBody.safeParse(request.body)
      if (!parsed.success) return reply.code(400).send({ error: 'Enter your password.' })
      const { userId, password } = parsed.data
      if (userId === request.user!.id) return reply.code(400).send({ error: 'You cannot delete your own account.' })
      if (!(await kit.confirmPassword(request, reply, password, 'Incorrect password.'))) return reply
      const target = await kit.findUser('id', userId)
      if (!target) return reply.code(404).send({ error: 'User not found.' })

      await app.transaction(async (client) => {
        await client.query('UPDATE column_locks SET locked_by = NULL WHERE locked_by = $1', [userId])
        await client.query('UPDATE billing_todo_notes SET updated_by = NULL WHERE updated_by = $1', [userId])
        await client.query('DELETE FROM provider_sheet_save_audit WHERE user_id = $1', [userId])
        await client.query('UPDATE providers SET active = false, updated_at = now() WHERE lower(email) = lower($1)', [
          target.email,
        ])
        await invites.deleteFor(target.email, client)
        // Their sessions go with the account (the sessions table deletes them with it).
        await client.query('DELETE FROM users WHERE id = $1', [userId])
      })
      request.log.info({ event: 'user_deleted', email: target.email, by: request.user!.email }, 'user deleted')
      return { ok: true }
    })
  },
  { name: 'accounts', dependencies: ['db', 'auth'] },
)

function createProblem(error: z.ZodError): string {
  const field = error.issues[0]?.path[0]
  if (field === 'email') return 'Enter a valid email address.'
  if (field === 'role') return 'Choose a role.'
  if (field === 'hourly_pay') return 'Enter an hourly pay of 0 or more.'
  if (field === 'provider') return 'Check the provider level, cut % and rate.'
  return 'Check the form and try again.'
}

/** Monday of the week, as yyyy-mm-dd. */
export function mondayOf(day: Date): string {
  const back = (day.getUTCDay() + 6) % 7
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() - back)).toISOString().slice(0, 10)
}

function inviteEmail(to: string, link: string, isNew: boolean) {
  const days = INVITE_TTL_MS / (24 * 60 * 60_000)
  const lines = isNew
    ? ['You have been added to Matrix.', 'Open this link to choose your password and sign in:']
    : ['An administrator sent you a link to choose a new Matrix password:']
  const after = [
    `The link works once and expires in ${days} days.`,
    "If you weren't expecting this email, you can ignore it.",
  ]
  const safeLink = link.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return {
    to,
    subject: isNew ? 'Your Matrix account' : 'Choose a new Matrix password',
    text: [...lines, link, ...after].join('\n\n'),
    html: [
      ...lines.map((l) => `<p>${l}</p>`),
      `<p><a href="${safeLink}">${isNew ? 'Choose your password' : 'Choose a new password'}</a></p>`,
      ...after.map((l) => `<p>${l}</p>`),
    ].join(''),
  }
}
