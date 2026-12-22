import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'

/**
 * Sign-ins waiting for their emailed code, kept in memory so nothing is added to the database.
 * A restart forgets them, and the person signs in again.
 */

export const CODE_TTL_MS = 10 * 60_000
export const MAX_CODE_TRIES = 5
export const RESEND_AFTER_MS = 60_000
export const MAX_SENDS = 3
/** Codes one person can be sent in 15 minutes, across sign-ins, so their inbox cannot be flooded. */
const MAX_SENDS_PER_USER = 6
const SEND_WINDOW_MS = 15 * 60_000
const MAX_CHALLENGES = 10_000

export type Challenge = {
  id: string
  userId: string
  email: string
  /** Set after the code is right, when the password must be changed before signing in. */
  stage: 'code' | 'password_change'
  /** Decided at the password step, the only time the server sees the password itself. */
  passwordProblem: string | null
  codeHash: string
  expiresAt: number
  tries: number
  sends: number
  lastSentAt: number
}

export type CodeCheck = 'ok' | 'wrong' | 'used_up' | 'expired'

export class ChallengeStore {
  private readonly challenges = new Map<string, Challenge>()
  private readonly sendLog = new Map<string, number[]>()

  constructor(private readonly now: () => number = Date.now) {}

  /** True if the person may be sent another code now. */
  maySend(userId: string): boolean {
    const t = this.now()
    const recent = (this.sendLog.get(userId) ?? []).filter((at) => t - at < SEND_WINDOW_MS)
    this.sendLog.set(userId, recent)
    return recent.length < MAX_SENDS_PER_USER
  }

  /** Starts a sign-in and returns it with the code to email. Replaces the person's earlier one. */
  create(userId: string, email: string, passwordProblem: string | null): { challenge: Challenge; code: string } {
    this.sweep()
    for (const [id, c] of this.challenges) if (c.userId === userId) this.challenges.delete(id)
    const t = this.now()
    const id = randomBytes(24).toString('base64url')
    const code = newCode()
    const challenge: Challenge = {
      id, userId, email, stage: 'code', passwordProblem, codeHash: hashCode(id, code),
      expiresAt: t + CODE_TTL_MS, tries: 0, sends: 1, lastSentAt: t,
    }
    this.challenges.set(id, challenge)
    this.noteSend(userId)
    return { challenge, code }
  }

  get(id: unknown): Challenge | null {
    if (typeof id !== 'string') return null
    const c = this.challenges.get(id)
    if (!c) return null
    if (c.expiresAt <= this.now()) {
      this.challenges.delete(id)
      return null
    }
    return c
  }

  checkCode(c: Challenge, code: string): CodeCheck {
    if (c.expiresAt <= this.now()) {
      this.challenges.delete(c.id)
      return 'expired'
    }
    const given = Buffer.from(hashCode(c.id, code.replace(/\s/g, '')), 'hex')
    if (timingSafeEqual(given, Buffer.from(c.codeHash, 'hex'))) return 'ok'
    c.tries += 1
    if (c.tries >= MAX_CODE_TRIES) {
      this.challenges.delete(c.id)
      return 'used_up'
    }
    return 'wrong'
  }

  /** Milliseconds until another code may be sent; 0 if now; null if no more may be sent. */
  resendWait(c: Challenge): number | null {
    if (c.sends >= MAX_SENDS || !this.maySend(c.userId)) return null
    return Math.max(0, c.lastSentAt + RESEND_AFTER_MS - this.now())
  }

  /** Gives the sign-in a new code and a fresh 10 minutes. The old code stops working. */
  renew(c: Challenge): string {
    const code = newCode()
    c.codeHash = hashCode(c.id, code)
    c.tries = 0
    c.sends += 1
    c.lastSentAt = this.now()
    c.expiresAt = c.lastSentAt + CODE_TTL_MS
    this.noteSend(c.userId)
    return code
  }

  /** The code was right but the password must change: allow 10 more minutes for that. */
  requirePasswordChange(c: Challenge): void {
    c.stage = 'password_change'
    c.expiresAt = this.now() + CODE_TTL_MS
  }

  delete(c: Challenge): void {
    this.challenges.delete(c.id)
  }

  private noteSend(userId: string): void {
    const log = this.sendLog.get(userId) ?? []
    log.push(this.now())
    this.sendLog.set(userId, log)
  }

  private sweep(): void {
    const t = this.now()
    for (const [id, c] of this.challenges) if (c.expiresAt <= t) this.challenges.delete(id)
    for (const [userId, log] of this.sendLog) {
      if (log.every((at) => t - at >= SEND_WINDOW_MS)) this.sendLog.delete(userId)
    }
    for (const id of this.challenges.keys()) {
      if (this.challenges.size < MAX_CHALLENGES) break
      this.challenges.delete(id)
    }
  }
}

const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0')
const hashCode = (id: string, code: string) => createHash('sha256').update(`${id}:${code}`).digest('hex')
