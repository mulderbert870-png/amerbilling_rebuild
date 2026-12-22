import { createHash, randomBytes } from 'node:crypto'
import { jwtVerify, SignJWT } from 'jose'
import type { Pool, PoolClient } from 'pg'

/**
 * Sessions live in the existing server_refresh_tokens table: one row per signed-in browser,
 * so nothing is added to the database. A refresh replaces the row's token in place, so the
 * row id stays the same from sign-in to sign-out and can be checked on every request.
 */

export const ACCESS_TTL_S = 60 * 60
const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000
/**
 * The current app keeps its refresh tokens in the same table. Only tokens with this prefix are
 * accepted here, so a current-app token cannot be used to skip the emailed code.
 */
const TOKEN_PREFIX = 'mx2_'
const ISSUER = 'matrix'

export type SessionUser = {
  id: string
  email: string
  full_name: string | null
  role: string
  clinic_ids: string[]
}

export type Tokens = { accessToken: string; refreshToken: string; expiresAt: number }

type Db = Pool | PoolClient

export class Sessions {
  private readonly key: Uint8Array

  constructor(
    private readonly db: Pool,
    secret: string,
    private readonly now: () => number = Date.now,
  ) {
    this.key = new TextEncoder().encode(secret)
  }

  /** Starts a session for someone who has passed both sign-in steps. */
  async start(userId: string, db: Db = this.db): Promise<Tokens> {
    const refreshToken = newRefreshToken()
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO server_refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3) RETURNING id`,
      [userId, hashToken(refreshToken), new Date(this.now() + REFRESH_TTL_MS)],
    )
    return this.tokens(userId, rows[0]!.id, refreshToken)
  }

  /** Swaps a refresh token for new tokens. The old refresh token stops working. Null if refused. */
  async refresh(refreshToken: unknown): Promise<{ user: SessionUser; tokens: Tokens } | null> {
    if (typeof refreshToken !== 'string' || !refreshToken.startsWith(TOKEN_PREFIX)) return null
    const next = newRefreshToken()
    const { rows } = await this.db.query<SessionUser & { session_id: string }>(
      `UPDATE server_refresh_tokens t SET token_hash = $2, expires_at = $3
       FROM users u
       WHERE t.token_hash = $1 AND t.revoked_at IS NULL AND t.expires_at > now()
         AND u.id = t.user_id AND u.active
       RETURNING t.id AS session_id, u.id, u.email, u.full_name, u.role, u.clinic_ids`,
      [hashToken(refreshToken), hashToken(next), new Date(this.now() + REFRESH_TTL_MS)],
    )
    const row = rows[0]
    if (!row) return null
    const { session_id, ...user } = row
    return { user: { ...user, clinic_ids: user.clinic_ids ?? [] }, tokens: await this.tokens(user.id, session_id, next) }
  }

  /** The person behind an access token, or null if the token, session or account is not valid. */
  async authenticate(
    accessToken: string | undefined,
  ): Promise<(SessionUser & { sessionId: string; expiresAt: number }) | null> {
    const claims = await this.readAccessToken(accessToken)
    if (!claims) return null
    // Role and clinics come from the database, so a change applies at once, not at the next refresh.
    const { rows } = await this.db.query<SessionUser>(
      `SELECT u.id, u.email, u.full_name, u.role, u.clinic_ids
       FROM server_refresh_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.id = $1 AND t.user_id = $2 AND t.revoked_at IS NULL AND t.expires_at > now() AND u.active`,
      [claims.sessionId, claims.userId],
    )
    const user = rows[0]
    return user
      ? { ...user, clinic_ids: user.clinic_ids ?? [], sessionId: claims.sessionId, expiresAt: claims.expiresAt }
      : null
  }

  /** Ends the session the refresh token or session id belongs to. */
  async end({ refreshToken, sessionId }: { refreshToken?: unknown; sessionId?: string }): Promise<void> {
    if (typeof refreshToken === 'string' && refreshToken.startsWith(TOKEN_PREFIX)) {
      await this.db.query(
        `UPDATE server_refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`,
        [hashToken(refreshToken)],
      )
    }
    if (sessionId) {
      await this.db.query(`UPDATE server_refresh_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [
        sessionId,
      ])
    }
  }

  /**
   * Ends all of a person's sessions except `keep`. The current app's sessions for this person are
   * in the same table, so they end too.
   */
  async endAllFor(userId: string, keep: string | null, db: Db = this.db): Promise<void> {
    await db.query(
      `UPDATE server_refresh_tokens SET revoked_at = now()
       WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2::uuid)`,
      [userId, keep],
    )
  }

  private async tokens(userId: string, sessionId: string, refreshToken: string): Promise<Tokens> {
    const issuedAt = Math.floor(this.now() / 1000)
    const accessToken = await new SignJWT({ sid: sessionId, typ: 'access' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuer(ISSUER)
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + ACCESS_TTL_S)
      .sign(this.key)
    return { accessToken, refreshToken, expiresAt: issuedAt + ACCESS_TTL_S }
  }

  private async readAccessToken(token: string | undefined) {
    if (!token) return null
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        issuer: ISSUER,
        currentDate: new Date(this.now()),
      })
      if (payload.typ !== 'access' || typeof payload.sub !== 'string' || typeof payload.sid !== 'string') return null
      if (!UUID.test(payload.sub) || !UUID.test(payload.sid)) return null
      return { userId: payload.sub, sessionId: payload.sid, expiresAt: payload.exp ?? 0 }
    } catch {
      return null
    }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const newRefreshToken = () => TOKEN_PREFIX + randomBytes(32).toString('base64url')
/** Same sha256 hex form as the current app, so the table holds one kind of value. */
const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex')
