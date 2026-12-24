import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pool } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { assertDisposable } from '../scripts/seed-db.js'
import { markBaseline, migrateUp, pendingMigrations } from '../src/db/migrate.js'
import { testDatabaseUrl } from './helpers.js'

/** Runs against its own database so the shared test data is untouched. */
const DB = 'matrix_migrate_test'
let admin: Pool
let pool: Pool
let dir: string

// Creating or dropping a database waits for a checkpoint, which can take over 10 s on Windows
// while the other test files are writing.
const DATABASE_STEP_MS = 60_000

beforeAll(async () => {
  admin = new Pool({ connectionString: testDatabaseUrl() })
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`)
  await admin.query(`CREATE DATABASE ${DB}`)
  const url = new URL(testDatabaseUrl())
  url.pathname = `/${DB}`
  pool = new Pool({ connectionString: url.toString() })
  dir = await mkdtemp(join(tmpdir(), 'matrix-migrations-'))
}, DATABASE_STEP_MS)
afterAll(async () => {
  await pool.end()
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`)
  await admin.end()
  await rm(dir, { recursive: true, force: true })
}, DATABASE_STEP_MS)
beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
  await writeFile(join(dir, '0001_baseline.sql'), 'CREATE TABLE public.users (id int);\n')
  await writeFile(join(dir, '0002_add.sql'), 'ALTER TABLE public.users ADD COLUMN version int DEFAULT 1;\n')
})

const hasVersionColumn = async () =>
  (await pool.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'version'`))
    .rowCount === 1

describe('migrations', () => {
  it('sets up an empty database, and running again changes nothing', async () => {
    expect(await migrateUp(pool, dir)).toEqual(['0001_baseline.sql', '0002_add.sql'])
    expect(await migrateUp(pool, dir)).toEqual([])
    expect(await pendingMigrations(pool, dir)).toEqual([])
  })

  it('upgrades an existing Matrix database and keeps its data', async () => {
    await pool.query('CREATE TABLE users (id int); INSERT INTO users VALUES (7)')
    await expect(migrateUp(pool, dir)).rejects.toThrow(/db:baseline/)
    await markBaseline(pool, dir)
    expect(await migrateUp(pool, dir)).toEqual(['0002_add.sql'])
    expect((await pool.query('SELECT id, version FROM users')).rows).toEqual([{ id: 7, version: 1 }])
  })

  it('refuses to baseline a database that is missing tables', async () => {
    await expect(markBaseline(pool, dir)).rejects.toThrow(/Missing tables: users/)
  })

  it('rolls back a failed migration completely', async () => {
    await writeFile(join(dir, '0002_add.sql'), 'ALTER TABLE users ADD COLUMN version int; SELECT broken;')
    await expect(migrateUp(pool, dir)).rejects.toThrow(/0002_add.sql failed/)
    expect(await hasVersionColumn()).toBe(false)
    expect(await pendingMigrations(pool, dir)).toEqual(['0002_add.sql'])
  })

  it('refuses a migration that was edited after it ran', async () => {
    await migrateUp(pool, dir)
    await writeFile(join(dir, '0002_add.sql'), 'SELECT 1;')
    await expect(migrateUp(pool, dir)).rejects.toThrow(/edited after it was applied/)
  })

  it('applies once when two processes migrate together', async () => {
    const results = await Promise.all([migrateUp(pool, dir), migrateUp(pool, dir)])
    expect(results.flat().sort()).toEqual(['0001_baseline.sql', '0002_add.sql'])
  })
})

describe('seeding guard', () => {
  it.each([
    'postgresql://u:p@db.example.com:5432/matrix_dev',
    'postgresql://u:p@localhost:5432/amerbilling',
    'postgresql://u:p@localhost:5432/matrix_dev?host=db.example.com',
  ])('refuses %s', (url) => {
    expect(() => assertDisposable(url)).toThrow(/Refusing to seed/)
  })
})
