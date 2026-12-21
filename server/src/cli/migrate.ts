import { Pool } from 'pg'
import { loadEnvFile, readConfig } from '../config.js'
import { markBaseline, migrateUp, pendingMigrations } from '../db/migrate.js'

loadEnvFile()
const pool = new Pool({ connectionString: readConfig().DATABASE_URL })
try {
  const command = process.argv[2]
  if (command === 'up') {
    const done = await migrateUp(pool)
    console.log(done.length > 0 ? `Applied: ${done.join(', ')}` : 'Database is up to date')
  } else if (command === 'baseline') {
    await markBaseline(pool)
    console.log('Baseline recorded. Nothing in the database was changed.')
  } else if (command === 'status') {
    const pending = await pendingMigrations(pool)
    console.log(pending.length > 0 ? `Pending: ${pending.join(', ')}` : 'Database is up to date')
  } else {
    throw new Error('Usage: migrate up | status | baseline')
  }
} catch (error) {
  console.error((error as Error).message)
  process.exitCode = 1
} finally {
  await pool.end()
}
