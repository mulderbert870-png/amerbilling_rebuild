import { Pool } from 'pg'
import { loadEnvFile, readConfig } from '../src/config.js'
import { SEED_PASSWORD, seedUsers } from './seed-data.js'
import { seedDatabase } from './seed-db.js'

loadEnvFile()
const { DATABASE_URL } = readConfig()
const pool = new Pool({ connectionString: DATABASE_URL })
try {
  console.table(await seedDatabase(pool, DATABASE_URL))
  console.log(`Test logins, all with the password "${SEED_PASSWORD}":`)
  for (const u of seedUsers) console.log(`  ${u.email.padEnd(24)} ${u.role}${u.active === false ? ' (inactive)' : ''}`)
} catch (error) {
  console.error((error as Error).message)
  process.exitCode = 1
} finally {
  await pool.end()
}
