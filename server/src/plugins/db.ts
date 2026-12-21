import fp from 'fastify-plugin'
import { Pool } from 'pg'

declare module 'fastify' {
  interface FastifyInstance {
    db: Pool
  }
}

/** Shares one connection pool as `app.db` and closes it when the server stops. */
export const dbPlugin = fp<{ connectionString: string }>(
  async (app, { connectionString }) => {
    const pool = new Pool({ connectionString, max: 10, connectionTimeoutMillis: 5_000 })
    // Without a listener, a dropped idle connection would crash the process.
    pool.on('error', (err) => app.log.error({ err }, 'idle database connection failed'))
    app.decorate('db', pool)
    app.addHook('onClose', () => pool.end())
  },
  { name: 'db' },
)
