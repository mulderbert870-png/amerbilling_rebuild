import { createHash, randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'

/**
 * Invite links live in the existing invite_tokens table, so nothing is added to the database.
 * The link carries a random secret; the table keeps only its hash, in the temp_password column,
 * so neither a password nor a working link is ever stored. The current app's invite rows hold
 * plain passwords and never match here.
 */

export const INVITE_TTL_MS = 72 * 60 * 60_000
/** Marks the rows this app writes, so the current app's rows are never matched or deleted by mistake. */
const STORED_PREFIX = 'mx2_invite:'
const SECRET = /^[A-Za-z0-9_-]{43}$/

type Db = Pool | PoolClient

export class Invites {
  constructor(
    private readonly db: Pool,
    private readonly now: () => number = Date.now,
  ) {}

  /** Makes a new link for this email. Earlier links for it stop working. Returns the secret for the link. */
  async create(email: string, db: Db = this.db): Promise<string> {
    const secret = randomBytes(32).toString('base64url')
    await this.deleteFor(email, db)
    await db.query(`INSERT INTO invite_tokens (email, temp_password, expires_at) VALUES ($1, $2, $3)`, [
      email,
      stored(secret),
      new Date(this.now() + INVITE_TTL_MS),
    ])
    return secret
  }

  /** The email a link was sent to, if the link is still good. Does not use it up. */
  async find(secret: unknown): Promise<string | null> {
    if (typeof secret !== 'string' || !SECRET.test(secret)) return null
    const { rows } = await this.db.query<{ email: string }>(
      `SELECT email FROM invite_tokens WHERE temp_password = $1 AND expires_at > $2`,
      [stored(secret), new Date(this.now())],
    )
    return rows[0]?.email ?? null
  }

  /** Uses up a link. Only one caller can get the email back, so a link works once. */
  async consume(secret: string, db: Db): Promise<string | null> {
    if (!SECRET.test(secret)) return null
    const { rows } = await db.query<{ email: string }>(
      `DELETE FROM invite_tokens WHERE temp_password = $1 AND expires_at > $2 RETURNING email`,
      [stored(secret), new Date(this.now())],
    )
    return rows[0]?.email ?? null
  }

  async deleteFor(email: string, db: Db = this.db): Promise<void> {
    await db.query(`DELETE FROM invite_tokens WHERE lower(email) = lower($1) AND temp_password LIKE $2`, [
      email,
      `${STORED_PREFIX}%`,
    ])
  }
}

const stored = (secret: string) => STORED_PREFIX + createHash('sha256').update(secret).digest('hex')
