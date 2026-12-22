/**
 * Manages a private PostgreSQL instance for local development.
 *
 *   node scripts/local-db.mjs start   create it on first use, then start it
 *   node scripts/local-db.mjs stop
 *   node scripts/local-db.mjs status
 *
 * It lives in .local/ and listens on localhost only, on its own port, so it never touches a
 * PostgreSQL server that is already installed. To use another server instead, set DATABASE_URL and
 * TEST_DATABASE_URL in server/.env and skip these commands.
 */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const localDir = join(root, '.local')
const dataDir = join(localDir, 'pgdata')
const logFile = join(localDir, 'postgres.log')
const envFile = join(root, 'server', '.env')
const envExample = join(root, 'server', '.env.example')
const port = process.env.LOCAL_DB_PORT ?? '5433'
const user = 'matrix'
const databases = ['matrix_dev', 'matrix_test']

function findBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN
  const base = 'C:\\Program Files\\PostgreSQL'
  if (process.platform === 'win32' && existsSync(base)) {
    const newest = readdirSync(base)
      .filter((v) => existsSync(join(base, v, 'bin', 'initdb.exe')))
      .sort((a, b) => Number(b) - Number(a))[0]
    if (newest) return join(base, newest, 'bin')
  }
  return '' // fall back to PATH
}

const bin = findBin()

function run(tool, args, { env = {}, allowFail = false, detached = false } = {}) {
  const result = spawnSync(bin ? join(bin, tool) : tool, args, {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    // pg_ctl leaves a child running; piping its output would keep this script open.
    stdio: detached ? 'ignore' : 'pipe',
  })
  if (result.error) {
    throw new Error(`Cannot run ${tool}. Install PostgreSQL or set PG_BIN. (${result.error.message})`)
  }
  if (result.status !== 0 && !allowFail) {
    throw new Error(`${tool} failed:\n${result.stderr || result.stdout || `see ${logFile}`}`)
  }
  return result
}

const isRunning = () =>
  existsSync(dataDir) && run('pg_ctl', ['status', '-D', dataDir], { allowFail: true }).status === 0

function writeEnv(password) {
  const url = (db) => `postgresql://${user}:${password}@localhost:${port}/${db}`
  const text = readFileSync(envExample, 'utf8')
    .replace(/^DATABASE_URL=.*$/m, `DATABASE_URL=${url('matrix_dev')}`)
    .replace(/^TEST_DATABASE_URL=.*$/m, `TEST_DATABASE_URL=${url('matrix_test')}`)
  writeFileSync(envFile, text, { mode: 0o600 })
}

/** Gives server/.env a random JWT_SECRET if it has none, including files made before sign-in existed. */
function ensureJwtSecret() {
  if (!existsSync(envFile)) return
  const text = readFileSync(envFile, 'utf8')
  if (/^JWT_SECRET=.{32,}$/m.test(text)) return
  const line = `JWT_SECRET=${randomBytes(32).toString('hex')}`
  const next = /^JWT_SECRET=.*$/m.test(text)
    ? text.replace(/^JWT_SECRET=.*$/m, line)
    : `${text.replace(/\n?$/, '\n')}\n# Signs sign-in tokens. Random, made by npm run db:start.\n${line}\n`
  writeFileSync(envFile, next, { mode: 0o600 })
  console.log('Added a random JWT_SECRET to server/.env')
}

function create() {
  if (existsSync(envFile)) {
    throw new Error('server/.env already exists but the local database does not. Move server/.env away and retry.')
  }
  mkdirSync(localDir, { recursive: true })
  const password = randomBytes(18).toString('hex')
  const passwordFile = join(localDir, 'pw.tmp')
  writeFileSync(passwordFile, password, { mode: 0o600 })
  try {
    run('initdb', ['-D', dataDir, '-U', user, '-A', 'scram-sha-256', `--pwfile=${passwordFile}`, '-E', 'UTF8', '--locale=C'])
  } finally {
    rmSync(passwordFile, { force: true })
  }
  writeEnv(password)
  startServer()
  for (const db of databases) {
    run('createdb', ['-h', 'localhost', '-p', port, '-U', user, db], { env: { PGPASSWORD: password } })
  }
  console.log(`Created databases ${databases.join(' and ')}, and wrote server/.env`)
}

function startServer() {
  run('pg_ctl', ['start', '-w', '-D', dataDir, '-l', logFile, '-o', `-p ${port} -h localhost`], { detached: true })
}

const command = process.argv[2]
try {
  if (command === 'start') {
    if (!existsSync(join(dataDir, 'PG_VERSION'))) create()
    else if (!isRunning()) startServer()
    ensureJwtSecret()
    console.log(`Local PostgreSQL is running on localhost:${port}`)
  } else if (command === 'stop') {
    if (isRunning()) run('pg_ctl', ['stop', '-w', '-m', 'fast', '-D', dataDir])
    console.log('Local PostgreSQL is stopped')
  } else if (command === 'status') {
    console.log(isRunning() ? `Running on localhost:${port}` : 'Stopped')
  } else {
    console.error('Usage: node scripts/local-db.mjs start | stop | status')
    process.exitCode = 1
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
