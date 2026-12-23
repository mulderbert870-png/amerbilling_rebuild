import fp from 'fastify-plugin'
import { Pool, type PoolClient } from 'pg'

declare module 'fastify' {
  interface FastifyInstance {
    db: Pool
    /** Runs `work` in one transaction: everything is saved, or nothing is. */
    transaction: <T>(work: (client: PoolClient) => Promise<T>) => Promise<T>
  }
}

/** Shares one connection pool as `app.db` and closes it when the server stops. */
export const dbPlugin = fp<{ connectionString: string }>(
  async (app, { connectionString }) => {
    const pool = new Pool({ connectionString, max: 10, connectionTimeoutMillis: 5_000 })
    // Without a listener, a dropped idle connection would crash the process.
    pool.on('error', (err) => app.log.error({ err }, 'idle database connection failed'))
    app.decorate('db', pool)
    app.decorate('transaction', async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const result = await work(client)
        await client.query('COMMIT')
        return result
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      } finally {
        client.release()
      }
    })
    app.addHook('onClose', () => pool.end())
  },
  { name: 'db' },
)
