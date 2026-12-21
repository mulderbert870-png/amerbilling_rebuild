/**
 * Runs Vitest from the folder's real path. On Windows, a terminal opened at "c:\..." instead of
 * "C:\..." makes Vitest load twice and fail with "failed to find the runner".
 */
import { spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd = realpathSync.native(fileURLToPath(new URL('..', import.meta.url)))
const vitest = join(cwd, 'node_modules', 'vitest', 'vitest.mjs')
const { status } = spawnSync(process.execPath, [vitest, 'run', ...process.argv.slice(2)], { cwd, stdio: 'inherit' })
process.exit(status ?? 1)
