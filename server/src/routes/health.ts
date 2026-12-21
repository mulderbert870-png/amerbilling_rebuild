import type { FastifyPluginAsync } from 'fastify'
import { pendingMigrations } from '../db/migrate.js'

/** Public, so responses say only whether the server works. Details go to the log. */
export const healthRoutes: FastifyPluginAsync = async (app) => {
  // Is the process up?
  app.get('/health', async () => ({ ok: true }))

  // Can it serve requests: is the database reachable and up to date?
  app.get('/health/ready', async (request, reply) => {
    try {
      const pending = await pendingMigrations(app.db)
      if (pending.length === 0) return { ok: true }
      request.log.error({ pending }, 'database has pending migrations')
    } catch (err) {
      request.log.error({ err }, 'database check failed')
    }
    return reply.code(503).send({ ok: false })
  })
}
