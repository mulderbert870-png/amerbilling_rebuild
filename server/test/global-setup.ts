import { Pool } from 'pg'
import { assertDisposable, seedDatabase } from '../scripts/seed-db.js'
import { migrateUp } from '../src/db/migrate.js'
import { TEST_TODAY, testDatabaseUrl } from './helpers.js'

/** Rebuilds the test database from the migrations, so they are tested on every run. */
export default async function setup() {
  const url = testDatabaseUrl()
  assertDisposable(url)
  const pool = new Pool({ connectionString: url })
  try {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    await migrateUp(pool)
    await seedDatabase(pool, url, TEST_TODAY)
  } finally {
    await pool.end()
  }
}
