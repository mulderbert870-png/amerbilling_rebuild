import helmet from '@fastify/helmet'
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify'
import type { Config } from './config.js'
import { createMailer, type Mailer } from './email/mailer.js'
import { accessPlugin } from './plugins/access.js'
import { dbPlugin } from './plugins/db.js'
import { accountRoutes } from './routes/accounts.js'
import { authRoutes } from './routes/auth.js'
import { clinicRoutes } from './routes/clinics.js'
import { healthRoutes } from './routes/health.js'
import { userRoutes } from './routes/users.js'

export type AppOptions = {
  /** Replaces email sending, so tests can read the codes. */
  mailer?: Mailer
  /** Replaces the clock for lockouts, codes, tokens and invite links, so tests can move time forward. */
  now?: () => number
  /** Told of every route as it is added, so the access tests can check that none is left untested. */
  onRoute?: (route: { method: string; url: string }) => void
}

/** Builds the server without listening, so tests can use it directly. */
export async function buildApp(config: Config, options: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      // Request bodies are never logged: they can contain patient data and passwords. Query strings can too.
      serializers: {
        req: (req) => ({ method: req.method, path: req.url.split('?')[0], id: req.id }),
      },
      ...(config.NODE_ENV === 'development' && { transport: { target: 'pino-pretty' } }),
    },
    bodyLimit: 1024 * 1024,
    trustProxy: config.TRUST_PROXY,
  })
  const { onRoute } = options
  if (onRoute) {
    app.addHook('onRoute', (route) => {
      for (const method of [route.method].flat()) onRoute({ method, url: route.url })
    })
  }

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
  const mailer = options.mailer ?? createMailer(config, app.log)
  const clock = options.now && { now: options.now }
  await app.register(authRoutes, { secret: config.JWT_SECRET, mailer, ...clock })
  // Every data route checks role and clinic through the access plugin (auth/access.ts holds the rules).
  await app.register(accessPlugin)
  await app.register(accountRoutes, { mailer, appOrigin: config.APP_ORIGIN, ...clock })
  await app.register(userRoutes, { ...clock })
  await app.register(clinicRoutes)
  return app
}
