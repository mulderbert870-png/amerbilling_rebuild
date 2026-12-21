import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Client, Pool, PoolClient } from 'pg'

/** Same relative depth from src/db and dist/db. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../../db/migrations', import.meta.url))
const BASELINE = '0001_baseline.sql'
const LOCK_KEY = 727_401_001

type Migration = { name: string; sql: string; checksum: string }
type Queryable = Pool | PoolClient | Client

export async function loadMigrations(dir = MIGRATIONS_DIR): Promise<Migration[]> {
  const names = (await readdir(dir)).filter((n) => /^\d{4}_.+\.sql$/.test(n)).sort()
  return Promise.all(
    names.map(async (name) => {
      const sql = (await readFile(join(dir, name), 'utf8')).replaceAll('\r\n', '\n')
      return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') }
    }),
  )
}

async function tableExists(db: Queryable, table: string): Promise<boolean> {
  const { rows } = await db.query<{ found: boolean }>('SELECT to_regclass($1) IS NOT NULL AS found', [
    `public.${table}`,
  ])
  return rows[0]!.found
}

async function readApplied(db: Queryable): Promise<Map<string, string>> {
  if (!(await tableExists(db, 'schema_migrations'))) return new Map()
  const { rows } = await db.query<{ name: string; checksum: string }>(
    'SELECT name, checksum FROM public.schema_migrations',
  )
  return new Map(rows.map((r) => [r.name, r.checksum]))
}

export async function pendingMigrations(db: Queryable, dir = MIGRATIONS_DIR): Promise<string[]> {
  const [all, applied] = await Promise.all([loadMigrations(dir), readApplied(db)])
  return all.filter((m) => !applied.has(m.name)).map((m) => m.name)
}

/** Holds a lock so two processes can't migrate at once. */
async function withLock<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY])
    try {
      return await work(client)
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY])
    }
  } finally {
    client.release()
  }
}

const CREATE_LEDGER = `CREATE TABLE IF NOT EXISTS public.schema_migrations (
  name text PRIMARY KEY,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)`

const RECORD = 'INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)'

async function inTransaction(client: PoolClient, work: () => Promise<void>): Promise<void> {
  await client.query('BEGIN')
  try {
    await work()
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}

/** Applies every pending migration in order, each in its own transaction. Returns their names. */
export async function migrateUp(pool: Pool, dir = MIGRATIONS_DIR): Promise<string[]> {
  const migrations = await loadMigrations(dir)
  return withLock(pool, async (client) => {
    const applied = await readApplied(client)

    // The live database has the tables but no ledger. Re-creating them must never be attempted.
    if (applied.size === 0 && (await tableExists(client, 'users'))) {
      throw new Error('This database already has the Matrix tables. Run "npm run db:baseline" first, then migrate.')
    }
    for (const m of migrations) {
      const recorded = applied.get(m.name)
      if (recorded && recorded !== m.checksum) {
        throw new Error(`${m.name} was edited after it was applied. Restore it and add a new migration instead.`)
      }
    }

    const done: string[] = []
    for (const m of migrations) {
      if (applied.has(m.name)) continue
      try {
        await inTransaction(client, async () => {
          await client.query(CREATE_LEDGER)
          await client.query(m.sql)
          await client.query(RECORD, [m.name, m.checksum])
        })
      } catch (error) {
        throw new Error(`Migration ${m.name} failed and was rolled back: ${(error as Error).message}`, {
          cause: error,
        })
      }
      done.push(m.name)
    }
    return done
  })
}

/** For an existing Matrix database: records the baseline as applied without running it. */
export async function markBaseline(pool: Pool, dir = MIGRATIONS_DIR): Promise<void> {
  const baseline = (await loadMigrations(dir)).find((m) => m.name === BASELINE)
  if (!baseline) throw new Error(`${BASELINE} not found`)
  await withLock(pool, async (client) => {
    if ((await readApplied(client)).size > 0) throw new Error('This database is already tracked by migrations.')

    const expected = [...baseline.sql.matchAll(/^CREATE TABLE public\.(\w+) /gm)].map((m) => m[1]!)
    const { rows } = await client.query<{ name: string }>(
      `SELECT t AS name FROM unnest($1::text[]) t WHERE to_regclass('public.' || t) IS NULL`,
      [expected],
    )
    if (rows.length > 0) {
      throw new Error(`Not an up-to-date Matrix database. Missing tables: ${rows.map((r) => r.name).join(', ')}`)
    }
    await inTransaction(client, async () => {
      await client.query(CREATE_LEDGER)
      await client.query(RECORD, [baseline.name, baseline.checksum])
    })
  })
}
