/**
 * Counts failed sign-ins in memory, so nothing is added to the database. Restarting the server
 * clears the counts. With more than one server process, each would keep its own counts.
 */

const WINDOW_MS = 15 * 60_000
const LOCK_MS = 15 * 60_000
/** Wrong passwords or codes for one email before it is locked. */
export const ACCOUNT_LIMIT = 5
/** Failures from one address, across all emails, before it is blocked. */
export const ADDRESS_LIMIT = 20
/** Stops a flood of made-up emails from using up memory. */
const MAX_ENTRIES = 50_000

type Entry = { failures: number[]; lockedUntil: number }

export class AttemptTracker {
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly now: () => number = Date.now) {}

  /** Milliseconds until the email and address may try again; 0 if they may now. */
  retryAfter(email: string, ip: string): number {
    const t = this.now()
    const wait = (key: string) => Math.max(0, (this.entries.get(key)?.lockedUntil ?? 0) - t)
    return Math.max(wait(accountKey(email)), wait(addressKey(ip)))
  }

  /** Records a failure, and returns how long the email or address is now locked for (0 if not). */
  fail(email: string, ip: string): number {
    this.bump(accountKey(email), ACCOUNT_LIMIT)
    this.bump(addressKey(ip), ADDRESS_LIMIT)
    return this.retryAfter(email, ip)
  }

  /** A correct sign-in clears the email's failures. The address keeps its count. */
  succeed(email: string): void {
    this.entries.delete(accountKey(email))
  }

  private bump(key: string, limit: number): void {
    const t = this.now()
    const entry = this.entries.get(key) ?? { failures: [], lockedUntil: 0 }
    entry.failures = entry.failures.filter((at) => t - at < WINDOW_MS)
    entry.failures.push(t)
    if (entry.failures.length >= limit) {
      entry.lockedUntil = t + LOCK_MS
      entry.failures = []
    }
    // Re-inserting moves the key to the end, so the oldest entries are dropped first.
    this.entries.delete(key)
    this.entries.set(key, entry)
    if (this.entries.size > MAX_ENTRIES) this.prune()
  }

  private prune(): void {
    const t = this.now()
    for (const [key, e] of this.entries) {
      if (e.lockedUntil <= t && e.failures.every((at) => t - at >= WINDOW_MS)) this.entries.delete(key)
    }
    for (const key of this.entries.keys()) {
      if (this.entries.size <= MAX_ENTRIES) break
      this.entries.delete(key)
    }
  }
}

const accountKey = (email: string) => `email:${email.trim().toLowerCase()}`
const addressKey = (ip: string) => `ip:${ip}`
