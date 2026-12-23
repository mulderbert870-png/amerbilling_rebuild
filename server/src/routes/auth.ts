import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import fp from 'fastify-plugin'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { AttemptTracker } from '../auth/attempts.js'
import { ChallengeStore, CODE_TTL_MS, MAX_CODE_TRIES, RESEND_AFTER_MS, type Challenge } from '../auth/challenges.js'
import { checkPassword, hashPassword, passwordProblem } from '../auth/passwords.js'
import { ACCESS_TTL_S, Sessions, type SessionUser, type Tokens } from '../auth/sessions.js'
import type { Mailer } from '../email/mailer.js'

export type AuthedUser = SessionUser & { sessionId: string; expiresAt: number }

export type UserRow = {
  id: string
  email: string
  full_name: string | null
  role: string
  password: string | null
  active: boolean
}

/** Sign-in pieces the account routes reuse, so passwords and sessions are handled one way only. */
export type AuthKit = {
  findUser: (where: 'email' | 'id', value: string) => Promise<UserRow | undefined>
  /** Checks the signed-in person's own password, with the sign-in lockout. Replies itself on failure. */
  confirmPassword: (request: FastifyRequest, reply: FastifyReply, password: string, wrongMessage: string) => Promise<boolean>
  /** Why a new password is refused, or null. */
  newPasswordProblem: (password: string, user: UserRow) => Promise<string | null>
  /** Saves a password and ends every session of that person except `keep`, in the current app too. */
  writePassword: (client: PoolClient, userId: string, password: string, keep: string | null) => Promise<void>
  /** Starts a session and returns the reply body the frontend reads. */
  startSession: (request: FastifyRequest, userId: string, client?: PoolClient) => Promise<ReturnType<typeof sessionBody>>
}

declare module 'fastify' {
  interface FastifyInstance {
    sessions: Sessions
    authKit: AuthKit
    /** Use as a preHandler: replies 401 unless a valid, active session sent the request. */
    requireUser: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>
  }
  interface FastifyRequest {
    user: AuthedUser | null
  }
}

export type AuthOptions = { secret: string; mailer: Mailer; now?: () => number }

const Email = z.string().trim().toLowerCase().min(3).max(320)
const Password = z.string().min(1).max(1000)
const ChallengeId = z.string().min(1).max(100)

const LoginBody = z.object({ email: Email, password: Password })
const VerifyBody = z.object({ challenge_id: ChallengeId, code: z.string().max(20) })
const ResendBody = z.object({ challenge_id: ChallengeId })
const NewPasswordBody = z.object({ challenge_id: ChallengeId, new_password: Password })
const ChangePasswordBody = z.object({ current_password: Password, new_password: Password })
const VerifyPasswordBody = z.object({ password: Password })

const RESTART = { error: 'This sign-in has expired. Please sign in again.', code: 'restart' }
const DEACTIVATED = 'Your account has been deactivated. Please contact your administrator.'

export const authRoutes = fp<AuthOptions>(
  async (app: FastifyInstance, { secret, mailer, now = Date.now }) => {
    const sessions = new Sessions(app.db, secret, now)
    const attempts = new AttemptTracker(now)
    const challenges = new ChallengeStore(now)

    app.decorate('sessions', sessions)
    app.decorateRequest('user', null)
    app.decorate('requireUser', async (request: FastifyRequest, reply: FastifyReply) => {
      request.user = await sessions.authenticate(bearer(request))
      if (!request.user) return reply.code(401).send({ error: 'Please sign in.' })
    })

    const findUser = async (where: 'email' | 'id', value: string) =>
      (
        await app.db.query<UserRow>(
          `SELECT id, email, full_name, role, password, active FROM users
           WHERE ${where === 'email' ? 'lower(trim(email))' : 'id'} = $1 ORDER BY created_at LIMIT 1`,
          [value],
        )
      ).rows[0]

    const tooMany = (reply: FastifyReply, ms: number) => {
      const seconds = Math.ceil(ms / 1000)
      const minutes = Math.ceil(seconds / 60)
      return reply
        .code(429)
        .header('retry-after', seconds)
        .send({ error: `Too many attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`, retry_after: seconds })
    }

    const sendCode = async (request: FastifyRequest, to: string, code: string) => {
      try {
        await mailer.send(codeEmail(to, code))
        return true
      } catch (err) {
        request.log.error({ err, event: 'sign_in_code_not_sent' }, 'could not send sign-in code')
        return false
      }
    }

    // Step 1: email and password. A right password sends a code instead of signing in.
    app.post('/api/auth/login', async (request, reply) => {
      const body = LoginBody.safeParse(request.body)
      if (!body.success) return reply.code(400).send({ error: 'Enter your email and password.' })
      const { email, password } = body.data
      const wait = attempts.retryAfter(email, request.ip)
      if (wait) return tooMany(reply, wait)

      const user = await findUser('email', email)
      // Unknown emails are checked against a dummy hash and counted, so they look like a wrong password.
      if (!user || !(await checkPassword(password, user.password))) {
        const lock = attempts.fail(email, request.ip)
        request.log.warn({ event: 'sign_in_failed', email, ip: request.ip, locked: lock > 0 }, 'sign-in failed')
        if (lock) return tooMany(reply, lock)
        return reply.code(401).send({ error: 'Invalid email or password.' })
      }
      if (!user.active) return reply.code(403).send({ error: DEACTIVATED })
      if (!challenges.maySend(user.id)) {
        return reply.code(429).send({ error: 'Too many sign-in codes have been sent. Try again in 15 minutes.' })
      }

      // The only time the server sees the password itself, so it is checked against the rules now.
      const problem = passwordProblem(password, { email: user.email, fullName: user.full_name })
      const { challenge, code } = challenges.create(user.id, user.email, problem)
      if (!(await sendCode(request, user.email, code))) {
        challenges.delete(challenge)
        return reply.code(503).send({ error: "We couldn't send your sign-in code. Try again in a few minutes." })
      }
      return {
        step: 'code',
        challenge_id: challenge.id,
        email_hint: maskEmail(user.email),
        expires_in: CODE_TTL_MS / 1000,
        resend_after: RESEND_AFTER_MS / 1000,
      }
    })

    // Step 2: the emailed code.
    app.post('/api/auth/login/verify', async (request, reply) => {
      const body = VerifyBody.safeParse(request.body)
      if (!body.success) return reply.code(400).send({ error: 'Enter the 6-digit code from the email.' })
      const challenge = challenges.get(body.data.challenge_id)
      if (!challenge || challenge.stage !== 'code') return reply.code(400).send(RESTART)
      const wait = attempts.retryAfter(challenge.email, request.ip)
      if (wait) {
        challenges.delete(challenge)
        return tooMany(reply, wait)
      }

      const result = challenges.checkCode(challenge, body.data.code)
      if (result === 'expired') return reply.code(400).send(RESTART)
      if (result !== 'ok') {
        // Each wrong code counts like a wrong password, so codes cannot be guessed across sign-ins.
        const lock = attempts.fail(challenge.email, request.ip)
        request.log.warn({ event: 'sign_in_code_wrong', email: challenge.email, ip: request.ip }, 'wrong sign-in code')
        if (lock) {
          challenges.delete(challenge)
          return tooMany(reply, lock)
        }
        if (result === 'used_up') return reply.code(400).send({ ...RESTART, error: 'Too many wrong codes. Please sign in again.' })
        return reply.code(400).send({
          error: 'That code is not right. Check the email and try again.',
          attempts_left: MAX_CODE_TRIES - challenge.tries,
        })
      }

      if (challenge.passwordProblem) {
        challenges.requirePasswordChange(challenge)
        return { step: 'change_password', challenge_id: challenge.id, reason: challenge.passwordProblem }
      }
      return finishSignIn(request, reply, challenge)
    })

    app.post('/api/auth/login/resend', async (request, reply) => {
      const body = ResendBody.safeParse(request.body)
      const challenge = body.success ? challenges.get(body.data.challenge_id) : null
      if (!challenge || challenge.stage !== 'code') return reply.code(400).send(RESTART)
      const wait = challenges.resendWait(challenge)
      if (wait === null) {
        return reply.code(429).send({ error: 'No more codes can be sent for this sign-in. Wait 15 minutes, then sign in again.' })
      }
      if (wait > 0) {
        const seconds = Math.ceil(wait / 1000)
        return reply.code(429).send({ error: `Wait ${seconds} seconds before asking for another code.`, retry_after: seconds })
      }
      if (!(await sendCode(request, challenge.email, challenges.renew(challenge)))) {
        return reply.code(503).send({ error: "We couldn't send your sign-in code. Try again in a few minutes." })
      }
      return { expires_in: CODE_TTL_MS / 1000, resend_after: RESEND_AFTER_MS / 1000 }
    })

    // Step 3, only when the password does not meet the rules: choose a new one, then sign in.
    app.post('/api/auth/login/change-password', async (request, reply) => {
      const body = NewPasswordBody.safeParse(request.body)
      if (!body.success) return reply.code(400).send({ error: 'Enter a new password.' })
      const challenge = challenges.get(body.data.challenge_id)
      if (!challenge || challenge.stage !== 'password_change') return reply.code(400).send(RESTART)
      const user = await findUser('id', challenge.userId)
      if (!user?.active) {
        challenges.delete(challenge)
        return reply.code(403).send({ error: DEACTIVATED })
      }
      const problem = await newPasswordProblem(body.data.new_password, user)
      if (problem) return reply.code(400).send({ error: problem })
      await setPassword(user.id, body.data.new_password, null)
      return finishSignIn(request, reply, challenge)
    })

    async function finishSignIn(request: FastifyRequest, reply: FastifyReply, challenge: Challenge) {
      challenges.delete(challenge)
      const user = await findUser('id', challenge.userId)
      if (!user?.active) return reply.code(403).send({ error: DEACTIVATED })
      attempts.succeed(challenge.email)
      return startSession(request, user.id)
    }

    async function startSession(request: FastifyRequest, userId: string, client?: PoolClient) {
      const db = client ?? app.db
      const tokens = await sessions.start(userId, db)
      const { rows } = await db.query<SessionUser>('SELECT id, email, full_name, role, clinic_ids FROM users WHERE id = $1', [
        userId,
      ])
      const user = rows[0]!
      request.log.info({ event: 'signed_in', email: user.email, ip: request.ip }, 'signed in')
      return sessionBody(user, tokens)
    }

    async function newPasswordProblem(password: string, user: UserRow) {
      const problem = passwordProblem(password, { email: user.email, fullName: user.full_name })
      if (problem) return problem
      if (await checkPassword(password, user.password)) return 'Choose a password different from your current one.'
      return null
    }

    async function writePassword(client: PoolClient, userId: string, password: string, keep: string | null) {
      const hash = await hashPassword(password)
      await client.query('UPDATE users SET password = $1, updated_at = now() WHERE id = $2', [hash, userId])
      await sessions.endAllFor(userId, keep, client)
    }

    /** Saves the new password and ends every other session, in the current app too. */
    const setPassword = (userId: string, password: string, keep: string | null) =>
      app.transaction((client) => writePassword(client, userId, password, keep))

    app.post('/api/auth/refresh', async (request, reply) => {
      const result = await sessions.refresh((request.body as { refresh_token?: unknown } | undefined)?.refresh_token)
      if (!result) return reply.code(401).send({ error: 'Your session has ended. Please sign in again.' })
      return sessionBody(result.user, result.tokens)
    })

    app.get('/api/auth/session', async (request) => {
      const token = bearer(request)
      const user = await sessions.authenticate(token)
      if (!user || !token) return { session: null }
      return {
        session: { access_token: token, token_type: 'bearer', expires_at: user.expiresAt, user: publicUser(user) },
      }
    })

    app.get('/api/auth/me', { preHandler: app.requireUser }, async (request) => {
      const { rows } = await app.db.query(
        `SELECT id, email, full_name, role, coalesce(clinic_ids, '{}') AS clinic_ids, highlight_color, hourly_pay,
                active, created_at, updated_at
         FROM users WHERE id = $1`,
        [request.user!.id],
      )
      return rows[0]
    })

    app.post('/api/auth/logout', async (request, reply) => {
      const user = await sessions.authenticate(bearer(request))
      await sessions.end({
        refreshToken: (request.body as { refresh_token?: unknown } | undefined)?.refresh_token,
        sessionId: user?.sessionId,
      })
      return reply.code(204).send()
    })

    // Signed-in password change. Every other session ends; this one stays.
    app.post('/api/auth/password', { preHandler: app.requireUser }, async (request, reply) => {
      const body = ChangePasswordBody.safeParse(request.body)
      if (!body.success) return reply.code(400).send({ error: 'Enter your current and new password.' })
      const me = request.user!
      if (!(await confirmPassword(request, reply, body.data.current_password, 'Your current password is not right.'))) {
        return reply
      }
      const user = await findUser('id', me.id)
      const problem = await newPasswordProblem(body.data.new_password, user!)
      if (problem) return reply.code(400).send({ error: problem })
      await setPassword(me.id, body.data.new_password, me.sessionId)
      request.log.info({ event: 'password_changed', email: me.email }, 'password changed')
      return reply.code(204).send()
    })

    // Confirms the signed-in person's password before a sensitive action, without a new sign-in.
    app.post('/api/auth/verify-password', { preHandler: app.requireUser }, async (request, reply) => {
      const body = VerifyPasswordBody.safeParse(request.body)
      if (!body.success) return reply.code(400).send({ error: 'Enter your password.' })
      if (!(await confirmPassword(request, reply, body.data.password, 'Incorrect password.'))) return reply
      return reply.code(204).send()
    })

    /** Checks a signed-in person's password with the same lockout as sign-in. Replies itself on failure. */
    async function confirmPassword(
      request: FastifyRequest,
      reply: FastifyReply,
      password: string,
      wrongMessage: string,
    ): Promise<boolean> {
      const email = request.user!.email
      const user = await findUser('id', request.user!.id)
      const wait = attempts.retryAfter(email, request.ip)
      if (wait) {
        await tooMany(reply, wait)
        return false
      }
      if (!(await checkPassword(password, user?.password))) {
        const lock = attempts.fail(email, request.ip)
        request.log.warn({ event: 'password_check_failed', email, ip: request.ip }, 'password check failed')
        await (lock ? tooMany(reply, lock) : reply.code(401).send({ error: wrongMessage }))
        return false
      }
      return true
    }

    app.decorate('authKit', { findUser, confirmPassword, newPasswordProblem, writePassword, startSession } satisfies AuthKit)

    // Counts a provider's visit for the clinic dashboard, as the current app does.
    app.post('/api/auth/record-provider-login', { preHandler: app.requireUser }, async (request) => {
      await app.db.query(
        `INSERT INTO provider_logins (provider_id, logged_at)
         SELECT p.id, now() FROM providers p
         JOIN users u ON lower(trim(u.email)) = lower(trim(p.email))
         WHERE u.id = $1 LIMIT 1`,
        [request.user!.id],
      )
      return { ok: true }
    })
  },
  { name: 'auth', dependencies: ['db'] },
)

function bearer(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization
  return header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined
}

export const publicUser = (u: SessionUser) => ({
  id: u.id,
  email: u.email,
  user_metadata: { role: u.role, full_name: u.full_name ?? '', clinic_ids: u.clinic_ids ?? [] },
})

/** The shape the frontend already reads. */
const sessionBody = (user: SessionUser, tokens: Tokens) => ({
  session: {
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken,
    token_type: 'bearer',
    expires_in: ACCESS_TTL_S,
    expires_at: tokens.expiresAt,
    user: publicUser(user),
  },
})

/** "p***@clinic.com": enough to recognise the inbox without revealing the address. */
export function maskEmail(email: string): string {
  const [name = '', domain = ''] = email.split('@')
  return `${name.slice(0, 1)}***@${domain}`
}

function codeEmail(to: string, code: string) {
  const lines = [
    `Your Matrix sign-in code is ${code}.`,
    'It expires in 10 minutes. Do not share it with anyone.',
    "If you didn't try to sign in just now, someone may know your password. Change it and tell your administrator.",
  ]
  return {
    to,
    subject: 'Your Matrix sign-in code',
    text: lines.join('\n\n'),
    html: [
      `<p>Your Matrix sign-in code is:</p><p style="font-size:24px;font-weight:bold;letter-spacing:4px">${code}</p>`,
      ...lines.slice(1).map((l) => `<p>${l}</p>`),
    ].join(''),
  }
}
