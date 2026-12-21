import helmet from '@fastify/helmet'
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify'
import type { Config } from './config.js'
import { dbPlugin } from './plugins/db.js'
import { healthRoutes } from './routes/health.js'

/** Builds the server without listening, so tests can use it directly. */
export async function buildApp(config: Config): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      // Request bodies are never logged: they can contain patient data. Query strings can too.
      serializers: {
        req: (req) => ({ method: req.method, path: req.url.split('?')[0], id: req.id }),
      },
      ...(config.NODE_ENV === 'development' && { transport: { target: 'pino-pretty' } }),
    },
    bodyLimit: 1024 * 1024,
  })

  app.setErrorHandler<FastifyError>((err, request, reply) => {
    const status = err.statusCode ?? 500
    if (status < 500) return reply.code(status).send({ error: err.message })
    // The message can carry SQL or patient data, so the client gets only an id to quote.
    request.log.error({ err }, 'request failed')
    return reply.code(status).send({ error: 'Something went wrong', requestId: request.id })
  })
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'Not found' }))

  await app.register(helmet)
  await app.register(dbPlugin, { connectionString: config.DATABASE_URL })
  await app.register(healthRoutes)
  return app
}
