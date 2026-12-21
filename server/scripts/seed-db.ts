import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcryptjs'
import type { Pool, PoolClient } from 'pg'
import { buildSeedData, SEED_PASSWORD, type Row } from './seed-data.js'

const REFERENCE_SQL = fileURLToPath(new URL('../../db/seed/reference.sql', import.meta.url))

/** Seeding wipes the database, so only a local database named *_dev or *_test is accepted. */
export function assertDisposable(connectionString: string): void {
  const url = new URL(connectionString)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  // A ?host= parameter would override the host checked above.
  if (!local || url.searchParams.has('host') || !/_(dev|test)$/.test(url.pathname)) {
    throw new Error('Refusing to seed: this wipes the database, so it only runs on a local *_dev or *_test one.')
  }
}

/** Inserts only the columns that the rows set, so database defaults apply to the rest. */
async function insertRows(client: PoolClient, table: string, rows: Row[]): Promise<void> {
  if (rows.length === 0) return
  const columns = Object.keys(rows[0]!).map((c) => `"${c}"`).join(', ')
  await client.query(
    `INSERT INTO public.${table} (${columns})
     SELECT ${columns} FROM jsonb_populate_recordset(NULL::public.${table}, $1::jsonb)`,
    [JSON.stringify(rows)],
  )
}

/** Replaces everything in the database with the made-up data. Returns the row count per table. */
export async function seedDatabase(pool: Pool, connectionString: string, today?: Date): Promise<Record<string, number>> {
  assertDisposable(connectionString)
  const data = buildSeedData(await bcrypt.hash(SEED_PASSWORD, 10), today)
  const reference = await readFile(REFERENCE_SQL, 'utf8')

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query<{ list: string }>(
      `SELECT string_agg(format('public.%I', tablename), ', ') AS list
       FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'`,
    )
    if (!rows[0]?.list) throw new Error('No tables found. Run "npm run db:migrate" first.')
    await client.query(`TRUNCATE ${rows[0].list} CASCADE`)
    await client.query(reference)
    for (const { table, rows: tableRows } of data) await insertRows(client, table, tableRows)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  return Object.fromEntries(data.map((d) => [d.table, d.rows.length]))
}
