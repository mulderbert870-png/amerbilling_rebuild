import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import fp from 'fastify-plugin'
import { can, loadAccess, type Access, type Action, type Area } from '../auth/access.js'

export const NO_ACCESS = 'You do not have access to this.'

declare module 'fastify' {
  interface FastifyInstance {
    /**
     * A preHandler for a route: replies 401 unless signed in, 403 unless the person's role may
     * `action` the `area`. Then `request.access` says which clinics they reach.
     */
    guard: (area: Area, action: Action) => (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>
  }
  interface FastifyRequest {
    access: Access | null
  }
}

/** The one place a route's role check happens. Clinic checks use `request.access` (see auth/access.ts). */
export const accessPlugin = fp(
  async (app: FastifyInstance) => {
    app.decorateRequest('access', null)
    app.decorate('guard', (area: Area, action: Action) => async (request: FastifyRequest, reply: FastifyReply) => {
      await app.requireUser(request, reply)
      if (reply.sent) return reply
      const access = await loadAccess(app.db, request.user!)
      if (!access || !can(access.role, area, action)) return reply.code(403).send({ error: NO_ACCESS })
      request.access = access
    })
  },
  { name: 'access', dependencies: ['db', 'auth'] },
)
